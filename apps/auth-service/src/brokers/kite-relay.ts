import * as https from 'https';
import * as net from 'net';
import * as tls from 'tls';
import { Logger } from '@nestjs/common';
import { sendAlert } from '../common/utils/alert';

/**
 * Per-account / home static IP proxy tunnel for Kite Connect order calls.
 *
 * Zerodha Kite Connect enforces one unique static IP per developer app/user for
 * order placement/modification/cancellation calls (non-GET). Reads (GET) and the
 * ticker websocket stay direct from this server unless routed, keeping latency low.
 *
 * Supports HTTP CONNECT (`http://[user:pass@]host:port`) and SOCKS5 (`socks5://[user:pass@]host:port`),
 * compatible with StaticIP.in dedicated proxies as well as self-hosted relays (`tools/kite-relay`).
 * TLS runs end-to-end between this server and api.kite.trade; the proxy only forwards encrypted bytes.
 */
const logger = new Logger('KiteRelay');
const CONNECT_TIMEOUT_MS = 6000;
const ALERT_EVERY_MS = 5 * 60 * 1000;

const lastAlertByHost = new Map<string, number>();

function reportFailure(proxy: URL, reason: string) {
  const key = `${proxy.hostname}:${proxy.port || defaultPortFor(proxy.protocol)}`;
  const msg = `Static IP proxy ${key} failed: ${reason}`;
  logger.error(msg);
  const now = Date.now();
  const prev = lastAlertByHost.get(key) || 0;
  if (now - prev > ALERT_EVERY_MS) {
    lastAlertByHost.set(key, now);
    if (lastAlertByHost.size > 500) lastAlertByHost.clear();
    void sendAlert(`⚠️ ${msg}. Live orders for the assigned Zerodha account cannot be placed until the proxy is reachable.`);
  }
}

function defaultPortFor(protocol: string): number {
  return protocol === 'socks5:' || protocol === 'socks:' ? 1080 : 80;
}

export function parseProxyUrl(rawUrl: string): URL {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) {
    throw new Error('Proxy URL cannot be empty');
  }
  const parsed = new URL(trimmed);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'socks5:' && parsed.protocol !== 'socks:') {
    throw new Error('Proxy URL must start with http:// or socks5://');
  }
  if (!parsed.hostname) {
    throw new Error('Proxy URL is missing a hostname or IP address');
  }
  if (parsed.port) {
    const p = Number(parsed.port);
    if (!Number.isInteger(p) || p < 1 || p > 65535) {
      throw new Error('Proxy port must be between 1 and 65535');
    }
  }
  return parsed;
}

export function maskProxyUrl(rawUrl?: string | null): string | null {
  if (!rawUrl || !rawUrl.trim()) return null;
  try {
    const parsed = parseProxyUrl(rawUrl);
    const port = parsed.port || String(defaultPortFor(parsed.protocol));
    const auth = parsed.username || parsed.password ? '***:***@' : '';
    return `${parsed.protocol}//${auth}${parsed.hostname}:${port}`;
  } catch {
    return '***';
  }
}

/** https.Agent that opens each socket via HTTP CONNECT or SOCKS5 tunnel, then speaks TLS inside it. */
export class ConnectTunnelAgent extends https.Agent {
  private readonly auth: string | null;
  private readonly username: string;
  private readonly password: string;
  private readonly isSocks: boolean;

  constructor(private readonly proxy: URL, opts: https.AgentOptions) {
    super(opts);
    this.isSocks = proxy.protocol === 'socks5:' || proxy.protocol === 'socks:';
    this.username = proxy.username ? decodeURIComponent(proxy.username) : '';
    this.password = proxy.password ? decodeURIComponent(proxy.password) : '';
    this.auth =
      proxy.username || proxy.password
        ? 'Basic ' + Buffer.from(`${this.username}:${this.password}`).toString('base64')
        : null;
  }

  createConnection(options: any, cb: (err: Error | null, socket?: net.Socket) => void): any {
    const host: string = options.host || options.hostname;
    const port: number = Number(options.port) || 443;
    const proxyPort = Number(this.proxy.port) || defaultPortFor(this.proxy.protocol);

    let done = false;
    let timer: NodeJS.Timeout | null = null;
    const finish = (err: Error | null, socket?: net.Socket) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      cb(err, socket);
    };

    const raw = net.connect({ host: this.proxy.hostname, port: proxyPort });
    raw.setNoDelay(true);
    timer = setTimeout(() => {
      raw.destroy();
      reportFailure(this.proxy, 'no answer within 6s');
      finish(new Error('Static IP proxy timeout'));
    }, CONNECT_TIMEOUT_MS);

    raw.once('error', (err) => {
      reportFailure(this.proxy, err.message);
      finish(err);
    });

