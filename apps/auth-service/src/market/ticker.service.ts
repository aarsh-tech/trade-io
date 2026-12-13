import { Injectable, OnModuleInit, OnModuleDestroy, Logger } from '@nestjs/common';
import { MarketGateway } from './market.gateway';
import { BrokerClientFactory } from '../brokers/broker-client.factory';
import { PrismaService } from '../prisma/prisma.service';
import { BrokerType } from '@prisma/client';
import { canonicalKey, INDEX_INSTRUMENTS, InstrumentStore } from '../brokers/instrument-store';
import { TokenException, toKiteError } from '../brokers/kite-errors';
import { clearObservedClosed, isMarketWindow, isTradingDay, istParts, markObservedClosed } from './market-calendar';
import { CLOSED_FEED, FeedState, FeedStatus, MarketTick, OrderUpdateEvent } from './market-tick';
import { setCachedLtp } from '../common/utils/ltp-cache';

/** Normalized Kite `full`-mode tick (futures/options/equities with OI + 5-level depth, or index with exchange clock). */
export interface FullTick {
  token: number;
  symbol: string;
  exchange: string;
  key: string;
  ltp: number;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number | null;
  volume: number | null;
  avgPrice: number | null;
  oi: number | null;
  oiDayHigh: number | null;
  oiDayLow: number | null;
  totalBuyQty: number | null;
  totalSellQty: number | null;
  bestBid: number | null;
  bestBidQty: number | null;
  bestAsk: number | null;
  bestAskQty: number | null;
  /** Sum of top-3 ask quantities (helpful for checking immediate entry liquidity). */
  askDepth3Qty: number;
  /** Sum of top-3 bid quantities (helpful for checking immediate exit liquidity). */
  bidDepth3Qty: number;
  bidDepth5Qty: number;
  askDepth5Qty: number;
  /** (bidDepth5Qty - askDepth5Qty) / (bidDepth5Qty + askDepth5Qty) in [-1, 1], null when empty. */
  imb5: number | null;
  /** bestAsk - bestBid when both sides are present (> 0), else null. */
  spread: number | null;
  exchangeTs: number | null;
  receivedAt: number;
}

/** Kite allows at most 3000 instruments per websocket connection. */
const MAX_TOKENS_PER_TICKER = 3000;
/** Kite sends a heartbeat about every second; this long with nothing at all means the feed is stale. */
const FEED_STALE_AFTER_MS = 15_000;
const FEED_HEALTH_INTERVAL_MS = 5_000;
/** Re-emit an unchanged feed status this often so clients can show a fresh "last update". */
const FEED_REEMIT_MS = 15_000;
/** While a feed is stale, serve REST quote snapshots at most this often per account, for at most this many symbols. */
const REST_FALLBACK_INTERVAL_MS = 5_000;
const REST_FALLBACK_MAX_SYMBOLS = 200;
/**
 * kiteconnect 5.x calls process.exit(1) once its reconnect loop runs out of tries (100 here). Retire the
 * connection a little before that and let the 30 s sync open a fresh one, instead of the library killing the backend.
 */
const RECONNECT_TRIES = 100;
const RECONNECT_GIVE_UP_AT = 90;
/** After a REST check says the session is fine, don't re-check on every refused reconnect. */
const AUTH_RECHECK_MS = 60_000;

/**
 * kiteconnect only surfaces socket-level errors; a bad or expired token shows up as the handshake being refused
 * with 401/403 ("Unexpected server response: 403" from ws). Everything else (network resets, DNS, malformed
 * frames such as "Invalid WebSocket frame", 429, 5xx) is transient and must never be read as a dead session.
 */
function isHandshakeAuthRejection(message: string): boolean {
  return /Unexpected server response: (401|403)\b/.test(message) || message.includes('TokenException');
}
/**
 * Always subscribed in `full` mode on every connection: index packets are only 32 bytes and carry the exchange
 * timestamp, which gives the feed status a real exchange clock even though quote-mode stock packets have none.
 */
const CLOCK_INDEX_KEY = 'NSE:NIFTY 50';

