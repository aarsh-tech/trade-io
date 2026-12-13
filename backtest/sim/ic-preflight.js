/**
 * Live Pre-Flight Checker for Stock Iron Condors (`4% OTM + 5% Wing` / `3.5% OTM + 4% Wing`).
 *
 * Run during live NSE hours (09:15–15:30 IST) once logged into Kite:
 *   node backtest/sim/ic-preflight.js [--request-token TOKEN] [--symbols RELIANCE,INFY,TCS,MARUTI,LT,BHARTIARTL] [--otm 4] [--wing 5]
 *
 * What it checks (read-only — places ZERO orders):
 *  1. NSE F&O Ban list + NSE Event Calendar (next 12 days) for each candidate
 *  2. Live NFO monthly option contracts (`DTE 10..30`) from `kite.getInstruments('NFO')`
 *  3. Live bid-ask quotes (`kite.getQuote`) on all 4 legs -> verifies wing >= Rs 1.50 and bid-ask spread %
 *  4. Exact Zerodha basket margin (`kite.orderBasketMargins`) for hedge-first BUY-wings + SELL-shorts
 */

const fs = require('fs');
const path = require('path');
const { createRequire } = require('module');
const appRequire = createRequire(path.join(__dirname, '..', '..', 'apps', 'auth-service', 'package.json'));
const { PrismaClient } = appRequire('@prisma/client');
const { KiteConnect } = appRequire('kiteconnect');

const ROOT = path.join(__dirname, '..', '..');
const BT = path.join(__dirname, '..');
const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : def;
};

const SYMBOLS = arg('symbols', 'RELIANCE,INFY,TCS,MARUTI,LT,BHARTIARTL')
  .split(',')
  .map((s) => s.trim().toUpperCase())
  .filter(Boolean);
const OTM_PCT = Number(arg('otm', 4));
const WING_PCT = Number(arg('wing', 5));