    const upgradeToTls = () => {
      const { host: _h, hostname: _hn, port: _p, path: _path, ...tlsOpts } = options;
      const secure = tls.connect({
        ...tlsOpts,
        socket: raw,
        servername: options.servername || host,
      });
      finish(null, secure);
    };

    if (this.isSocks) {
      this.negotiateSocks5(raw, host, port, upgradeToTls, finish);
    } else {
      this.negotiateHttpConnect(raw, host, port, upgradeToTls, finish);
    }

    return undefined;
  }

  private negotiateHttpConnect(
    raw: net.Socket,
    host: string,
    port: number,
    onReady: () => void,
    finish: (err: Error | null, socket?: net.Socket) => void,
  ) {
    raw.once('connect', () => {
      const lines = [`CONNECT ${host}:${port} HTTP/1.1`, `Host: ${host}:${port}`];
      if (this.auth) lines.push(`Proxy-Authorization: ${this.auth}`);
      raw.write(lines.join('\r\n') + '\r\n\r\n');
    });

    let head = Buffer.alloc(0);
    const onData = (chunk: Buffer) => {
      head = Buffer.concat([head, chunk]);
      const end = head.indexOf('\r\n\r\n');
      if (end === -1) {
        if (head.length > 8192) {
          raw.destroy();
          finish(new Error('Static IP proxy sent an oversized reply'));
        }
        return;
      }
      raw.removeListener('data', onData);
      const status = head.subarray(0, head.indexOf('\r\n')).toString('latin1');
      if (!/^HTTP\/1\.[01] 200/.test(status)) {
        raw.destroy();
        reportFailure(this.proxy, status || 'empty reply');
        finish(new Error(`Static IP proxy refused the tunnel: ${status}`));
        return;
      }
      onReady();
    };
    raw.on('data', onData);
  }

  private negotiateSocks5(
    raw: net.Socket,
    host: string,
    port: number,
    onReady: () => void,
    finish: (err: Error | null, socket?: net.Socket) => void,
  ) {
    const hasCreds = Boolean(this.username || this.password);
    let stage: 'greeting' | 'auth' | 'connect' = 'greeting';
    let buf = Buffer.alloc(0);

    const fail = (reason: string) => {
      raw.removeListener('data', onData);
      raw.destroy();
      reportFailure(this.proxy, reason);
      finish(new Error(`SOCKS5 proxy error: ${reason}`));
    };

    const sendConnectRequest = () => {
      stage = 'connect';
      const hostBytes = Buffer.from(host, 'utf8');
      if (hostBytes.length > 255) {
        fail('hostname too long');
        return;
      }
      const req = Buffer.alloc(7 + hostBytes.length);
      req[0] = 0x05; // VER
      req[1] = 0x01; // CONNECT
      req[2] = 0x00; // RSV
      req[3] = 0x03; // DOMAINNAME
      req[4] = hostBytes.length;
      hostBytes.copy(req, 5);
      req.writeUInt16BE(port, 5 + hostBytes.length);
      raw.write(req);
    };

    const onData = (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      if (buf.length > 4096) {
        fail('oversized SOCKS5 reply');
        return;
      }

      if (stage === 'greeting') {
        if (buf.length < 2) return;
        const ver = buf[0];
        const method = buf[1];
        buf = buf.subarray(2);
        if (ver !== 0x05) {
          fail(`unexpected SOCKS version ${ver}`);
          return;
        }
        if (method === 0x02 && hasCreds) {
          stage = 'auth';
          const u = Buffer.from(this.username, 'utf8');
          const p = Buffer.from(this.password, 'utf8');
          if (u.length > 255 || p.length > 255) {
            fail('SOCKS5 username/password exceeds 255 bytes');
            return;
          }
          const authReq = Buffer.alloc(3 + u.length + p.length);
          authReq[0] = 0x01;
          authReq[1] = u.length;
          u.copy(authReq, 2);
          authReq[2 + u.length] = p.length;
          p.copy(authReq, 3 + u.length);
          raw.write(authReq);
          return;
        }
        if (method === 0x00) {
          sendConnectRequest();
          return;
        }
        fail(`proxy rejected authentication method (${method})`);
        return;
      }

      if (stage === 'auth') {
        if (buf.length < 2) return;
        const authStatus = buf[1];
        buf = buf.subarray(2);
        if (authStatus !== 0x00) {
          fail('SOCKS5 username/password authentication failed');
          return;
        }
        sendConnectRequest();
        return;
      }

      if (stage === 'connect') {
        if (buf.length < 4) return;
        const rep = buf[1];
        const atyp = buf[3];
        let needed = 0;
        if (atyp === 0x01) needed = 10;
        else if (atyp === 0x04) needed = 22;
        else if (atyp === 0x03) {
          if (buf.length < 5) return;
          needed = 7 + buf[4];
        } else {
          fail(`unsupported SOCKS5 ATYP ${atyp}`);
          return;
        }
        if (buf.length < needed) return;
        raw.removeListener('data', onData);
        if (rep !== 0x00) {
          fail(`SOCKS5 CONNECT failed with code ${rep}`);
          return;
        }
        onReady();
      }
    };

    raw.on('data', onData);
    raw.once('connect', () => {
      raw.write(
        hasCreds ? Buffer.from([0x05, 0x02, 0x00, 0x02]) : Buffer.from([0x05, 0x01, 0x00]),
      );
    });
  }
}