@Injectable()
export class TickerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TickerService.name);
  private tickers = new Map<string, any>();
  private failedAccounts = new Map<string, { timestamp: number; accessToken: string }>();
  private refreshInterval: NodeJS.Timeout;
  private warmInterval: NodeJS.Timeout;
  private feedInterval: NodeJS.Timeout;
  private feedPublished = new Map<string, { status: FeedState; at: number }>();
  /** In-flight connection setups, so concurrent callers (strategy starts, 30 s sync) never open a second socket. */
  private tickerSetups = new Map<string, Promise<void>>();
  private listeners = new Set<(ticks: Record<string, number>) => void>();
  private fullTickListeners = new Set<(accountId: string, ticks: Map<string, FullTick>) => void>();
  private orderListeners = new Set<(accountId: string, update: OrderUpdateEvent) => void>();
  private fullQuotes = new Map<string, Map<string, FullTick>>();
  /**
   * Symbols engines subscribed on the fly (the stock being traded, option legs), per account, for the current IST day.
   * A ticker that gets rebuilt (access-token change, reconnect give-up) is created from the strategy configs only, so
   * these are re-added to it; otherwise an engine keeps believing it is subscribed and never gets another tick.
   */
  private dynamicSymbols = new Map<string, { day: string; symbols: Set<string> }>();
  private dynamicFullSymbols = new Map<string, { day: string; symbols: Set<string> }>();
  private parsedStrategyConfigCache = new Map<string, { raw: string; symbols: string[] }>();
  private lastOffHoursClearDay: string | null = null;

  private readonly istDayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' });

  private istDay(): string {
    return this.istDayFmt.format(new Date());
  }

  private rememberSymbol(accountId: string, symbol: string) {
    if (!accountId || !symbol) return;
    const day = this.istDay();
    let entry = this.dynamicSymbols.get(accountId);
    if (!entry || entry.day !== day) {
      entry = { day, symbols: new Set<string>() };
      this.dynamicSymbols.set(accountId, entry);
    }
    entry.symbols.add(symbol);
  }

  private rememberedSymbols(accountId: string): string[] {
    const entry = this.dynamicSymbols.get(accountId);
    if (!entry) return [];
    if (entry.day !== this.istDay()) {
      this.dynamicSymbols.delete(accountId);
      return [];
    }
    return Array.from(entry.symbols);
  }

  private rememberFullSymbol(accountId: string, symbol: string) {
    if (!accountId || !symbol) return;
    const day = this.istDay();
    let entry = this.dynamicFullSymbols.get(accountId);
    if (!entry || entry.day !== day) {
      entry = { day, symbols: new Set<string>() };
      this.dynamicFullSymbols.set(accountId, entry);
    }
    entry.symbols.add(symbol);
  }

  private rememberedFullSymbols(accountId: string): string[] {
    const entry = this.dynamicFullSymbols.get(accountId);
    if (!entry) return [];
    if (entry.day !== this.istDay()) {
      this.dynamicFullSymbols.delete(accountId);
      return [];
    }
    return Array.from(entry.symbols);
  }

  /** Engine-facing tick stream: `{ SYMBOL: ltp, 'EXCH:SYMBOL': ltp }`. Browsers get the normalised `ticks` event instead. */
  registerListener(callback: (ticks: Record<string, number>) => void) {
    this.listeners.add(callback);
    return () => {
      this.listeners.delete(callback);
    };
  }

  /** Engine-facing full-mode stream: per-account map of `EXCH:SYMBOL -> FullTick` (OI + 5-level depth + volume). */
  registerFullTickListener(callback: (accountId: string, ticks: Map<string, FullTick>) => void) {
    this.fullTickListeners.add(callback);
    return () => {
      this.fullTickListeners.delete(callback);
    };
  }

  /** Latest cached full-mode tick for `key` (`EXCH:SYMBOL` or bare `SYMBOL`) on `accountId`. */
  getFullQuote(accountId: string, key: string): FullTick | null {
    const map = this.fullQuotes.get(accountId);
    if (!map) return null;
    const direct = map.get(key);
    if (direct) return direct;
    if (!key.includes(':')) {
      for (const ft of map.values()) {
        if (ft.symbol === key) return ft;
      }
    }
    return null;
  }

  /** Subscribe tokens in `quote` or `full` mode, skipping redundant calls and honouring the per-connection cap. */
  private subscribeTokens(tickerData: any, tokens: number[], mode: 'quote' | 'full' = 'quote') {
    const have = new Set<number>(tickerData.tokens || []);
    const fullHave: Set<number> = tickerData.fullTokens ?? (tickerData.fullTokens = new Set<number>());
    const unique = Array.from(new Set(tokens));
    const fresh = unique.filter((t) => !have.has(t));
    const upgradeToFull = mode === 'full' ? unique.filter((t) => have.has(t) && !fullHave.has(t)) : [];
    const room = MAX_TOKENS_PER_TICKER - have.size;
    if (fresh.length > room) {
      this.logger.warn(`Ticker token cap (${MAX_TOKENS_PER_TICKER}) reached; dropping ${fresh.length - Math.max(room, 0)} subscriptions`);
    }
    const accepted = fresh.slice(0, Math.max(room, 0));
    if (accepted.length > 0) {
      accepted.forEach((t) => have.add(t));
      tickerData.tokens = Array.from(have);
      tickerData.instance.subscribe(accepted);
    }
    const modeTargets = mode === 'full' ? [...accepted, ...upgradeToFull] : accepted;
    if (modeTargets.length > 0) {
      if (mode === 'full') {
        modeTargets.forEach((t) => fullHave.add(t));
        tickerData.instance.setMode(tickerData.instance.modeFull, modeTargets);
      } else {
        tickerData.instance.setMode(tickerData.instance.modeQuote, modeTargets);
      }
    }
    return accepted.length;
  }

  /** Subscribe a batch of symbols (futures + option chain strikes) in Kite `full` mode for OI + 5-level depth. */
  async subscribeFullSymbols(accountId: string, symbols: string[]) {
    const clean = Array.from(new Set(symbols.map((s) => s?.trim()).filter(Boolean)));
    if (clean.length === 0) return;
    clean.forEach((s) => {
      this.rememberSymbol(accountId, s);
      this.rememberFullSymbol(accountId, s);
    });
    if (!this.isIndianMarketOpen()) return;
    if (!this.tickers.has(accountId)) {
      await this.ensureTickerRunning(accountId, clean);
      if (!this.tickers.has(accountId)) return;
    }
    const tickerData = this.tickers.get(accountId);
    const tokens: number[] = [];
    let loadedBfo = false;
    let loadedNfo = false;

    for (const sym of clean) {
      let token = tickerData.resolveToken ? tickerData.resolveToken(sym) : tickerData.symbolToToken.get(sym);
      if (!token) {
        try {
          const account = await this.prisma.brokerAccount.findUnique({ where: { id: accountId } });
          if (account?.accessToken) {
            const client = this.brokerFactory.createClient(account);
            const upper = sym.toUpperCase();
            const isBfo = upper.startsWith('BFO:') || upper.startsWith('BSE:') || upper.includes('SENSEX');
            if (isBfo && !loadedBfo) {
              await client.getInstruments('BFO');
              await client.getInstruments('BSE');
              loadedBfo = true;
            } else if (!isBfo && !loadedNfo) {
              await client.getInstruments('NFO');
              loadedNfo = true;
            }
            token = tickerData.resolveToken ? tickerData.resolveToken(sym) : InstrumentStore.resolveToken(sym);
          }
        } catch (err: any) {
          this.logger.warn(`Full-mode token resolution failed for ${sym}: ${err?.message || err}`);
        }
      }
      if (token) tokens.push(token);
    }

    if (tokens.length > 0 && tickerData.instance) {
      this.subscribeTokens(tickerData, tokens, 'full');
    }
  }

  /** Order postbacks from the Kite websocket, tagged with the broker account they belong to. */
  registerOrderListener(callback: (accountId: string, update: OrderUpdateEvent) => void) {
    this.orderListeners.add(callback);
    return () => {
      this.orderListeners.delete(callback);
    };
  }

  async subscribeSymbol(accountId: string, symbol: string) {
    this.rememberSymbol(accountId, symbol);
    if (!this.isIndianMarketOpen()) return;
    if (!this.tickers.has(accountId)) {
      await this.ensureTickerRunning(accountId, [symbol]);
      if (!this.tickers.has(accountId)) return;
    }
    const tickerData = this.tickers.get(accountId);
    let token = tickerData.resolveToken ? tickerData.resolveToken(symbol) : tickerData.symbolToToken.get(symbol);
    
    if (!token) {
      // Dynamic fallback instrument lookup for newly generated options contracts & stocks
      try {
        const account = await this.prisma.brokerAccount.findUnique({ where: { id: accountId } });
        if (account?.accessToken) {
          const client = this.brokerFactory.createClient(account);
          const isBfo = symbol.startsWith('SENSEX') || symbol.includes('BFO') || symbol.startsWith('BSE:SENSEX');
          const isOptionOrFuture = /CE$|PE$|FUT$/.test(symbol) || symbol.includes('-') || symbol.startsWith('NIFTY') || symbol.startsWith('BANKNIFTY');
          const primaryExchange = isBfo ? 'BFO' : (isOptionOrFuture ? 'NFO' : 'NSE');
          // All of these come from the shared daily master (cached), not a REST call per miss.
          let instruments = await client.getInstruments(primaryExchange);
          let match = instruments.find((i: any) => i.tradingsymbol === symbol);
          if (!match && isBfo) {
            const bseInstruments = await client.getInstruments('BSE');
            match = bseInstruments.find((i: any) => i.tradingsymbol === symbol);
          } else if (!match && !isOptionOrFuture) {
            const nfoInstruments = await client.getInstruments('NFO');
            match = nfoInstruments.find((i: any) => i.tradingsymbol === symbol);
          }
          if (match?.instrument_token) {
            token = match.instrument_token;
            const matchExchange = match.exchange || match.segment || primaryExchange;
            tickerData.symbolToToken.set(symbol, token);
            tickerData.symbolToToken.set(`${matchExchange}:${symbol}`, token);
            tickerData.tokenToSymbol.set(token, { symbol, exchange: matchExchange });
          }
        }
      } catch (err: any) {
        this.logger.warn(`Dynamic token resolution failed for ${symbol}: ${err?.message || err}`);
      }
    }

    if (token) {
      if (this.subscribeTokens(tickerData, [token]) > 0) {
        this.logger.log(`Dynamically subscribed to ticker symbol: ${symbol} (token: ${token})`);
      }
    } else {
      this.logger.warn(`Could not resolve token for symbol: ${symbol}`);
    }
  }

  constructor(
    private readonly marketGateway: MarketGateway,
    private readonly brokerFactory: BrokerClientFactory,
    private readonly prisma: PrismaService,
  ) { }

  /** Active window: 15 min pre-open to 5 min after close, on exchange trading days only (holiday-aware). */
  private isIndianMarketOpen(): boolean {
    return isMarketWindow(new Date(), 15, 5);
  }

  async onModuleInit() {
    this.logger.log('Initializing Ticker Service...');
    await this.syncTickers();

    // Check every 30 seconds (reduced from 10s to lower idle load)
    this.refreshInterval = setInterval(() => this.syncTickers(), 30000);

    // Refresh the shared instrument master shortly after Kite publishes it (08:45 IST), so the
    // first request of the day never pays for the download.
    void this.warmInstrumentStore();
    this.warmInterval = setInterval(() => void this.warmInstrumentStore(), 5 * 60_000);

    this.feedInterval = setInterval(() => this.publishFeedStatuses(), FEED_HEALTH_INTERVAL_MS);
  }

  /**
   * Backstop for the static holiday list (unknown year, unlisted closure). Once the market should be
   * open, a connected feed whose exchange clock (NIFTY 50) still carries a previous day's timestamp
   * means the exchange is closed today; flag it so the ticker, scheduler and auto-start stand down.
   * Runs from 09:12 IST, before the 09:15 auto-start; needs a positive stale timestamp, so a silent
   * or timestamp-less feed never triggers it.
   */
  private verifyCalendarAgainstFeed() {
    const { date, minute } = istParts();
    if (!isTradingDay() || minute < 9 * 60 + 12 || minute > 15 * 60 + 30) return;

    let staleEvidence = false;
    this.tickers.forEach((t) => {
      if (!t.connected || !t.lastExchangeTs) return;
      const tsDate = istParts(new Date(t.lastExchangeTs)).date;
      if (tsDate === date) return void clearObservedClosed(date);
      if (tsDate < date) staleEvidence = true;
    });
    if (staleEvidence && isTradingDay()) markObservedClosed(date);
  }

  /** Aggregate each viewer's feed health across their accounts and push it to their sockets on change. */
  private publishFeedStatuses() {
    const marketOpen = this.isIndianMarketOpen();
    if (!marketOpen && this.tickers.size === 0 && this.feedPublished.size === 0) return;
    this.verifyCalendarAgainstFeed();
    const now = Date.now();
    const byUser = new Map<string, FeedStatus>();
    const rank: Record<FeedState, number> = { closed: 0, stale: 1, connected: 2 };

    this.tickers.forEach((t) => {
      if (!t.userId) return;
      let status: FeedState = 'closed';
      if (marketOpen) {
        status = t.connected && t.lastMessageAt && now - t.lastMessageAt < FEED_STALE_AFTER_MS ? 'connected' : 'stale';
        if (status === 'stale') void this.serveRestSnapshot(t);
      }
      const next: FeedStatus = {
        status,
        lastExchangeTs: t.lastExchangeTs ?? null,
        lastMessageAt: t.lastMessageAt ? new Date(t.lastMessageAt).toISOString() : null,
      };
      const cur = byUser.get(t.userId);
      if (!cur || rank[status] > rank[cur.status]) byUser.set(t.userId, next);
    });

    // Users whose ticker is gone (market closed, expired token, torn down) become `closed`.
    this.feedPublished.forEach((_, userId) => {
      if (!byUser.has(userId)) byUser.set(userId, CLOSED_FEED);
    });

    byUser.forEach((status, userId) => {
      const last = this.feedPublished.get(userId);
      if (last && last.status === status.status && now - last.at < FEED_REEMIT_MS) return;
      if (status.status === 'closed' && !last) return;
      this.marketGateway.emitFeedStatus(userId, status);
      if (status.status === 'closed') this.feedPublished.delete(userId);
      else this.feedPublished.set(userId, { status: status.status, at: now });
    });
  }

  /**
   * The websocket is down or silent: keep the viewer's screen alive with REST quote snapshots (flagged
   * `source: 'rest'`). Engines are NOT fed from this; they must not trade on a degraded feed.
   */
  private async serveRestSnapshot(t: any) {
    const now = Date.now();
    if (t.restBusy || now - (t.lastRestAt || 0) < REST_FALLBACK_INTERVAL_MS) return;
    const wanted = this.marketGateway.getSubscribedSymbolsByUser().get(t.userId);
    if (!wanted?.length) return;

    t.restBusy = true;
    t.lastRestAt = now;
    try {
      const keys = Array.from(
        new Set(wanted.map((s) => canonicalKey(s)).map((k) => (k.includes(':') ? k : `NSE:${k}`))),
      ).slice(0, REST_FALLBACK_MAX_SYMBOLS);
      const account = await this.prisma.brokerAccount.findUnique({ where: { id: t.accountId } });
      if (!account?.accessToken || account.tokenHealth === 'EXPIRED') return;
      const quotes = await this.brokerFactory.createClient(account).getQuotes(keys);

      const ts = new Date().toISOString();
      const ticks: MarketTick[] = Object.entries(quotes).map(([key, q]) => {
        const [exchange, symbol] = key.split(':');
        const change = q.close ? q.ltp - q.close : null;
        return {
          key,
          symbol,
          exchange,
          ltp: q.ltp,
          close: q.close,
          change: change === null ? null : Number(change.toFixed(2)),
          changePct: change === null ? null : Number(((change / q.close) * 100).toFixed(2)),
          volume: q.volume,
          exchangeTs: q.exchangeTs,
          ts,
          source: 'rest' as const,
        };
      });
      this.marketGateway.broadcastTicks(t.userId, ticks);
    } catch (err: any) {
      this.logger.warn(`REST quote fallback failed for user feed ${t.userId}: ${err?.message || err}`);
    } finally {
      t.restBusy = false;
    }
  }

  /**
   * Kite refused the websocket handshake as unauthorised. A refused socket alone isn't proof the login is dead,
   * so confirm over REST first: only a TokenException there retires the feed and marks the account EXPIRED
   * (until the user logs in again). If the session checks out, or the check itself fails for another reason
   * (network, rate limit), the library keeps reconnecting.
   */
  private async handleFeedAuthRejection(account: any, state: any, errMsg: string) {
    if (state.verifyingAuth || state.retired) return;
    if (Date.now() - (state.lastAuthCheckAt || 0) < AUTH_RECHECK_MS) return;
    state.verifyingAuth = true;
    state.lastAuthCheckAt = Date.now();
    try {
      let tokenInvalid = false;
      let checkError = '';
      try {
        await this.brokerFactory.createClient(account).getProfile?.();
      } catch (err: any) {
        const kiteErr = toKiteError(err);
        tokenInvalid = kiteErr instanceof TokenException;
        checkError = kiteErr.message;
      }

      if (!tokenInvalid) {
        this.logger.warn(
          `Zerodha Ticker for account ${account.clientId} was refused (${errMsg}), but the session ` +
            `${checkError ? `could not be confirmed dead (${checkError})` : 'is valid over REST'}; treating it as transient and reconnecting.`,
        );
        return;
      }
      if (state.retired) return;

      this.logger.error(`Zerodha Ticker authentication failed for account ${account.clientId}: ${errMsg} / ${checkError}. Token is invalid/expired — halting auto-reconnect until you log in to Zerodha again.`);
      this.failedAccounts.set(account.id, { timestamp: Date.now(), accessToken: account.accessToken });
      state.disconnect();
      if (this.tickers.get(account.id) === state) this.tickers.delete(account.id);
      await this.prisma.brokerAccount
        .update({ where: { id: account.id }, data: { tokenHealth: 'EXPIRED' } })
        .catch(() => {});
    } finally {
      state.verifyingAuth = false;
    }
  }

  /** Loads NSE/NFO/BFO masters once per trading day, from 08:45 IST on. Failures are retried next tick. */
  private async warmInstrumentStore() {
    try {
      const { minute } = istParts();
      const tradingDay = isTradingDay();
      const exchanges = ['NSE', 'NFO', 'BFO'];
      const stale = exchanges.filter((e) => !InstrumentStore.isFresh(e));
      if (stale.length === 0 || !tradingDay || minute < 8 * 60 + 45 || minute > 15 * 60 + 35) return;

      const account = await this.prisma.brokerAccount.findFirst({
        where: { isActive: true, accessToken: { not: null }, tokenHealth: { not: 'EXPIRED' } },
      });
      if (!account) return;
      const client = this.brokerFactory.createClient(account);
      for (const exchange of stale) await client.getInstruments(exchange);
    } catch (err: any) {
      this.logger.warn(`Instrument master warm-up failed, will retry: ${err?.message || err}`);
    }
  }

  onModuleDestroy() {
    if (this.refreshInterval) clearInterval(this.refreshInterval);
    if (this.warmInterval) clearInterval(this.warmInterval);
    if (this.feedInterval) clearInterval(this.feedInterval);
    this.tickers.forEach((ticker) => {
      try { ticker.disconnect(); } catch (_) {}
    });
    this.tickers.clear();
  }

  /**
   * Sync tickers based on active strategies, connected brokers, and dashboard subscriptions
   */
  async syncTickers() {
    try {
      // OPTIMIZATION 1: Outside Indian market hours (09:00 - 15:35 IST) or on holidays/weekends,
      // sleep immediately before querying the database.
      if (!this.isIndianMarketOpen()) {
        if (this.tickers.size > 0) {
          this.logger.log('TickerService: Indian market is closed (outside 09:00 - 15:35 IST); entering sleep mode.');
          this.tickers.forEach((ticker) => {
            try { ticker.disconnect(); } catch (_) {}
          });
          this.tickers.clear();
        }
        const { date, minute } = istParts();
        if (
          InstrumentStore.size() > 0 &&
          this.lastOffHoursClearDay !== date &&
          (minute >= 15 * 60 + 40 || minute < 8 * 60 + 40)
        ) {
          this.lastOffHoursClearDay = date;
          InstrumentStore.clear();
          this.parsedStrategyConfigCache.clear();
        }
        return;
      }

      // Find all active strategies to see which symbols we need to monitor
      const activeStrategies = await this.prisma.strategy.findMany({
        where: { isActive: true },
        select: {
          id: true,
          brokerAccountId: true,
          config: true,
        },
      });

      // Add symbols subscribed by active connected dashboard clients
      const viewerSymbols = this.marketGateway.getSubscribedSymbolsByUser();

      // OPTIMIZATION 2: If NO active strategies AND NO dashboard clients watching, SLEEP.
      if (activeStrategies.length === 0 && viewerSymbols.size === 0) {
        if (this.tickers.size > 0) {
          this.logger.log('TickerService: No active strategies or dashboard clients; entering idle sleep mode.');
          this.tickers.forEach((ticker) => {
            try { ticker.disconnect(); } catch (_) {}
          });
          this.tickers.clear();
        }
        return;
      }

      // Group symbols by broker account
      const symbolsByAccount = new Map<string, Set<string>>();
      activeStrategies.forEach((s) => {
        if (!s.brokerAccountId) return;
        if (!symbolsByAccount.has(s.brokerAccountId)) {
          symbolsByAccount.set(s.brokerAccountId, new Set());
        }

        const rawCfg = s.config as string;
        let cached = this.parsedStrategyConfigCache.get(s.id);
        if (!cached || cached.raw !== rawCfg) {
          const syms: string[] = [];
          try {
            const config = JSON.parse(rawCfg);
            if (config.symbol) syms.push(config.symbol);
            if (config.futureSymbol) syms.push(config.futureSymbol);
          } catch (e) {
            const message = e instanceof Error ? e.message : String(e);
            this.logger.error(`Error parsing strategy config for ticker: ${message}`);
          }
          cached = { raw: rawCfg, symbols: syms };
          this.parsedStrategyConfigCache.set(s.id, cached);
        }
        const target = symbolsByAccount.get(s.brokerAccountId);
        cached.symbols.forEach((sym) => target.add(sym));
      });

      // Each viewer streams on their OWN broker account; a viewer without a live account gets no ticks
      // (they never borrow another user's Kite session).
      for (const [userId, symbols] of viewerSymbols) {
        const viewerAccount = await this.prisma.brokerAccount.findFirst({
          where: { userId, isActive: true, accessToken: { not: null }, tokenHealth: { not: 'EXPIRED' } },
          select: { id: true },
        });
        if (!viewerAccount) continue;
        if (!symbolsByAccount.has(viewerAccount.id)) symbolsByAccount.set(viewerAccount.id, new Set());
        symbols.forEach((sym) => symbolsByAccount.get(viewerAccount.id).add(sym));
      }

      // For each account with active symbols, ensure a ticker is running
      for (const [accountId, symbols] of symbolsByAccount.entries()) {
        if (symbols.size > 0) {
          await this.ensureTickerRunning(accountId, Array.from(symbols));
        }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`Failed to sync tickers: ${message}`);
    }
  }

  private async ensureTickerRunning(accountId: string, symbols: string[]) {
    // Engines' on-the-fly subscriptions ride along, so a rebuilt connection (or the 30 s sync) restores them.
    symbols = Array.from(new Set([...(symbols || []), ...this.rememberedSymbols(accountId)]));
    // Never open a websocket if market is closed or 0 symbols to subscribe
    if (!this.isIndianMarketOpen() || !symbols || symbols.length === 0) {
      return;
    }

    // A connection for this account is being set up right now: wait for it, then just add symbols to it.
    const pending = this.tickerSetups.get(accountId);
    if (pending) await pending;

    const account = await this.prisma.brokerAccount.findUnique({ where: { id: accountId } });
    if (!account || !account.isActive || !account.accessToken || account.tokenHealth === 'EXPIRED') {
      if (this.tickers.has(accountId)) {
        this.logger.log(`Cleaning up ticker for account ${accountId} (account inactive, expired, or missing access token)`);
        const existing = this.tickers.get(accountId);
        if (existing?.disconnect) {
          try { existing.disconnect(); } catch (_) {}
        }
        this.tickers.delete(accountId);
      }
      return;
    }

    // Check tokenExpiry. If token is expired, do not hammer broker API!
    if (account.tokenExpiry && new Date(account.tokenExpiry) < new Date()) {
      if (!this.failedAccounts.has(accountId)) {
        this.logger.warn(`Broker account ${account.clientId || account.id} session token is expired. Please re-authenticate on the Brokers page.`);
      }
      this.failedAccounts.set(accountId, { timestamp: Date.now(), accessToken: account.accessToken });
      if (this.tickers.has(accountId)) {
        const existing = this.tickers.get(accountId);
        if (existing?.disconnect) {
          try { existing.disconnect(); } catch (_) {}
        }
        this.tickers.delete(accountId);
      }
      return;
    }

    // If this account failed previously with the same access token, DO NOT retry until user re-authenticates
    const failedInfo = this.failedAccounts.get(accountId);
    if (failedInfo) {
      if (failedInfo.accessToken !== account.accessToken) {
        // Token was refreshed/updated! Clear failed state and reconnect immediately
        this.failedAccounts.delete(accountId);
      } else {
        // Same invalid/failed token: skip retry until user logs in with a fresh token
        return;
      }
    }

    if (this.tickers.has(accountId)) {
      const tickerData = this.tickers.get(accountId);
      // If access token changed, tear down old connection to reconnect with new token
      if (tickerData.accessToken !== account.accessToken) {
        this.logger.log(`Access token changed for account ${account.clientId}, reconnecting ticker...`);
        if (tickerData.disconnect) {
          try { tickerData.disconnect(); } catch (_) {}
        }
        this.tickers.delete(accountId);
      } else {
        const requestedTokens = symbols
          .map((s) => tickerData.resolveToken(s))
          .filter((t): t is number => typeof t === 'number' && !isNaN(t));

        if (requestedTokens.length > 0 && tickerData.instance) {
          const added = this.subscribeTokens(tickerData, requestedTokens);
          if (added > 0) this.logger.log(`Subscribed ${added} new tokens (quote mode) for account ${account.clientId}`);
        }
        return;
      }
    }

    if (account.broker === BrokerType.ZERODHA) {
      // Another caller may have started a setup while we were reading the account.
      const inflight = this.tickerSetups.get(accountId);
      if (inflight) {
        await inflight;
        return this.ensureTickerRunning(accountId, symbols);
      }
      const setup = this.setupZerodhaTicker(account, symbols).finally(() => this.tickerSetups.delete(accountId));
      this.tickerSetups.set(accountId, setup);
      await setup;
    }
  }

  private async setupZerodhaTicker(account: any, symbols: string[]) {
    try {
      const { KiteTicker } = require('kiteconnect');
      const apiKey = require('../common/utils/crypto').decrypt(account.apiKeyEnc);

      const client = this.brokerFactory.createClient(account);

      // Always fetch core exchanges (NSE for all Equities, NFO for all Nifty/BankNifty/FinNifty/Stock Options)
      // BSE and BFO are fetched on-demand if a symbol specifically requires BSE or Sensex F&O.
      const hasBse = symbols.some(s => s.startsWith('BSE') || s.includes('SENSEX'));
      const hasBfo = symbols.some(s => s.startsWith('BFO') || s.includes('SENSEX'));

      // Shared daily instrument master (fetched once, not per ticker). NSE and NFO are required:
      // a failure here surfaces to the catch below instead of building an empty token map.
      const exchanges = ['NSE', 'NFO'];
      if (hasBse) exchanges.push('BSE');
      if (hasBfo) exchanges.push('BFO');
      await Promise.all(exchanges.map((e) => client.getInstruments(e)));

      // Per-ticker override maps hold only index aliases + dynamically resolved symbols; the bulk
      // (~100k+ instruments) is served directly from the single shared InstrumentStore.
      const tokenToSymbol = new Map<number, { symbol: string; exchange: string }>();
      const symbolToToken = new Map<string, number>();

      const registerIndex = (idx: (typeof INDEX_INSTRUMENTS)[number], token: number) => {
        tokenToSymbol.set(token, { symbol: idx.tradingsymbol, exchange: idx.exchange });
        symbolToToken.set(idx.tradingsymbol, token);
        symbolToToken.set(`${idx.exchange}:${idx.tradingsymbol}`, token);
        idx.aliases.forEach((alias) => {
          symbolToToken.set(alias, token);
          symbolToToken.set(`${idx.exchange}:${alias}`, token);
        });
      };
      INDEX_INSTRUMENTS.forEach((idx) => idx.token && registerIndex(idx, idx.token));

      // Indices without a fixed token (or whose master token differs) take theirs from InstrumentStore.
      INDEX_INSTRUMENTS.forEach((idx) => {
        const fromMaster = InstrumentStore.resolveToken(`${idx.exchange}:${idx.tradingsymbol}`);
        if (fromMaster && fromMaster !== idx.token) registerIndex(idx, fromMaster);
      });

      const resolveToken = (sym: string): number | undefined =>
        symbolToToken.get(sym) ??
        (sym.includes(':') ? symbolToToken.get(sym.split(':')[1]) : undefined) ??
        InstrumentStore.resolveToken(sym);

      const lookupTokenInfo = (token: number): { symbol: string; exchange: string } | undefined => {
        const override = tokenToSymbol.get(token);
        if (override) return override;
        const inst = InstrumentStore.findByToken(token);
        return inst ? { symbol: inst.tradingsymbol, exchange: inst.exchange || 'NSE' } : undefined;
      };

      const tokensToSubscribe = symbols
        .map(s => resolveToken(s))
        .filter((t): t is number => typeof t === 'number' && !isNaN(t));

      const ticker = new KiteTicker({
        api_key: apiKey,
        access_token: require('../common/utils/crypto').decrypt(account.accessToken),
      });

      // Enable native auto-reconnection (the library clamps the delay to at least 5s)
      if (typeof ticker.autoReconnect === 'function') {
        ticker.autoReconnect(true, RECONNECT_TRIES, 3);
      }

      // Per-connection state, shared with the event handlers below. `tokens` also drives re-subscribe
      // after a reconnect, so tokens added later (subscribeTokens) survive it.
      const fullTokenSet = new Set<number>(
        this.rememberedFullSymbols(account.id)
          .map((s) => resolveToken(s))
          .filter((t): t is number => typeof t === 'number' && !isNaN(t)),
      );
      if (symbolToToken.get(CLOCK_INDEX_KEY)) fullTokenSet.add(symbolToToken.get(CLOCK_INDEX_KEY)!);

      const state: any = {
        // Auto-reconnect must go off BEFORE disconnect(): kiteconnect's close handler otherwise retries with
        // reconnection disallowed and calls process.exit(1), taking the whole backend (every engine) down.
        // `retired` makes a reconnect already scheduled by the library close itself instead of streaming.
        disconnect: () => {
          state.retired = true;
          try { ticker.autoReconnect(false); } catch (_) {}
          try { ticker.removeAllListeners?.(); } catch (_) {}
          try { ticker.disconnect(); } catch (_) {}
        },
        retired: false,
        instance: ticker,
        tokens: [] as number[],
        fullTokens: fullTokenSet,
        symbolToToken,
        tokenToSymbol,
        resolveToken,
        accessToken: account.accessToken,
        userId: account.userId as string,
        accountId: account.id as string,
        clockToken: symbolToToken.get(CLOCK_INDEX_KEY),
        restBusy: false,
        lastRestAt: 0,
        connected: false,
        lastMessageAt: 0,
        lastExchangeTs: null as string | null,
      };

      ticker.on('ticks', (ticks: any[]) => {
        if (state.retired) return;
        const now = Date.now();
        state.lastMessageAt = now;
        const needBrowser = this.marketGateway.hasSubscriptions();
        const needLegacy = this.listeners.size > 0;
        const needFull = this.fullTickListeners.size > 0 || state.fullTokens.size > 1;
        if (!needBrowser && !needLegacy && !needFull) {
          for (const tick of ticks) {
            if (tick.instrument_token === state.clockToken && tick.exchange_timestamp instanceof Date) {
              state.lastExchangeTs = tick.exchange_timestamp.toISOString();
            }
          }
          return;
        }

        const legacy: Record<string, number> | null = needLegacy ? {} : null;
        const fullBatch: Map<string, FullTick> | null = this.fullTickListeners.size > 0 ? new Map() : null;
        const quotes: MarketTick[] | null = needBrowser ? [] : null;
        const tsIso = needBrowser ? new Date(now).toISOString() : '';
        let acctFullMap = this.fullQuotes.get(state.accountId);
        if (!acctFullMap && needFull) {
          acctFullMap = new Map<string, FullTick>();
          this.fullQuotes.set(state.accountId, acctFullMap);
        }

        for (const tick of ticks) {
          const info = lookupTokenInfo(tick.instrument_token);
          if (!info || !tick.last_price) continue;

          const key = `${info.exchange}:${info.symbol}`;
          setCachedLtp(key, tick.last_price, now);

          if (tick.exchange_timestamp instanceof Date) {
            state.lastExchangeTs = tick.exchange_timestamp.toISOString();
          }

          if (legacy) {
            legacy[info.symbol] = tick.last_price;
            legacy[key] = tick.last_price;
          }

          if (needFull && acctFullMap) {
            const buyLevels: { quantity: number; price: number }[] = Array.isArray(tick.depth?.buy) ? tick.depth.buy : [];
            const sellLevels: { quantity: number; price: number }[] = Array.isArray(tick.depth?.sell) ? tick.depth.sell : [];
            const bestBid = buyLevels[0]?.price > 0 ? Number(buyLevels[0].price) : null;
            const bestBidQty = buyLevels[0]?.quantity > 0 ? Number(buyLevels[0].quantity) : null;
            const bestAsk = sellLevels[0]?.price > 0 ? Number(sellLevels[0].price) : null;
            const bestAskQty = sellLevels[0]?.quantity > 0 ? Number(sellLevels[0].quantity) : null;
            let bidDepth3Qty = 0;
            let askDepth3Qty = 0;
            let bidDepth5Qty = 0;
            let askDepth5Qty = 0;
            for (let i = 0; i < 5; i++) {
              const bq = Number(buyLevels[i]?.quantity || 0);
              const aq = Number(sellLevels[i]?.quantity || 0);
              bidDepth5Qty += bq;
              askDepth5Qty += aq;
              if (i < 3) {
                bidDepth3Qty += bq;
                askDepth3Qty += aq;
              }
            }
            const depthSum = bidDepth5Qty + askDepth5Qty;
            const imb5 = depthSum > 0 ? (bidDepth5Qty - askDepth5Qty) / depthSum : null;
            const spread = bestBid != null && bestAsk != null && bestAsk >= bestBid ? Number((bestAsk - bestBid).toFixed(4)) : null;
            const ft: FullTick = {
              token: tick.instrument_token,
              symbol: info.symbol,
              exchange: info.exchange,
              key,
              ltp: tick.last_price,
              open: tick.ohlc?.open > 0 ? Number(tick.ohlc.open) : null,
              high: tick.ohlc?.high > 0 ? Number(tick.ohlc.high) : null,
              low: tick.ohlc?.low > 0 ? Number(tick.ohlc.low) : null,
              close: tick.ohlc?.close > 0 ? Number(tick.ohlc.close) : null,
              volume: typeof tick.volume_traded === 'number' ? tick.volume_traded : null,
              avgPrice: typeof tick.average_traded_price === 'number' && tick.average_traded_price > 0 ? tick.average_traded_price : null,
              oi: typeof tick.oi === 'number' ? tick.oi : null,
              oiDayHigh: typeof tick.oi_day_high === 'number' ? tick.oi_day_high : null,
              oiDayLow: typeof tick.oi_day_low === 'number' ? tick.oi_day_low : null,
              totalBuyQty: typeof tick.total_buy_quantity === 'number' ? tick.total_buy_quantity : null,
              totalSellQty: typeof tick.total_sell_quantity === 'number' ? tick.total_sell_quantity : null,
              bestBid,
              bestBidQty,
              bestAsk,
              bestAskQty,
              askDepth3Qty,
              bidDepth3Qty,
              bidDepth5Qty,
              askDepth5Qty,
              imb5,
              spread,
              exchangeTs: tick.exchange_timestamp instanceof Date ? tick.exchange_timestamp.getTime() : null,
              receivedAt: now,
            };
            acctFullMap.set(key, ft);
            if (fullBatch) fullBatch.set(key, ft);
          }

          if (quotes) {
            const close = tick.ohlc?.close > 0 ? Number(tick.ohlc.close) : null;
            const change = close ? tick.last_price - close : null;
            const exchangeTs = tick.exchange_timestamp instanceof Date ? tick.exchange_timestamp.toISOString() : null;
            quotes.push({
              key,
              symbol: info.symbol,
              exchange: info.exchange,
              ltp: tick.last_price,
              close,
              change: change === null ? null : Number(change.toFixed(2)),
              changePct: change === null ? null : Number(((change / close) * 100).toFixed(2)),
              volume: typeof tick.volume_traded === 'number' ? tick.volume_traded : null,
              exchangeTs,
              ts: tsIso,
              source: 'ws',
            });
          }
        }
        if (quotes && quotes.length > 0) {
          this.marketGateway.broadcastTicks(state.userId, quotes);
        }
        if (legacy && Object.keys(legacy).length > 0) {
          this.listeners.forEach((cb) => {
            try { cb(legacy); } catch (e) { this.logger.error(e); }
          });
        }
        if (fullBatch && fullBatch.size > 0) {
          this.fullTickListeners.forEach((cb) => {
            try { cb(state.accountId, fullBatch); } catch (e) { this.logger.error(e); }
          });
        }
      });

      // Any frame from Kite (ticks and the ~1 s heartbeat) proves the feed is alive.
      ticker.on('message', () => {
        state.lastMessageAt = Date.now();
      });

      ticker.on('order_update', (order: any) => {
        if (state.retired || !order?.order_id) return;
        const update: OrderUpdateEvent = {
          orderId: String(order.order_id),
          status: order.status,
          exchange: order.exchange,
          tradingsymbol: order.tradingsymbol,
          transactionType: order.transaction_type,
          orderType: order.order_type,
          product: order.product,
          variety: order.variety,
          quantity: order.quantity,
          filledQuantity: order.filled_quantity,
          pendingQuantity: order.pending_quantity,
          price: order.price,
          triggerPrice: order.trigger_price,
          averagePrice: order.average_price,
          statusMessage: order.status_message ?? null,
          tag: order.tag ?? null,
          exchangeTs: order.exchange_timestamp ? new Date(order.exchange_timestamp).toISOString() : null,
        };
        this.marketGateway.emitOrderUpdate(state.userId, update);
        this.orderListeners.forEach((cb) => {
          try { cb(account.id, update); } catch (e) { this.logger.error(e); }
        });
      });

      ticker.on('connect', () => {
        // A reconnect the library had already scheduled before this connection was retired: close it again.
        if (state.retired) {
          state.disconnect();
          return;
        }
        this.logger.log(`Zerodha Ticker connected for account ${account.clientId}`);
        this.failedAccounts.delete(account.id);
        state.connected = true;
        state.lastMessageAt = Date.now();
        if (state.tokens.length > 0) {
          const fullTokens = state.tokens.filter((t: number) => state.fullTokens.has(t));
          const quoteTokens = state.tokens.filter((t: number) => !state.fullTokens.has(t));
          ticker.subscribe(state.tokens);
          if (quoteTokens.length > 0) ticker.setMode(ticker.modeQuote, quoteTokens);
          if (fullTokens.length > 0) ticker.setMode(ticker.modeFull, fullTokens);
        }
      });

      ticker.on('error', (err: any) => {
        const errMsg =
          err?.message ||
          err?.error_type ||
          (typeof err === 'object' && Object.keys(err).length > 0
            ? JSON.stringify(err)
            : String(err || 'Unknown connection error'));

        if (state.retired) return;
        if (isHandshakeAuthRejection(errMsg)) {
          void this.handleFeedAuthRejection(account, state, errMsg);
        } else {
          // Transient: the library reconnects on its own.
          this.logger.error(`Zerodha Ticker error for account ${account.clientId}: ${errMsg}`);
        }
      });

      ticker.on('disconnect', (error: any) => {
        state.connected = false;
        // If this ticker was torn down due to auth error, suppress noisy disconnect log
        if (this.failedAccounts.has(account.id)) {
          return;
        }
        let errDetail = 'Connection closed / Stream interrupted';
        if (typeof error === 'string') {
          errDetail = error;
        } else if (error?.message) {
          errDetail = error.message;
        } else if (error?.reason) {
          errDetail = error.reason;
        } else if (error?.code) {
          errDetail = `Code: ${error.code}`;
        }
        this.logger.warn(`Zerodha Ticker disconnected for account ${account.clientId}: ${errDetail}. Auto-reconnecting in background...`);
      });

      ticker.on('reconnect', (reconnectCount: number, reconnectInterval: number) => {
        if (this.failedAccounts.has(account.id)) {
          state.disconnect();
          return;
        }
        if (reconnectCount >= RECONNECT_GIVE_UP_AT) {
          // Retire before the library's own limit (where it would process.exit); the next 30 s sync opens a
          // fresh connection. Not marked failed: this is a network problem, not a bad token.
          this.logger.error(`Zerodha Ticker for account ${account.clientId} still down after ${reconnectCount} reconnect attempts. Retiring it; a fresh connection opens on the next sync.`);
          state.disconnect();
          if (this.tickers.get(account.id) === state) this.tickers.delete(account.id);
          return;
        }
        this.logger.log(`Zerodha Ticker reconnecting for account ${account.clientId}: attempt #${reconnectCount} (${reconnectInterval}ms interval)`);
      });

      ticker.on('noreconnect', () => {
        this.logger.error(`Zerodha Ticker reconnection attempts exhausted for account ${account.clientId}. Cleaning up ticker instance.`);
        this.failedAccounts.set(account.id, { timestamp: Date.now(), accessToken: account.accessToken });
        if (this.tickers.get(account.id) === state) this.tickers.delete(account.id);
      });

      // The clock index goes first so the token cap can never squeeze it out; being in `tokens` also makes
      // subscribeTokens skip it (it must stay in full mode).
      state.tokens = Array.from(new Set([...(state.clockToken ? [state.clockToken] : []), ...tokensToSubscribe])).slice(
        0,
        MAX_TOKENS_PER_TICKER,
      );
      ticker.connect();
      // Never leave an older connection running unreferenced (it would keep streaming and count against
      // Kite's per-API-key connection limit).
      const previous = this.tickers.get(account.id);
      if (previous && previous !== state) previous.disconnect?.();
      this.tickers.set(account.id, state);
    } catch (err: any) {
      const msg = err?.message || String(err || '');
      this.logger.error(`Failed to setup Zerodha Ticker for ${account.clientId || account.id}: ${msg}`);
      // A transient failure (network, 429, 5xx while loading the instrument master) is retried on the
      // next sync; only a hard failure (bad token etc.) blocks the account until re-authentication.
      if (!toKiteError(err).retryable) {
        this.failedAccounts.set(account.id, { timestamp: Date.now(), accessToken: account.accessToken });
      }
      this.tickers.delete(account.id);
    }
  }
}