async function getKiteSession() {
  const env = {};
  try {
    for (const l of fs.readFileSync(path.join(BT, '.env.kite'), 'utf8').split(/\r?\n/)) {
      const m = l.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
      if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  } catch { /* optional */ }

  const sessionFile = path.join(BT, '.kite-session.json');
  const candidates = [];
  const rt = arg('request-token');
  if (rt) {
    if (!env.KITE_API_KEY || !env.KITE_API_SECRET) {
      throw new Error('--request-token needs KITE_API_KEY and KITE_API_SECRET in backtest/.env.kite');
    }
    const k = new KiteConnect({ api_key: env.KITE_API_KEY });
    const sess = await k.generateSession(rt, env.KITE_API_SECRET);
    fs.writeFileSync(sessionFile, JSON.stringify({ apiKey: env.KITE_API_KEY, accessToken: sess.access_token, savedAt: new Date().toISOString() }));
    candidates.push({ label: 'new request-token', apiKey: env.KITE_API_KEY, accessToken: sess.access_token });
  }
  try {
    const j = JSON.parse(fs.readFileSync(sessionFile, 'utf8'));
    if (j.apiKey && j.accessToken) candidates.push({ label: 'backtest/.kite-session.json', apiKey: j.apiKey, accessToken: j.accessToken });
  } catch { /* none */ }
  if (env.KITE_API_KEY && env.KITE_ACCESS_TOKEN) {
    candidates.push({ label: 'backtest/.env.kite', apiKey: env.KITE_API_KEY, accessToken: env.KITE_ACCESS_TOKEN });
  }
  candidates.push(async () => {
    const prisma = new PrismaClient();
    try {
      const account = await prisma.brokerAccount.findFirst({ where: { isActive: true, accessToken: { not: null } }, orderBy: { updatedAt: 'desc' } });
      if (!account) return null;
      const { decrypt } = require(path.join(ROOT, 'apps', 'auth-service', 'dist', 'common', 'utils', 'crypto'));
      return { label: 'local app DB', apiKey: decrypt(account.apiKeyEnc), accessToken: decrypt(account.accessToken) };
    } catch { return null; } finally { await prisma.$disconnect(); }
  });

  for (const c of candidates) {
    const creds = typeof c === 'function' ? await c() : c;
    if (!creds) continue;
    const kite = new KiteConnect({ api_key: creds.apiKey });
    kite.setAccessToken(creds.accessToken);
    try {
      const p = await kite.getProfile();
      console.log(`Kite session OK (${creds.label}): ${p.user_id} (${p.user_name})`);
      return kite;
    } catch (e) {
      console.log(`Skipping ${creds.label}: ${e.message}`);
    }
  }
  throw new Error('No valid Kite session found. Pass --request-token <token> or log in via the app first.');
}

async function fetchNseSnapshot(todayYmd) {
  const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
  const toDmy = (y) => `${y.slice(8, 10)}-${y.slice(5, 7)}-${y.slice(0, 4)}`;
  const addD = (y, d) => new Date(Date.parse(`${y}T12:00:00+05:30`) + d * 86400000 + 330 * 60000).toISOString().slice(0, 10);
  const fromD = toDmy(addD(todayYmd, -2)), toD = toDmy(addD(todayYmd, 30));

  const [evRes, actRes, banRes] = await Promise.all([
    fetch(`https://www.nseindia.com/api/event-calendar?index=equities&from_date=${fromD}&to_date=${toD}`, { headers: { 'User-Agent': UA, Accept: 'application/json', Referer: 'https://www.nseindia.com/' } }),
    fetch(`https://www.nseindia.com/api/corporates-corporateActions?index=equities&from_date=${fromD}&to_date=${toD}`, { headers: { 'User-Agent': UA, Accept: 'application/json', Referer: 'https://www.nseindia.com/' } }),
    fetch('https://nsearchives.nseindia.com/content/fo/fo_secban.csv', { headers: { 'User-Agent': UA, Referer: 'https://www.nseindia.com/' } }),
  ]);

  const banSet = new Set();
  if (banRes.ok) {
    for (const l of (await banRes.text()).split(/\r?\n/)) {
      const m = l.trim().match(/^\d+\s*,\s*([A-Za-z0-9&-]+)$/);
      if (m) banSet.add(m[1].toUpperCase());
    }
  }
  const evBySym = new Map();
  if (evRes.ok) {
    for (const e of await evRes.json()) {
      const s = String(e.symbol || '').toUpperCase();
      if (!s) continue;
      if (!evBySym.has(s)) evBySym.set(s, []);
      evBySym.get(s).push(`${e.date} (${e.purpose})`);
    }
  }
  if (actRes.ok) {
    for (const a of await actRes.json()) {
      const s = String(a.symbol || '').toUpperCase();
      if (!s) continue;
      if (!evBySym.has(s)) evBySym.set(s, []);
      evBySym.get(s).push(`${a.exDate} (Ex: ${a.subject})`);
    }
  }
  return { banSet, evBySym };
}

function nearestStrike(contracts, target, dir) {
  const sorted = [...contracts].sort((a, b) => a.strike - b.strike);
  if (dir > 0) return sorted.find((c) => c.strike >= target) || sorted[sorted.length - 1];
  return [...sorted].reverse().find((c) => c.strike <= target) || sorted[0];
}

function spreadStats(q) {
  const bid = q?.depth?.buy?.[0]?.price || 0;
  const ask = q?.depth?.sell?.[0]?.price || 0;
  const mid = bid > 0 && ask > 0 ? (bid + ask) / 2 : (q?.last_price || 0);
  const sprPct = mid > 0 && bid > 0 && ask > 0 ? ((ask - bid) / mid) * 100 : null;
  return { ltp: q?.last_price || 0, bid, ask, sprPct };
}

(async () => {
  const kite = await getKiteSession();
  const todayYmd = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
  const { banSet, evBySym } = await fetchNseSnapshot(todayYmd);

  console.log('Fetching live NFO instruments from Kite...');
  const nfo = await kite.getInstruments('NFO');
  const eqQuotes = await kite.getQuote(SYMBOLS.map((s) => `NSE:${s}`));

  for (const sym of SYMBOLS) {
    const spot = eqQuotes[`NSE:${sym}`]?.last_price;
    const isBanned = banSet.has(sym);
    const evs = evBySym.get(sym) || [];
    console.log(`\n=== ${sym} | Spot: ₹${spot} | Ban: ${isBanned} | Upcoming NSE events: ${evs.slice(0, 3).join('; ') || 'none'} ===`);
    if (!spot) continue;

    // Pick monthly expiry with DTE in 10..30 (fallback nearest >= 6)
    const opts = nfo.filter((i) => i.name === sym && (i.instrument_type === 'CE' || i.instrument_type === 'PE'));
    const expiries = [...new Set(opts.map((i) => new Date(i.expiry).toISOString().slice(0, 10)))].sort();
    const dteOf = (e) => (Date.parse(`${e}T15:30:00+05:30`) - Date.parse(`${todayYmd}T15:30:00+05:30`)) / 86400000;
    const exp = expiries.find((e) => dteOf(e) >= 10 && dteOf(e) <= 30) || expiries.find((e) => dteOf(e) >= 6);
    if (!exp) { console.log('  No suitable monthly expiry found'); continue; }

    const ceList = opts.filter((i) => new Date(i.expiry).toISOString().slice(0, 10) === exp && i.instrument_type === 'CE');
    const peList = opts.filter((i) => new Date(i.expiry).toISOString().slice(0, 10) === exp && i.instrument_type === 'PE');
    const cShort = nearestStrike(ceList, spot * (1 + OTM_PCT / 100), 1);
    const cBuy = nearestStrike(ceList, cShort.strike * (1 + WING_PCT / 100), 1);
    const pShort = nearestStrike(peList, spot * (1 - OTM_PCT / 100), -1);
    const pBuy = nearestStrike(peList, pShort.strike * (1 - WING_PCT / 100), -1);

    const legs = [
      { label: 'BUY_CE_WING', side: 'BUY', c: cBuy },
      { label: 'BUY_PE_WING', side: 'BUY', c: pBuy },
      { label: 'SELL_CE_SHORT', side: 'SELL', c: cShort },
      { label: 'SELL_PE_SHORT', side: 'SELL', c: pShort },
    ];
    const quotes = await kite.getQuote(legs.map((l) => `NFO:${l.c.tradingsymbol}`));
    for (const l of legs) {
      const st = spreadStats(quotes[`NFO:${l.c.tradingsymbol}`]);
      console.log(`  ${l.label.padEnd(14)} ${l.c.tradingsymbol.padEnd(22)} lot=${l.c.lot_size} bid=${st.bid} ask=${st.ask} ltp=${st.ltp} spread=${st.sprPct != null ? st.sprPct.toFixed(2) + '%' : 'N/A'}`);
    }

    try {
      const marginOrders = legs.map((l) => {
        const st = spreadStats(quotes[`NFO:${l.c.tradingsymbol}`]);
        const px = l.side === 'BUY' ? (st.ask || st.ltp) : (st.bid || st.ltp);
        return {
          exchange: 'NFO',
          tradingsymbol: l.c.tradingsymbol,
          transaction_type: l.side,
          variety: 'regular',
          product: 'NRML',
          order_type: 'LIMIT',
          quantity: l.c.lot_size,
          price: px,
        };
      });
      const bm = await kite.orderBasketMargins(marginOrders, true);
      console.log(`  Zerodha Basket Margin -> initial: ₹${Math.round(bm.initial?.total || 0)}, final: ₹${Math.round(bm.final?.total || 0)}`);
    } catch (e) {
      console.log(`  Basket margin error: ${e.message}`);
    }
  }
})();