const agentPool = new Map<string, ConnectTunnelAgent>();

/** Creates (and pools) an https.Agent for an account-specific proxy URL. */
export function createProxyAgent(proxyUrl: string): https.Agent {
  const trimmed = String(proxyUrl || '').trim();
  const existing = agentPool.get(trimmed);
  if (existing) return existing;

  const parsed = parseProxyUrl(trimmed);
  const agent = new ConnectTunnelAgent(parsed, {
    keepAlive: true,
    keepAliveMsecs: 30000,
    maxSockets: 20,
    maxFreeSockets: 4,
    timeout: 15000,
  });
  if (agentPool.size > 500) {
    const oldest = agentPool.keys().next().value;
    if (oldest) agentPool.delete(oldest);
  }
  agentPool.set(trimmed, agent);
  return agent;
}

/** Tests opening an end-to-end TLS tunnel to api.kite.trade:443 via the configured proxy URL. */
export async function testKiteProxy(
  proxyUrl: string,
  timeoutMs = 6000,
): Promise<{ ok: boolean; latencyMs: number; protocol: string; error?: string }> {
  const startedAt = Date.now();
  let parsed: URL;
  try {
    parsed = parseProxyUrl(proxyUrl);
  } catch (err: any) {
    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
      protocol: 'invalid',
      error: err?.message || 'Invalid proxy URL',
    };
  }

  const protocol = parsed.protocol.replace(':', '').toUpperCase();
  const agent = new ConnectTunnelAgent(parsed, { keepAlive: false, maxSockets: 2 });

  return new Promise((resolve) => {
    let settled = false;
    const finish = (res: { ok: boolean; error?: string }) => {
      if (settled) return;
      settled = true;
      resolve({
        ok: res.ok,
        latencyMs: Date.now() - startedAt,
        protocol,
        ...(res.error ? { error: res.error } : {}),
      });
    };

    const req = https.request(
      {
        hostname: 'api.kite.trade',
        port: 443,
        path: '/',
        method: 'HEAD',
        agent,
        timeout: timeoutMs,
      },
      (res) => {
        res.resume();
        finish({ ok: true });
      },
    );

    req.on('timeout', () => {
      req.destroy();
      finish({ ok: false, error: `Proxy timed out after ${timeoutMs}ms` });
    });

    req.on('error', (err) => {
      finish({ ok: false, error: err?.message || 'Proxy connection failed' });
    });

    req.end();
  });
}

let cachedEnvRelay: { url: string; accounts: string; agent: https.Agent | null; ids: Set<string> } | null = null;

function envRelayConfig() {
  const url = (process.env.KITE_RELAY_URL || '').trim();
  const accounts = (process.env.KITE_RELAY_ACCOUNTS || '').trim();
  if (cachedEnvRelay && cachedEnvRelay.url === url && cachedEnvRelay.accounts === accounts) {
    return cachedEnvRelay;
  }
  let agent: https.Agent | null = null;
  if (url && accounts) {
    try {
      agent = createProxyAgent(url);
    } catch (err: any) {
      logger.error(`KITE_RELAY_URL is invalid (${err?.message}); orders go direct`);
    }
  }
  const ids = new Set(
    accounts
      .split(',')
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean),
  );
  cachedEnvRelay = { url, accounts, agent, ids };
  return cachedEnvRelay;
}

/** Fallback env-var relay agent when an account is listed in KITE_RELAY_ACCOUNTS. */
export function kiteRelayAgentFor(apiKey: string, clientId?: string | null): https.Agent | null {
  const { agent, ids } = envRelayConfig();
  if (!agent) return null;
  const match = (clientId && ids.has(clientId.trim().toUpperCase())) || ids.has(apiKey.trim().toUpperCase());
  return match ? agent : null;
}

/** Sends the KiteConnect instance's non-GET requests through `agent`. */
export function routeKiteWritesVia(kite: any, agent: https.Agent, label: string) {
  const inst = kite?.requestInstance;
  if (!inst?.interceptors?.request) {
    logger.error(`KiteConnect has no request interceptors; ${label} orders go direct`);
    return;
  }
  inst.interceptors.request.use((req: any) => {
    if (String(req.method || 'get').toLowerCase() !== 'get') req.httpsAgent = agent;
    return req;
  });
  logger.log(`Orders for ${label} routed via dedicated static IP proxy`);
}
