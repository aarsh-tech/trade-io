// EMA-VWAP AUTO-mode pipeline simulator on the aligned 5m cache (sim/prep.js).
// Mirrors apps/auth-service/src/strategy/smart-stock-picker.ts (getTopCandidateStocks) and emavwap.engine.ts
// (auto scan -> evaluateStockSetupRaw + volume gate -> arm -> trigger -> placeTrade SL/target/qty -> exits -> daily locks),
// at 5m resolution with an OHLC path model (green bar o->l->h->c, red bar o->h->l->c), Zerodha intraday costs and slippage.
// Every rule that differs from the live engine is a named option in DEFAULTS so variants can be compared.
// Entry timeframe: the data says which (data.tfMin 5 = this 5m cache, 1 = sim/data-1m.js). With 1m entries the stop's
// swing shelf and buffer come from 5m candles (incl. the forming one) and the 15-EMA exit runs on 5m closes, as live.
const fs = require('fs');
const path = require('path');

const CACHE = path.join(__dirname, 'cache');
const SLOTS = 75;

function loadData() {
  const meta = JSON.parse(fs.readFileSync(path.join(CACHE, 'meta.json'), 'utf8'));
  const S = meta.stocks.length, D = meta.days.length, N = D * SLOTS;
  const f = {};
  for (const name of meta.fields) {
    const buf = fs.readFileSync(path.join(CACHE, `${name}.f32`));
    f[name] = new Float32Array(buf.buffer, buf.byteOffset, buf.length / 4);
  }
  const rd = (n) => { const b = fs.readFileSync(path.join(CACHE, n)); return new Float32Array(b.buffer, b.byteOffset, b.length / 4); };
  const niftyC = rd('nifty_c.f32'), niftyO = rd('nifty_o.f32');
  // Per stock-day summaries.
  const SD = S * D;
  const dOpen = new Float32Array(SD).fill(NaN), dHigh = new Float32Array(SD).fill(NaN), dLow = new Float32Array(SD).fill(NaN), dClose = new Float32Array(SD).fill(NaN);
  const dVal = new Float32Array(SD).fill(0); // traded value (Rs) of the whole day
  for (let st = 0; st < S; st++) {
    const base = st * N;
    for (let d = 0; d < D; d++) {
      let o = NaN, h = -Infinity, l = Infinity, c = NaN, val = 0;
      for (let s = 0; s < SLOTS; s++) {
        const k = base + d * SLOTS + s; const cc = f.c[k];
        if (!(cc > 0)) continue;
        if (Number.isNaN(o)) o = f.o[k];
        if (f.h[k] > h) h = f.h[k];
        if (f.l[k] < l) l = f.l[k];
        c = cc; val += cc * f.v[k];
      }
      const j = st * D + d;
      if (!Number.isNaN(o)) { dOpen[j] = o; dHigh[j] = h; dLow[j] = l; dClose[j] = c; dVal[j] = val; }
    }
  }
  return { meta, S, D, N, f, niftyC, niftyO, dOpen, dHigh, dLow, dClose, dVal, slots: SLOTS, tfMin: 5 };
}

const DEFAULTS = {
  capital: 15000,          // live free cash (sizing + price filter)
  stopLossRs: 500,         // max loss per trade (risk sizing) and daily loss lock
  targetRs: 500,           // daily profit lock
  maxTradesPerDay: 2,
  dailyLock: true,
  scanDepth: 20,
  // picker
  ranking: 'MOMENTUM',         // 'MOMENTUM' (legacy) | 'IN_PLAY' (live smart-stock-picker.ts)
  minAvgValueCr: 0,            // min 10-session average daily traded value (Rs Cr) for IN_PLAY
  turnoverW: 20, turnoverCap: 200,
  wPrev: 220, wOpen: 180, wExt: 90, wRange: 80,
  rvolBoost: true, pdhBoost: true,
  minPrice: 30,
  chaseMaxFromOpenPct: null,   // skip candidates already this far from the open (null = off, live)
  chaseMaxDayPct: null,
  minTurnoverCr: 0,            // extra liquidity floor at scan time
  // setups
  setups: ['DIRECT', 'OPEN_DRIVE', 'PULLBACK_REJECTION', 'TREND_BREAKDOWN', 'TREND_CONT_SHORT', 'INSIDE_CANDLE'],
  longTrendBreakout: false,    // TREND_BREAKOUT is disabled for longs in live config
  openDriveStrictOR: false,    // true = OPEN_DRIVE requires real ORH/ORL break (no 0.2% slack or bounce-only shortcut)
  orbMaxEmaStretchPct: null,   // null = legacy Math.max(4, dynMaxEmaDist * 2); live uses 6
  setupBoosts: null,           // optional { DIRECT, OPEN_DRIVE, PULLBACK_REJECTION, TREND_BREAKDOWN, INSIDE_CANDLE } overrides
  requireTrendMatch: false,    // setup direction must equal the picker's LONG/SHORT
  directions: ['LONG', 'SHORT'],
  volumeGate: true, minZ: 1.5, rvolFloor: 1.5, minRvolFallback: 2.5,
  // timing (slot = 5m bar index, 0 = 09:15)
  firstEntrySlot: 0,           // earliest setup candle (0 = 09:15 bar -> scan at 09:20)
  entryCutoffSlot: null,       // no entries at/after 15:00 (null = 15:00 on the data's timeframe)
  // stop / target
  minSlPct: 0.85, maxSlPct: 2.2,
  targetMode: 'FULL',          // FULL (0.5 x ATR, 0.5R..2R) | R (fixed multiple) | EMA (5m close beyond 15-EMA)
                               // PARTIAL (book partialFraction at the FULL target) | QUICK (book it at quickTargetR);
                               // both: runner stop to break-even (+2 ticks), runner rides the 15-EMA 5m close exit
  quickTargetR: 0.5, partialFraction: 0.5,
  targetAtrMult: 0.5, targetMinR: 0.5, targetMaxR: 2,
  targetR: 1.5,
  stagnation: true, stagnationBars: null, stagnationPct: 0.25, // null = 35 minutes
  stagSkipPartial: false,      // no stagnation exit once the partial is booked (the runner rides the 15-EMA)
  reEntry: false,              // live: the scanner moves activeSymbol off the exited (cooled-down) stock, which drops the re-entry
  marketFilterPct: null,       // block LONG when NIFTY < -x% from open, SHORT when > +x% (null = off)
  // costs
  slipTicks: 1, slipPct: 0.01, // adverse per stop/market fill: ticks + % of price
  costs: true,
  lockSteps: null,             // [[triggerR, lockR], ...]: once price reaches +triggerR, stop moves to +lockR (ratchet)
  emaCapR: null,               // EMA mode: also take the whole position off at +emaCapR (null = off)
  trail: null,                 // { trigger, floor, gap, rs }: once profit reaches `trigger` the stop goes to `floor` and then
                               // follows the best price at `gap` behind it (ratchet); rs = values in ₹ per trade, else in R
  atrSessions: 3,              // prior sessions in the daily ATR (live uses 10 since 8d1e8e2)
  stopAtrMult: null,           // widen the max stop to stopAtrMult x daily ATR when that is larger than maxSlPct (null = off)
  stopAtrCapPct: 3,            // ...but never beyond this %
  skipCappedPct: null,         // skip when the structural stop is more than this % beyond the max stop distance (null = off)
  maxEmaDistPct: null,         // skip entries this % or more beyond the 5m 15-EMA (null = off)
  maxEmaDistAtr: null,         // same, in multiples of daily ATR
  minEmaDistPct: null,         // skip entries less than this % beyond the 5m 15-EMA (null = off)
  minEmaDistAtr: null,         // same, in multiples of daily ATR
  maxAtrPct: null,             // skip stocks whose daily ATR % is above this
  minDayMovePct: null,         // skip entries where the stock is less than this % past the previous close in the trade's direction
  minEntryRvol: null,          // skip entries whose volume so far today is below this x the 10-session average to the same time
  minStopNoise: null,          // skip when stop distance < this x the avg 5m bar range of the last 10 bars
  // EMA-mode exit rule (5m data only). Defaults = live: one 5m close beyond the 15-EMA.
  exitOnlyAfterR: null,        // EMA mode: no candle-close exit until MFE >= this R (before it: stop or 15:05 only)
  adversePath: false,          // open-position bars always run against the trade first (long: low then high), for lock/trail realism
  exitEma: 15,                 // EMA period for the close exit (15 uses the cached EMA, others computed on the fly)
  exitConfirm: 1,              // consecutive closes beyond the EMA needed
  exitSwingBars: null,         // instead: close beyond the extreme of the previous n bars (null = off)
  exitVwap: false,             // instead: close beyond VWAP
  exitLooseAfterR: null,       // apply the loose rule (exitEma2 / exitSwingBars2) only once MFE >= this R; before it, the live 15-EMA rule
  exitEma2: null, exitSwingBars2: null, exitConfirm2: 1,
  dayLossRs: null,             // daily loss lock (null = stopLossRs)
  secondAfterWinOnly: false,   // with maxTradesPerDay 2: a 2nd trade only after the 1st won (day still under targetRs)
  secondAfterLossOnly: false,  // with maxTradesPerDay 2: a 2nd trade only after the 1st lost
  entryHook: null,             // (ctx) => false skips the entry; any other object is stored on the trade as t.feat
  cooldownMin: 45,             // a closed stock is off the scanner for this long
  sameStockReentry: false,     // with secondAfterLossOnly: the 2nd trade must be the same stock and side as the stopped one
  // early stop-out handling (all off = live: the initial stop is an intrabar SL-M order)
  closeStopHardMult: null,     // the initial stop fires only on a 5m close beyond it; an intrabar hard stop sits at this x the stop distance
  graceBars: 0, graceMult: 2,  // for the first graceBars bars after entry the intrabar stop sits at graceMult x the stop distance
  sizeRiskMult: 1,             // size qty on this x the stop distance (= the wide/hard multiple keeps the worst loss at stopLossRs)
  entryRetracePct: null,       // after the trigger, enter only on a limit fill this % of price back from the trigger
  retraceWaitBars: 2,          // ...within the trigger bar and this many more bars, else the setup is dropped
  // opening-range entry experiments (12 Oct, NETWEB late entry); all off = live
  orbTriggerOR: false,         // OPEN_DRIVE triggers at the 09:15 candle's high/low instead of the signal candle's (already through = enter at the close)
  odMinZ: null, odRvolFloor: null, // separate volume-gate thresholds for OPEN_DRIVE / ORB_EARLY (null = same as minZ / rvolFloor)
  orbEarly: false,             // at the 09:15 close: green first candle above its VWAP arms a stop entry at its high (red: at its low)
  orbMulti: false,             // with orbEarly: arm EVERY top-N stock's ORB_EARLY setup at 09:20 and take the first to trigger (same bar: best score)
  orbStop: null,               // ORB_EARLY stop: 'ORL' = the opening candle's far side, 'MID' = its middle (null = live swing-shelf stop)
  orbMaxSlPct: null,           // max stop % for ORB_EARLY trades (null = maxSlPct)
  orbMinRvol: null,            // ORB_EARLY: opening candle volume must be >= this x its 10-session same-slot average
  // stop placement experiments (14 Oct, TATAELXSI); null = live structural shelf stop capped at maxSlPct
  stopRef: null,               // 'VWAP' = just beyond the 5m VWAP; 'ATR5' = stopRefMult x avg 5m bar range (last 14 bars)
  stopRefMult: 2, stopRefBufPct: 0.2, stopRefMaxPct: 3, // ATR5 multiple; VWAP buffer %; cap % for both (qty still sized to stopLossRs)
  exitEmaSession: false,       // the pre-lock 15-EMA close exit uses an EMA restarted at each day's first bar (no overnight lag after a gap)
  // pullback entry (15 Oct, NETWEB/TATAELXSI): after the trigger fires, don't enter; wait for price to pull back to the line
  // and a rejection candle, then enter. null = live (enter on the trigger).
  // { line: 'VWAP'|'EMA'|'EITHER', tolPct, rejBars, maxWait (bars), entry: 'CLOSE'|'BREAK', brkBars }
  // touch = bar reaches within tolPct of the line; rejection = within rejBars of a touch, a bar closing back on the trend side
  // of the line with a body in the trend direction. CLOSE = enter at its close; BREAK = stop entry at its low/high.
  // Stop = beyond the pullback's swing extreme (live sizeTrade buffer + maxSlPct cap). A close beyond the setup stop cancels.
  pbEntry: null,
  pbMinVwapDistPct: null,       // with pbEntry: wait for the pullback only when the trigger is >= this % past VWAP (else enter live-style)
  maxOrderQty: null,           // the app's RMS "Max Quantity per Order" (null = none); live refuses a larger entry
  maxOrderQtyMode: 'skip',     // 'skip' = the entry is refused (live today), 'cap' = trade maxOrderQty shares instead
};

const tickOf = (p) => (p >= 10000 ? 1 : p >= 5000 ? 0.5 : p >= 2000 ? 0.1 : 0.05);
const roundTick = (p, t) => Math.round(p / t) * t;

function zerodhaCosts(buyVal, sellVal) {
  const brk = Math.min(20, 0.0003 * buyVal) + Math.min(20, 0.0003 * sellVal);
  const stt = 0.00025 * sellVal;
  const exch = 0.0000297 * (buyVal + sellVal);
  const sebi = 0.000001 * (buyVal + sellVal);
  const gst = 0.18 * (brk + exch + sebi);
  const stamp = 0.00003 * buyVal;
  return brk + stt + exch + sebi + gst + stamp;
}

// First level crossed along an OHLC path that starts at `start` (price) and visits `pts` in order.
// checks: [{ level, up }] (up = triggers when price >= level). Returns { i, price, seg } or null.
function firstHit(start, pts, checks) {
  let prev = start;
  for (const c of checks) if (c.up ? prev >= c.level : prev <= c.level) return { i: checks.indexOf(c), price: prev, seg: 0, gap: true };
  for (let p = 0; p < pts.length; p++) {
    const next = pts[p];
    let best = null, bestDist = Infinity;
    for (let ci = 0; ci < checks.length; ci++) {
      const c = checks[ci];
      const hit = c.up ? (prev < c.level && next >= c.level) : (prev > c.level && next <= c.level);
      if (hit) { const dist = Math.abs(c.level - prev); if (dist < bestDist) { bestDist = dist; best = ci; } }
    }
    if (best !== null) return { i: best, price: checks[best].level, seg: p, gap: false };
    prev = next;
  }
  return null;
}
const pathPts = (o, h, l, c) => (c >= o ? [l, h, c] : [h, l, c]);

function makeSim(data, userCfg = {}) {
  const cfg = { ...DEFAULTS, ...userCfg };
  const { S, D, N, f, dOpen, dHigh, dLow, dClose, dVal } = data;
  const SLOTS = data.slots || 75, TF = data.tfMin || 5;
  const bars = (min) => Math.round(min / TF); // minutes -> entry bars
  if (cfg.entryCutoffSlot === null) cfg.entryCutoffSlot = bars(345);
  if (cfg.stagnationBars === null) cfg.stagnationBars = bars(35);
  const setupsOn = new Set(cfg.setups);
  const dirsOn = new Set(cfg.directions);

  const K = (st, d, s) => st * N + d * SLOTS + s;
  const valid = (k) => f.c[k] > 0;
  const emaCache = data.emaCache || (data.emaCache = {});
  const emaOf = (p) => {
    if (p === 15) return f.ema;
    if (emaCache[p]) return emaCache[p];
    const out = new Float32Array(f.c.length).fill(NaN), m = 2 / (p + 1);
    for (let st = 0; st < S; st++) { let e = null, sum = 0, cnt = 0; for (let i = st * N; i < (st + 1) * N; i++) { const c = f.c[i]; if (!(c > 0)) continue; if (e === null) { sum += c; if (++cnt === p) e = sum / p; } else e = (c - e) * m + e; out[i] = e === null ? NaN : e; } }
    return (emaCache[p] = out);
  };
  // same EMA, but restarted from the first bar of every day
  const emaSessionOf = (p) => {
    const key = `S${p}`; if (emaCache[key]) return emaCache[key];
    const out = new Float32Array(f.c.length).fill(NaN), m = 2 / (p + 1);
    for (let st = 0; st < S; st++) for (let d = 0; d < D; d++) { let e = null; for (let s = 0; s < SLOTS; s++) { const i = st * N + d * SLOTS + s, c = f.c[i]; if (!(c > 0)) continue; e = e === null ? c : (c - e) * m + e; out[i] = e; } }
    return (emaCache[key] = out);
  };
  // true when the bar k (bar s) closes beyond the exit line for a position on side long, using rule r
  const exitHit = (p, st, d, s, k, r) => {
    const long = p.side === 'LONG';
    const beyond = (kk, ss) => {
      if (r.vwap) return long ? f.c[kk] < f.vwap[kk] : f.c[kk] > f.vwap[kk];
      if (r.swing) { const prev = lastBars(st, d, ss - 1, r.swing); if (prev.length < r.swing) return false; let x = long ? Infinity : -Infinity; for (const q of prev) x = long ? Math.min(x, f.l[q]) : Math.max(x, f.h[q]); return long ? f.c[kk] < x : f.c[kk] > x; }
      const E = r.session ? emaSessionOf(r.ema) : emaOf(r.ema); return long ? f.c[kk] < E[kk] : f.c[kk] > E[kk];
    };
    if (!beyond(k, s)) return false;
    for (let i = 1; i < r.confirm; i++) { const kk = K(st, d, s - i); if (s - i <= p.slot - 1 || !valid(kk) || !beyond(kk, s - i)) return false; }
    return true;
  };

  // previous valid bar index (crosses into earlier days), or -1
  const prevBar = (st, d, s) => {
    let dd = d, ss = s - 1;
    for (let guard = 0; guard < 200; guard++) {
      if (ss < 0) { dd--; ss = SLOTS - 1; if (dd < 0) return -1; }
      const k = K(st, dd, ss); if (valid(k)) return k; ss--;
    }
    return -1;
  };
  // last n valid bars ending at (d, s), most recent last
  const lastBars = (st, d, s, n) => {
    const out = [];
    let dd = d, ss = s;
    for (let guard = 0; guard < 300 && out.length < n; guard++) {
      if (ss < 0) { dd--; ss = SLOTS - 1; if (dd < 0) break; }
      const k = K(st, dd, ss); if (valid(k)) out.push(k); ss--;
    }
    return out.reverse();
  };
  // engine fetches ~5 calendar days -> ~3 prior sessions
  const atrPct = (st, d) => {
    let sum = 0, n = 0;
    for (let k = 1; k <= cfg.atrSessions && d - k >= 0; k++) { const j = st * D + d - k; if (dOpen[j] > 0) { sum += (dHigh[j] - dLow[j]) / dOpen[j] * 100; n++; } }
    const a = n ? sum / n : 2.5;
    return Math.max(1.2, Math.min(10, a));
  };

  // 1m data only: 5m candles ending with the one forming at 1m bar s. todayOnly = today's from 09:15; else the last `n` (across days).
  function fiveMinBars(st, d, s, todayOnly, n = Infinity) {
    const out = [];
    let dd = d, b = Math.floor(s / 5), last = s;
    for (let guard = 0; guard < 400 && out.length < n; guard++) {
      if (b < 0) { if (todayOnly) break; dd--; if (dd < 0) break; b = SLOTS / 5 - 1; last = SLOTS - 1; }
      let h = -Infinity, l = Infinity, c = NaN;
      for (let m = b * 5; m <= Math.min(last, b * 5 + 4); m++) { const k = K(st, dd, m); if (!valid(k)) continue; if (f.h[k] > h) h = f.h[k]; if (f.l[k] < l) l = f.l[k]; c = f.c[k]; }
      if (c > 0) out.push({ h, l, c });
      b--; last = SLOTS - 1;
    }
    return out.reverse();
  }

  function volumeOk(st, d, s, od = false) {
    if (!cfg.volumeGate) return true;
    const minZ = od && cfg.odMinZ !== null ? cfg.odMinZ : cfg.minZ, rvolFloor = od && cfg.odRvolFloor !== null ? cfg.odRvolFloor : cfg.rvolFloor;
    const k = K(st, d, s); const vol = f.v[k];
    const hist = [];
    for (let back = 1; back <= 14 && hist.length < 10 && d - back >= 0; back++) { const v = f.v[K(st, d - back, s)]; if (v > 0) hist.push(v); }
    if (vol > 0 && hist.length >= 6) {
      const mean = hist.reduce((a, b) => a + b, 0) / hist.length;
      const logs = hist.map(Math.log); const lm = logs.reduce((a, b) => a + b, 0) / logs.length;
      const sd = Math.max(0.2, Math.sqrt(logs.reduce((a, b) => a + (b - lm) ** 2, 0) / (logs.length - 1)));
      return (Math.log(vol) - lm) / sd >= minZ && vol / mean >= rvolFloor;
    }
    if (hist.length >= 2) { const base = hist.slice(0, 3).reduce((a, b) => a + b, 0) / Math.min(3, hist.length); return vol / base >= cfg.minRvolFallback; }
    return true;
  }

  // ── evaluateStockSetupRaw port. Returns setup or null. ──
  function evalSetup(st, d, s) {
    const kc = K(st, d, s); if (!valid(kc)) return null;
    const kp = prevBar(st, d, s); if (kp < 0) return null;
    const cl = f.c[kc], op = f.o[kc], hi = f.h[kc], lo = f.l[kc];
    const ce = f.ema[kc], cv = f.vwap[kc], pe = f.ema[kp];
    if (!(ce > 0) || !(cv > 0) || !(pe > 0)) return null;
    // today's bars
    const today = [];
    for (let ss = 0; ss <= s; ss++) { const k = K(st, d, ss); if (valid(k)) today.push(k); }
    if (!today.length) return null;
    const dayOpen = f.o[today[0]];
    let dayHigh = -Infinity, dayLow = Infinity;
    for (const k of today) { if (f.h[k] > dayHigh) dayHigh = f.h[k]; if (f.l[k] < dayLow) dayLow = f.l[k]; }
    const moveFromOpenPct = dayOpen > 0 ? (cl - dayOpen) / dayOpen * 100 : 0;
    const atr = atrPct(st, d);
    const extPct = Math.max(4.5, Math.min(14, atr * 1.6));
    const exhaustPct = Math.max(3, Math.min(12, atr * 1.35));
    const recent = lastBars(st, d, s, 10);
    const avgRangePct = recent.reduce((a, k) => a + (f.h[k] - f.l[k]) / (f.c[k] || 1) * 100, 0) / Math.max(1, recent.length);
    const dynMaxEmaDist = Math.max(0.75, Math.min(2.2, avgRangePct * 1.8));
    const lookback = Math.min(6, Math.max(3, today.length));
    let shelfLow = Infinity, shelfHigh = -Infinity, slRangePct = avgRangePct;
    if (TF === 1) {
      // live passes 5m candles (incl. the forming one): shelf = last 3-6 of today's, buffer from the last 10 (across days)
      const today5 = fiveMinBars(st, d, s, true), last10 = fiveMinBars(st, d, s, false, 10);
      const sh = today5.slice(Math.max(0, today5.length - Math.min(6, Math.max(3, today5.length))));
      for (const b of sh) { if (b.l < shelfLow) shelfLow = b.l; if (b.h > shelfHigh) shelfHigh = b.h; }
      if (last10.length) slRangePct = last10.reduce((a, b) => a + (b.h - b.l) / (b.c || 1) * 100, 0) / last10.length;
    } else {
      const shelf = today.slice(Math.max(0, today.length - lookback));
      for (const k of shelf) { if (f.l[k] < shelfLow) shelfLow = f.l[k]; if (f.h[k] > shelfHigh) shelfHigh = f.h[k]; }
    }
    const tick = tickOf(cl);
    const vb = Math.max(tick * 4, cl * (slRangePct * 0.01 * 0.35));
    const minB = Math.max(tick * 8, cl * cfg.minSlPct / 100), maxB = Math.max(tick * 15, cl * cfg.maxSlPct / 100);
    const shelfSl = (dir, ext) => {
      if (dir === 'LONG') {
        const sw = (dayLow > 0 && cl - dayLow <= maxB) ? Math.min(dayLow, shelfLow, ext) : Math.min(shelfLow, ext);
        return roundTick(cl - Math.min(maxB, Math.max(minB, cl - (sw - vb))), tick);
      }
      const sw = (dayHigh > 0 && dayHigh - cl <= maxB) ? Math.max(dayHigh, shelfHigh, ext) : Math.max(shelfHigh, ext);
      return roundTick(cl + Math.min(maxB, Math.max(minB, sw + vb - cl)), tick);
    };
    const boostOf = (type, def) => (cfg.setupBoosts && cfg.setupBoosts[type] != null ? cfg.setupBoosts[type] : def);
    const mk = (trend, type, trig, sl, candleSlot, boost) => ({ trend, type, trigger: trig, sl, candleSlot, boost: boostOf(type, boost), atr });

    // 1. fresh crossover (latest today, within 2 bars, still valid, not exhausted)
    if (setupsOn.has('DIRECT')) {
      let latest = null, ci = -1;
      for (let ss = 1; ss <= s; ss++) {
        const k = K(st, d, ss), k0 = K(st, d, ss - 1);
        if (!valid(k) || !valid(k0)) continue;
        const e0 = f.ema[k0], e1 = f.ema[k], v0 = f.vwap[k0], v1 = f.vwap[k];
        if (!(e0 > 0 && e1 > 0)) continue;
        const c1 = f.c[k], o1 = f.o[k];
        if (e0 <= v0 && e1 > v1 && c1 >= v1 && c1 >= e1 && c1 >= o1) { latest = 'LONG'; ci = ss; }
        else if (e0 >= v0 && e1 < v1 && c1 <= v1 && c1 <= e1 && c1 <= o1) { latest = 'SHORT'; ci = ss; }
      }
      if (latest && s - ci <= 2 && Math.abs(cl - dayOpen) / dayOpen * 100 <= exhaustPct) {
        const ok = latest === 'LONG' ? (ce > cv && cl >= cv * 0.998) : (ce < cv && cl <= cv * 1.002);
        if (ok) {
          const kx = K(st, d, ci); const isL = latest === 'LONG';
          return mk(latest, 'DIRECT', isL ? f.h[kx] : f.l[kx], shelfSl(latest, isL ? f.l[kx] : f.h[kx]), ci, 500);
        }
      }
    }
    // 1b. early opening-range breakout: at the close of the first candle, a stop entry at its high (green) / low (red)
    if (cfg.orbEarly && today.length === 1) {
      let rvOk = true;
      if (cfg.orbMinRvol) { const hv = []; for (let b = 1; b <= 14 && hv.length < 10 && d - b >= 0; b++) { const v = f.v[K(st, d - b, s)]; if (v > 0) hv.push(v); } rvOk = hv.length >= 5 && f.v[kc] / (hv.reduce((a, b) => a + b, 0) / hv.length) >= cfg.orbMinRvol; }
      const orbSl = (dir) => cfg.orbStop === 'ORL' ? (dir === 'LONG' ? lo : hi) : cfg.orbStop === 'MID' ? roundTick((hi + lo) / 2, tick) : shelfSl(dir, dir === 'LONG' ? lo : hi);
      if (rvOk && cl > op && cl >= cv) return mk('LONG', 'ORB_EARLY', hi, orbSl('LONG'), s, 520);
      if (rvOk && cl < op && cl <= cv) return mk('SHORT', 'ORB_EARLY', lo, orbSl('SHORT'), s, 520);
      if (cfg.orbMulti) return null;
    }
    // 2. opening range drive (2..8 bars today)
    if (setupsOn.has('OPEN_DRIVE') && today.length >= 2 && today.length <= 8) {
      const orh = f.h[today[0]], orl = f.l[today[0]];
      const maxStretch = cfg.orbMaxEmaStretchPct != null ? cfg.orbMaxEmaStretchPct : Math.max(4, dynMaxEmaDist * 2);
      if (cl < op && cl <= cv && cl <= ce) {
        const broke = cfg.openDriveStrictOR ? (cl < orl) : (lo <= orl * 1.002 || cl < orl);
        const rej = !cfg.openDriveStrictOR && dayHigh > 0 && (dayHigh - cl) / dayHigh >= 0.015;
        const dist = (ce - cl) / cl * 100;
        if ((broke || rej) && dist <= maxStretch && Math.abs(moveFromOpenPct) <= extPct) return mk('SHORT', 'OPEN_DRIVE', cfg.orbTriggerOR ? Math.max(lo, orl) : lo, shelfSl('SHORT', Math.max(hi, cv)), s, 520);
      }
      if (cl > op && cl >= cv && cl >= ce) {
        const broke = cfg.openDriveStrictOR ? (cl > orh) : (hi >= orh * 0.998 || cl > orh);
        const bnc = !cfg.openDriveStrictOR && dayLow > 0 && (cl - dayLow) / dayLow >= 0.015;
        const dist = (cl - ce) / cl * 100;
        if ((broke || bnc) && dist <= maxStretch && moveFromOpenPct <= extPct) return mk('LONG', 'OPEN_DRIVE', cfg.orbTriggerOR ? Math.min(hi, orh) : hi, shelfSl('LONG', Math.min(lo, cv)), s, 520);
      }
    }
    const down = cl <= cv && cl <= ce, up = cl >= cv && cl >= ce;
    // 3. pullback rejection
    if (setupsOn.has('PULLBACK_REJECTION') && today.length >= 3) {
      if (down && (f.h[kp] >= pe * 0.998 || hi >= ce * 0.998) && cl < op && cl < ce) return mk('SHORT', 'PULLBACK_REJECTION', lo, shelfSl('SHORT', hi), s, 450);
      if (up && (f.l[kp] <= pe * 1.002 || lo <= ce * 1.002) && cl > op && cl > ce) return mk('LONG', 'PULLBACK_REJECTION', hi, shelfSl('LONG', lo), s, 450);
    }
    // 4. day-low breakdown / day-high breakout
    if (today.length >= 2) {
      let sumV = 0; for (const k of today) sumV += f.v[k];
      const surge = f.v[kc] >= sumV / today.length * 1.15;
      if (setupsOn.has('TREND_BREAKDOWN') && down) {
        let pl = Infinity; for (let i = 0; i < today.length - 1; i++) pl = Math.min(pl, f.l[today[i]]); if (pl === Infinity) pl = lo;
        const dist = (ce - cl) / cl * 100;
        const over = dist > Math.max(3.8, dynMaxEmaDist * 2) || Math.abs(moveFromOpenPct) > extPct;
        if (!over && (lo <= pl * 1.003 || moveFromOpenPct <= -1)) {
          const pdl = dLow[st * D + d - 1];
          return mk('SHORT', 'TREND_BREAKDOWN', Math.min(pl, lo), shelfSl('SHORT', hi), s, 350 + Math.round(Math.abs(moveFromOpenPct) * 40) + (surge ? 80 : 0) + (pdl && lo <= pdl ? 120 : 0));
        }
      }
      if (cfg.longTrendBreakout && up) {
        let ph = -Infinity; for (let i = 0; i < today.length - 1; i++) ph = Math.max(ph, f.h[today[i]]); if (ph === -Infinity) ph = hi;
        const dist = (cl - ce) / cl * 100;
        const over = dist > Math.max(3.8, dynMaxEmaDist * 2) || moveFromOpenPct > extPct;
        if (!over && (hi >= ph * 0.997 || moveFromOpenPct >= 1)) return mk('LONG', 'TREND_BREAKOUT', Math.max(ph, hi), shelfSl('LONG', lo), s, 350 + Math.round(moveFromOpenPct * 40) + (surge ? 80 : 0));
      }
      // 5. trend continuation
      if (setupsOn.has('TREND_CONT_SHORT') && down) {
        const dist = (ce - cl) / cl * 100;
        if (dist <= Math.max(4, dynMaxEmaDist * 2) && Math.abs(moveFromOpenPct) <= extPct) return mk('SHORT', 'TREND_CONT_SHORT', lo, shelfSl('SHORT', Math.max(hi, ce)), s, 320 + (surge ? 60 : 0));
      }
      if (cfg.longTrendBreakout && up) {
        const dist = (cl - ce) / cl * 100;
        if (dist <= Math.max(4, dynMaxEmaDist * 2) && moveFromOpenPct <= extPct) return mk('LONG', 'TREND_CONT_LONG', hi, shelfSl('LONG', Math.min(lo, ce)), s, 320 + (surge ? 60 : 0));
      }
    }
    // 6. inside candle
    if (setupsOn.has('INSIDE_CANDLE') && (up || down) && hi <= f.h[kp] && lo >= f.l[kp]) {
      const tr = up ? 'LONG' : 'SHORT';
      return mk(tr, 'INSIDE_CANDLE', tr === 'LONG' ? f.h[kp] : f.l[kp], shelfSl(tr, tr === 'LONG' ? f.l[kp] : f.h[kp]), s, 180);
    }
    return null;
  }

  function evalSetupGated(st, d, s) {
    const su = evalSetup(st, d, s);
    if (!su || !dirsOn.has(su.trend)) return null;
    if (!volumeOk(st, d, su.candleSlot, su.type === 'OPEN_DRIVE' || su.type === 'ORB_EARLY')) return null;
    return su;
  }

  // ── smart picker at the close of bar s ──
  // expCum: per stock expected cumulative volume curve for day d (avg of prior 10 sessions), computed once per day.
  function pickerTopN(d, s, run, expCum, excluded) {
    const maxBP = cfg.capital * 5;
    const opening = (s + 1) * TF <= 5; // quotes up to 09:20 (live: isMarketOpening)
    const res = [];
    for (let st = 0; st < S; st++) {
      if (excluded.has(st)) continue;
      const k = K(st, d, s); if (!valid(k)) continue;
      const ltp = f.c[k];
      if (ltp < Math.max(30, cfg.minPrice) || ltp > maxBP) continue;
      const pc = dClose[st * D + d - 1]; if (!(pc > 0)) continue;
      const ro = run.open[st], rh = run.high[st], rl = run.low[st], vol = run.vol[st];
      if (!(ro > 0)) continue;
      if (Math.abs(ro - pc) / pc * 100 > 15) continue;
      const fromOpen = (ltp - ro) / ro * 100, day = (ltp - pc) / pc * 100, range = (rh - rl) / ro * 100;
      const turnCr = vol * ltp / 1e7;
      if (turnCr < (opening ? 0.1 : 0.3) && vol < (opening ? 1000 : 5000)) continue;
      if (turnCr < cfg.minTurnoverCr) continue;
      const isOL = Math.abs(ro - rl) / ro <= 0.0025 && ltp > ro && fromOpen >= 0.2;
      const isOH = Math.abs(rh - ro) / ro <= 0.0025 && ltp < ro && fromOpen <= -0.2;
      if (Math.abs(fromOpen) < 0.2 && Math.abs(day) < 0.5 && range < 0.6 && !isOL && !isOH) continue;
      if (Math.abs(day) >= 19 || Math.abs(fromOpen) >= 17) continue;
      if (cfg.chaseMaxFromOpenPct !== null && Math.abs(fromOpen) > cfg.chaseMaxFromOpenPct) continue;
      if (cfg.chaseMaxDayPct !== null && Math.abs(day) > cfg.chaseMaxDayPct) continue;
      const fromLow = rl > 0 ? (ltp - rl) / rl * 100 : 0, fromHigh = rh > 0 ? (rh - ltp) / rh * 100 : 0;
      const tw = Math.min(turnCr, cfg.turnoverCap) * cfg.turnoverW;
      const shortScore = Math.round(Math.max(0, -day) * cfg.wPrev + Math.max(0, -fromOpen) * cfg.wOpen + fromHigh * cfg.wExt + range * cfg.wRange + tw + (isOH ? 250 : 0));
      const longScore = Math.round(Math.max(0, day) * cfg.wPrev + Math.max(0, fromOpen) * cfg.wOpen + fromLow * cfg.wExt + range * cfg.wRange + tw + (isOL ? 250 : 0));
      res.push({ st, ltp, trend: longScore >= shortScore ? 'LONG' : 'SHORT', score: Math.max(longScore, shortScore), vol, day, fromOpen });
    }
    if (cfg.ranking === 'IN_PLAY') {
      res.sort((a, b) => Math.abs(b.day) - Math.abs(a.day));
      const out = [];
      for (let idx = 0; idx < res.length; idx++) {
        const c = res[idx];
        const inPool = idx < 100;
        let atr = null, avgValCr = null, rvol = 1, pdh = 0, pdl = 0;
        if (inPool) {
          let sumA = 0, nA = 0, sumV = 0, nV = 0;
          for (let k = 1; k <= 10 && d - k >= 0; k++) {
            const j = c.st * D + d - k;
            if (dOpen[j] > 0 && dHigh[j] >= dLow[j]) { sumA += (dHigh[j] - dLow[j]) / dOpen[j] * 100; nA++; }
            if (dVal && dVal[j] > 0) { sumV += dVal[j] / 1e7; nV++; }
          }
          if (nA >= 3) atr = Math.max(0.8, sumA / nA);
          if (nV >= 3) avgValCr = sumV / nV;
          const e = expCum[c.st];
          if (e && e[s] > 0) rvol = c.vol / e[s];
          const jp = c.st * D + d - 1;
          pdh = dHigh[jp]; pdl = dLow[jp];
        }
        if (cfg.minAvgValueCr > 0 && avgValCr !== null && avgValCr < cfg.minAvgValueCr) continue;
        const dir = c.day >= 0 ? 1 : -1;
        c.trend = dir > 0 ? 'LONG' : 'SHORT';
        if (!atr) {
          c.score = Math.round(Math.abs(c.day) * 100);
        } else {
          const relAtr = Math.min(2, Math.abs(c.day) / atr);
          const driveAtr = Math.min(2, Math.max(0, (dir * c.fromOpen) / atr));
          const rv = Math.min(9, Math.max(0.25, rvol));
          const past = dir > 0 ? (pdh > 0 && c.ltp > pdh) : (pdl > 0 && c.ltp < pdl);
          c.score = Math.round(1000 * (relAtr + driveAtr / 2) * Math.sqrt(rv)) + (past ? 150 : 0);
        }
        out.push(c);
      }
      out.sort((a, b) => b.score - a.score);
      return out.slice(0, cfg.scanDepth);
    }
    res.sort((a, b) => b.score - a.score);
    if (cfg.rvolBoost) {
      for (const c of res.slice(0, 40)) {
        const e = expCum[c.st]; if (!e) continue;
        const exp = e[s]; if (exp > 0) c.score += Math.min(250, Math.round(c.vol / exp * 60));
      }
      res.sort((a, b) => b.score - a.score);
    }
    const top = res.slice(0, Math.max(cfg.scanDepth, 12));
    if (cfg.pdhBoost) {
      for (const c of top) {
        const j = c.st * D + d - 1; const pdh = dHigh[j], pdl = dLow[j], pdc = dClose[j];
        if (c.trend === 'LONG' && pdh > 0) { if (c.ltp >= pdh) c.score += 400; else if ((pdh - c.ltp) / c.ltp * 100 < 0.8) c.score -= 500; }
        else if (c.trend === 'SHORT' && pdl > 0) { if (c.ltp <= pdl) c.score += 400; else if ((c.ltp - pdl) / c.ltp * 100 < 0.8) c.score -= 500; }
        if (pdc > 0 && ((c.trend === 'LONG' && c.ltp > pdc) || (c.trend === 'SHORT' && c.ltp < pdc))) c.score += 200;
      }
    }
    // live re-sorts the whole list after the boosts, then slices to the limit
    res.sort((a, b) => b.score - a.score);
    return res.slice(0, cfg.scanDepth);
  }

  // placeTrade: SL + target + qty
  function sizeTrade(st, d, side, entry, motherLow, motherHigh, atr, type, slot = null) {
    const tick = tickOf(entry);
    let maxD = Math.max(tick * 15, entry * (type === 'ORB_EARLY' && cfg.orbMaxSlPct ? cfg.orbMaxSlPct : cfg.maxSlPct) / 100);
    if (cfg.stopAtrMult) maxD = Math.max(maxD, Math.min(entry * cfg.stopAtrCapPct / 100, entry * atr * cfg.stopAtrMult / 100));
    const minD = Math.max(tick * 8, entry * cfg.minSlPct / 100);
    let sl, rawD = 0;
    if (side === 'LONG') {
      let raw;
      if (motherLow && motherLow < entry) { const b = Math.max(tick * 4, motherLow * 0.002); raw = motherLow <= entry - b ? motherLow - b : entry - b; }
      else raw = entry - Math.max(tick * 10, entry * 0.011);
      rawD = entry - raw;
      if (cfg.skipCappedPct !== null && entry - raw > maxD * (1 + cfg.skipCappedPct / 100)) return null;
      sl = roundTick(Math.min(entry - minD, Math.max(raw, entry - maxD)), tick);
      if (sl >= entry) sl = roundTick(entry - tick * 5, tick);
    } else {
      let raw;
      if (motherHigh && motherHigh > entry) { const b = Math.max(tick * 4, motherHigh * 0.002); raw = motherHigh >= entry + b ? motherHigh + b : entry + b; }
      else raw = entry + Math.max(tick * 10, entry * 0.011);
      rawD = raw - entry;
      if (cfg.skipCappedPct !== null && raw - entry > maxD * (1 + cfg.skipCappedPct / 100)) return null;
      sl = roundTick(Math.max(entry + minD, Math.min(raw, entry + maxD)), tick);
      if (sl <= entry) sl = roundTick(entry + tick * 5, tick);
    }
    if (cfg.stopRef && slot !== null) {
      const kp = K(st, d, Math.max(0, slot - 1)), long = side === "LONG";
      let sd = null;
      if (cfg.stopRef === "VWAP") { const vw = f.vwap[kp]; if (vw > 0) sd = long ? entry - vw * (1 - cfg.stopRefBufPct / 100) : vw * (1 + cfg.stopRefBufPct / 100) - entry; }
      else { const rb = lastBars(st, d, Math.max(0, slot - 1), 14); sd = cfg.stopRefMult * rb.reduce((a, k) => a + (f.h[k] - f.l[k]), 0) / Math.max(1, rb.length); }
      if (sd !== null) { sd = Math.min(entry * cfg.stopRefMaxPct / 100, Math.max(minD, sd)); sl = roundTick(long ? entry - sd : entry + sd, tick); rawD = sd; }
    }
    const risk = Math.max(tick, Math.abs(entry - sl));
    let dist;
    if (cfg.targetMode === 'R') dist = risk * cfg.targetR;
    else if (cfg.targetMode === 'QUICK') dist = risk * cfg.quickTargetR;
    else dist = Math.min(risk * cfg.targetMaxR, Math.max(risk * cfg.targetMinR, entry * atr / 100 * cfg.targetAtrMult));
    dist = Math.max(dist, tick * 3);
    const tgt = roundTick(side === 'LONG' ? entry + dist : entry - dist, tick);
    const deploy = cfg.capital * 0.85;
    const affordable = Math.floor(deploy / (entry / 5));
    if (affordable < 1) return null;
    const riskQty = Math.floor(cfg.stopLossRs / (risk * cfg.sizeRiskMult));
    if (riskQty < 1) return null;
    const capQty = Math.max(1, Math.floor(cfg.capital * 0.5 * 5 / entry));
    let qty = Math.max(1, Math.min(riskQty, capQty, affordable));
    if (cfg.maxOrderQty && qty > cfg.maxOrderQty) { if (cfg.maxOrderQtyMode === 'skip') return null; qty = cfg.maxOrderQty; }
    return { sl, tgt, risk, qty, tick, rawPct: rawD / entry * 100 };
  }

  function run(dayFrom = 0, dayTo = D) {
    const trades = [];
    const ring = Array.from({ length: S }, () => []); // last 10 cumulative-volume curves per stock
    for (let d = 0; d < D; d++) {
      // expected cumulative curve for today from prior sessions
      const expCum = new Array(S);
      for (let st = 0; st < S; st++) {
        const r = ring[st]; if (r.length < 3) { expCum[st] = null; continue; }
        const e = new Float32Array(SLOTS);
        for (let s = 0; s < SLOTS; s++) { let sum = 0; for (const cur of r) sum += cur[s]; e[s] = sum / r.length; }
        expCum[st] = e;
      }
      if (d >= dayFrom && d < dayTo && d >= 11) simulateDay(d, expCum, trades);
      // push today's curve
      for (let st = 0; st < S; st++) {
        const cur = new Float32Array(SLOTS); let run = 0, any = false;
        for (let s = 0; s < SLOTS; s++) { const v = f.v[K(st, d, s)]; if (v > 0) { run += v; any = true; } cur[s] = run; }
        if (any) { ring[st].push(cur); if (ring[st].length > 10) ring[st].shift(); }
      }
    }
    return trades;
  }

  function simulateDay(d, expCum, trades) {
    const run = { open: new Float32Array(S).fill(NaN), high: new Float32Array(S), low: new Float32Array(S), vol: new Float32Array(S) };
    let orbList = [];
    let watch = null;
    let lastClosed = null, pos = null, armed = null, pending = null, nTrades = 0, dayPnl = 0, locked = false, reEntry = null, reEntryUsed = false;
    const cooldown = new Map(); // st -> slot until (exclusive)
    const invalidated = new Set(); // `${st}:${candleSlot}`
    const nC = data.niftyC, nO = data.niftyO;
    const niftyOpen = nO[d * SLOTS];

    const closeTrade = (exitPx, slot, reason) => {
      const p = pos; const long = p.side === 'LONG';
      const bq = p.bookedQty || 0, rq = p.qty - bq, bpx = p.bookedPx || 0;
      const gross = (long ? exitPx - p.entry : p.entry - exitPx) * rq + (long ? bpx - p.entry : p.entry - bpx) * bq;
      const outVal = exitPx * rq + bpx * bq;
      const buyVal = long ? p.entry * p.qty : outVal, sellVal = long ? outVal : p.entry * p.qty;
      const cost = cfg.costs ? zerodhaCosts(buyVal, sellVal) : 0;
      const riskRs = p.risk * p.qty;
      trades.push({ day: data.meta.days[d], sym: data.meta.stocks[p.st], side: p.side, type: p.type, entrySlot: p.slot, exitSlot: slot, entry: p.entry, exit: exitPx, qty: p.qty, riskRs, gross, cost, net: gross - cost, R: gross / riskRs, netR: (gross - cost) / riskRs, reason, slPct: p.risk / p.entry * 100, notional: p.entry * p.qty, partial: bq > 0, feat: p.feat, atr: p.atr, emaDist: p.emaDist, rawPct: p.rawPct, noise: p.noise, pb: !!p.pb });
      dayPnl += gross;
      cooldown.set(p.st, slot + bars(cfg.cooldownMin)); // 45 min live
      if (cfg.reEntry && reason === 'TARGET' && long && !reEntryUsed) reEntry = { st: p.st, swing: exitPx };
      pos = null;
      if (cfg.dailyLock && (dayPnl >= cfg.targetRs || dayPnl <= -(cfg.dayLossRs || cfg.stopLossRs))) locked = true;
      lastClosed = { st: p.st, side: p.side, gross };
    };
    const slip = (px, tick, adverse) => px + adverse * (cfg.slipTicks * tick + px * cfg.slipPct / 100);

    const openTrade = (st, side, entryPx, slot, type, motherLow, motherHigh, atr, limitFill = false) => {
      if (locked || nTrades >= cfg.maxTradesPerDay) return false;
      if (nTrades >= 1 && cfg.secondAfterWinOnly && lastClosed && lastClosed.gross <= 0) return false;
      if (nTrades >= 1 && cfg.secondAfterLossOnly && lastClosed && lastClosed.gross > 0) return false;
      if (nTrades >= 1 && cfg.sameStockReentry && lastClosed && (lastClosed.st !== st || lastClosed.side !== side)) return false;
      if (cfg.marketFilterPct !== null && niftyOpen > 0) {
        const nc = nC[d * SLOTS + slot]; const chg = (nc - niftyOpen) / niftyOpen * 100;
        if (side === 'LONG' && chg < -cfg.marketFilterPct) return false;
        if (side === 'SHORT' && chg > cfg.marketFilterPct) return false;
      }
      if (cfg.skipCounterPrevPct && d >= 2) {
        const c1 = data.dClose[st * D + d - 1], c2 = data.dClose[st * D + d - 2];
        if (c1 > 0 && c2 > 0) { const ch = (c1 - c2) / c2 * 100; if (side === 'SHORT' ? ch > cfg.skipCounterPrevPct : ch < -cfg.skipCounterPrevPct) return false; }
      }
      if (cfg.maxAtrPct !== null && atr > cfg.maxAtrPct) return false;
      if (cfg.minDayMovePct) {
        const pc = dClose[st * D + d - 1];
        if (pc > 0 && (side === 'LONG' ? entryPx - pc : pc - entryPx) / pc * 100 < cfg.minDayMovePct) return false;
      }
      if (cfg.minEntryRvol) {
        const s0 = Math.max(0, slot - 1); let v = 0, hv = 0, hn = 0;
        for (let ss = 0; ss <= s0; ss++) { const x = f.v[K(st, d, ss)]; if (x > 0) v += x; }
        for (let b = 1; b <= 10 && d - b >= 0; b++) { let x = 0; for (let ss = 0; ss <= s0; ss++) { const y = f.v[K(st, d - b, ss)]; if (y > 0) x += y; } if (x > 0) { hv += x; hn++; } }
        if (hn && v / (hv / hn) < cfg.minEntryRvol) return false;
      }
      const kPrev = K(st, d, Math.max(0, slot - 1)), emaP = f.ema[kPrev];
      if (emaP > 0) {
        const distPct = (side === 'LONG' ? entryPx - emaP : emaP - entryPx) / entryPx * 100;
        if (cfg.maxEmaDistPct !== null && distPct >= cfg.maxEmaDistPct) return false;
        if (cfg.minEmaDistPct && distPct < cfg.minEmaDistPct) return false;
        if (cfg.minEmaDistAtr && distPct < cfg.minEmaDistAtr * atr) return false;
        if (cfg.maxEmaDistAtr !== null && distPct >= cfg.maxEmaDistAtr * atr) return false;
      }
      const z = sizeTrade(st, d, side, entryPx, motherLow, motherHigh, atr, type, slot);
      if (!z) return false;
      if (cfg.minStopNoise !== null) {
        const rb = lastBars(st, d, Math.max(0, slot - 1), 10);
        const avgR = rb.reduce((a, k) => a + (f.h[k] - f.l[k]), 0) / Math.max(1, rb.length);
        if (z.risk < cfg.minStopNoise * avgR) return false;
      }
      let feat = null;
      if (cfg.entryHook) { feat = cfg.entryHook({ data, st, d, slot, side, entryPx, type, atr, sl: z.sl, risk: z.risk, nTrades }); if (feat === false) return false; }
      const fill = limitFill ? entryPx : slip(entryPx, z.tick, side === 'LONG' ? 1 : -1);
      pos = { feat, st, side, entry: fill, sl: z.sl, sl0: z.sl, tgt: z.tgt, risk: Math.abs(fill - z.sl), risk0: Math.abs(fill - z.sl), qty: z.qty, slot, type, tick: z.tick, atr, emaDist: emaP > 0 ? (side === 'LONG' ? entryPx - emaP : emaP - entryPx) / entryPx * 100 : null, rawPct: z.rawPct,
        noise: (() => { const rb = lastBars(st, d, Math.max(0, slot - 1), 10); return rb.reduce((a, k) => a + (f.h[k] - f.l[k]), 0) / Math.max(1, rb.length) / entryPx * 100; })() };
      nTrades++;
      return true;
    };

    // closeStopHardMult: the untouched initial stop exits on a 5m close beyond it
    const closeStopCheck = (s, k) => {
      const p = pos; if (!p || !cfg.closeStopHardMult || p.sl !== p.sl0) return;
      const long = p.side === 'LONG';
      if (long ? f.c[k] <= p.sl : f.c[k] >= p.sl) closeTrade(slip(f.c[k], p.tick, long ? -1 : 1), s, 'SL_CLOSE');
    };
    // entryRetracePct: a limit order back from the trigger; fills on the path start..pts of bar s
    const tryPending = (s, start, pts) => {
      const a = pending, long = a.trend === 'LONG';
      const hit = firstHit(start, pts, [{ level: a.limit, up: !long }]);
      if (!hit) return;
      pending = null;
      const px = hit.gap ? start : a.limit;
      if (openTrade(a.st, a.trend, px, s, a.type, long ? a.inv : a.trigger, long ? a.trigger : a.inv, a.atr, true)) {
        manage(s, px, hit.gap ? pts : pts.slice(hit.seg), true);
        closeStopCheck(s, K(a.st, d, s));
      }
    };

    // pbEntry: start watching a triggered setup for the pullback (from the next bar)
    const pbWanted = (a, s, px) => { if (cfg.pbMinVwapDistPct === null) return true; const vw = f.vwap[K(a.st, d, Math.max(0, s - 1))]; if (!(vw > 0)) return false; return (a.trend === 'LONG' ? px - vw : vw - px) / px * 100 >= cfg.pbMinVwapDistPct; };
    const startWatch = (a, s, px) => { watch = { ...a, since: s, swing: px, lastTouch: null, brk: null, until: s + cfg.pbEntry.maxWait }; };
    const stepWatch = (s) => {
      const w = watch, P = cfg.pbEntry, long = w.trend === 'LONG', k = K(w.st, d, s);
      if (s <= w.since) return;
      const drop = () => { cooldown.set(w.st, s + bars(15)); watch = null; };
      if (s > w.until || s >= cfg.entryCutoffSlot) return drop();
      if (!valid(k)) return;
      const o = f.o[k], h = f.h[k], l = f.l[k], c = f.c[k], pts = pathPts(o, h, l, c);
      if (w.brk) {
        if (s > w.brk.until) w.brk = null;
        else {
          const hit = firstHit(o, pts, [{ level: w.brk.level, up: long }, { level: w.brk.cancel, up: !long }]);
          if (hit && hit.i === 0) {
            const px = hit.gap ? o : w.brk.level; watch = null;
            if (openTrade(w.st, w.trend, px, s, w.type, long ? w.swing : null, long ? null : w.swing, w.atr)) { pos.pb = true; manage(s, px, hit.gap ? pts : pts.slice(hit.seg), true); closeStopCheck(s, k); }
            else cooldown.set(w.st, s + bars(15));
            return;
          }
          if (hit && hit.i === 1) w.brk = null;
        }
      }
      w.swing = long ? Math.min(w.swing, l) : Math.max(w.swing, h);
      if (long ? c <= w.inv : c >= w.inv) return drop();
      const ve = f.vwap[k], ee = f.ema[k];
      const L = P.line === 'VWAP' ? ve : P.line === 'EMA' ? ee : (long ? Math.max(ve, ee) : Math.min(ve, ee));
      if (!(L > 0)) return;
      if (long ? l <= L * (1 + P.tolPct / 100) : h >= L * (1 - P.tolPct / 100)) w.lastTouch = s;
      const rej = w.lastTouch !== null && s - w.lastTouch <= P.rejBars && (long ? c > L && c > o : c < L && c < o);
      if (!rej || w.brk) return;
      if (P.entry === 'CLOSE') {
        watch = null;
        if (s + 1 >= cfg.entryCutoffSlot) return;
        if (openTrade(w.st, w.trend, c, s + 1, w.type, long ? w.swing : null, long ? null : w.swing, w.atr)) pos.pb = true;
        else cooldown.set(w.st, s + bars(15));
      } else w.brk = { level: long ? h : l, cancel: long ? l : h, until: s + P.brkBars };
    };

    // manage open position along bar `s` path starting at `startPx` (after entry) / bar open
    const partialMode = cfg.targetMode === 'PARTIAL' || cfg.targetMode === 'QUICK';
    const manage = (s, startPx, pts, entryBar) => {
      const p = pos; const long = p.side === 'LONG';
      let slLv = p.sl;
      if (p.sl === p.sl0) {
        const wide = (m) => roundTick(long ? p.entry - p.risk0 * m : p.entry + p.risk0 * m, p.tick);
        if (cfg.closeStopHardMult) slLv = wide(cfg.closeStopHardMult);
        else if (cfg.graceBars && s - p.slot < cfg.graceBars) slLv = wide(cfg.graceMult);
      }
      const checks = [{ level: slLv, up: !long, kind: 'SL' }];
      if (partialMode && !p.partialDone) checks.push({ level: p.tgt, up: long, kind: 'PARTIAL' });
      if (cfg.targetMode === 'FULL' || cfg.targetMode === 'R') checks.push({ level: long ? p.tgt + p.tick : p.tgt - p.tick, up: long, kind: 'TARGET' });
      if (cfg.emaCapR) { p.tgt = roundTick(long ? p.entry + p.risk * cfg.emaCapR : p.entry - p.risk * cfg.emaCapR, p.tick); checks.push({ level: p.tgt, up: long, kind: 'TARGET' }); }
      if (cfg.lockSteps) {
        p.lockIdx = p.lockIdx || 0;
        if (p.lockIdx < cfg.lockSteps.length) { const [tr] = cfg.lockSteps[p.lockIdx]; checks.push({ level: long ? p.entry + p.risk0 * tr : p.entry - p.risk0 * tr, up: long, kind: 'LOCK' }); }
      }
      if (cfg.trail) {
        const tpx = (v) => (cfg.trail.rs ? v / p.qty : v * p.risk0);
        if (!p.trailOn) checks.push({ level: long ? p.entry + tpx(cfg.trail.trigger) : p.entry - tpx(cfg.trail.trigger), up: long, kind: 'TRAIL_ON' });
        else { const step = Math.max(p.tick, tpx(cfg.trail.gap) / 5); checks.push({ level: long ? p.best + step : p.best - step, up: long, kind: 'TRAIL' }); }
      }
      const stag = cfg.stagnation && !entryBar && s - p.slot >= cfg.stagnationBars && !(cfg.stagSkipPartial && p.partialDone);
      if (stag) {
        const up = p.entry * (1 + cfg.stagnationPct / 100), dn = p.entry * (1 - cfg.stagnationPct / 100);
        if (startPx <= up && startPx >= dn) { closeTrade(slip(startPx, p.tick, long ? -1 : 1), s, 'STAGNATION'); return; }
        checks.push({ level: startPx > up ? up : dn, up: !(startPx > up), kind: 'STAGNATION' });
      }
      const hit = firstHit(startPx, pts, checks);
      if (!hit) return;
      const c = checks[hit.i];
      if (c.kind === 'LOCK') {
        const [, lr] = cfg.lockSteps[p.lockIdx++];
        const ns = roundTick(long ? p.entry + p.risk0 * lr : p.entry - p.risk0 * lr, p.tick);
        if (long ? ns > p.sl : ns < p.sl) p.sl = ns;
        manage(s, hit.price, hit.gap ? pts : pts.slice(hit.seg), true);
        return;
      }
      if (c.kind === 'TRAIL_ON' || c.kind === 'TRAIL') {
        const tpx = (v) => (cfg.trail.rs ? v / p.qty : v * p.risk0);
        p.best = hit.gap ? hit.price : c.level;
        let ns = long ? p.best - tpx(cfg.trail.gap) : p.best + tpx(cfg.trail.gap);
        if (c.kind === 'TRAIL_ON') { p.trailOn = true; const fl = long ? p.entry + tpx(cfg.trail.floor) : p.entry - tpx(cfg.trail.floor); ns = long ? Math.max(ns, fl) : Math.min(ns, fl); }
        ns = roundTick(ns, p.tick);
        if (long ? ns > p.sl : ns < p.sl) p.sl = ns;
        manage(s, hit.price, hit.gap ? pts : pts.slice(hit.seg), true);
        return;
      }
      if (c.kind === 'PARTIAL') {
        // live bookPartial: market-sell floor(qty x fraction) once price reaches the first target; too small to split = ride all
        p.partialDone = true;
        const bq = Math.floor(p.qty * Math.min(0.9, Math.max(0.1, cfg.partialFraction)));
        if (bq >= 1 && p.qty - bq >= 1) {
          p.bookedQty = bq; p.bookedPx = slip(hit.price, p.tick, long ? -1 : 1);
          const be = roundTick(long ? p.entry + p.tick * 2 : p.entry - p.tick * 2, p.tick);
          if (long ? be > p.sl : be < p.sl) p.sl = be;
        }
        manage(s, hit.price, hit.gap ? pts : pts.slice(hit.seg), true);
        return;
      }
      if (c.kind === 'SL') closeTrade(slip(hit.gap ? hit.price : c.level, p.tick, long ? -1 : 1), s, c.level === p.sl ? 'SL' : 'SL_HARD');
      else if (c.kind === 'TARGET') closeTrade(hit.gap ? hit.price : p.tgt, s, 'TARGET');
      else closeTrade(slip(c.level, p.tick, long ? -1 : 1), s, 'STAGNATION');
    };

    for (let s = 0; s < SLOTS; s++) {
      // running day stats including bar s (quote at its close)
      for (let st = 0; st < S; st++) {
        const k = K(st, d, s); if (!valid(k)) continue;
        if (Number.isNaN(run.open[st])) { run.open[st] = f.o[k]; run.high[st] = f.h[k]; run.low[st] = f.l[k]; run.vol[st] = 0; }
        if (f.h[k] > run.high[st]) run.high[st] = f.h[k];
        if (f.l[k] < run.low[st]) run.low[st] = f.l[k];
        run.vol[st] += f.v[k];
      }

      // 15:05 square-off at the open of the 15:05 bar
      if (pos && s >= bars(350)) { let px = NaN; for (let ss = s; ss >= 0 && !(px > 0); ss--) { const k = K(pos.st, d, ss); if (valid(k)) px = ss === s ? f.o[k] : f.c[k]; } closeTrade(slip(px, pos.tick, pos.side === 'LONG' ? -1 : 1), s, 'EOD'); }

      // intrabar: open position
      if (pos) {
        const k = K(pos.st, d, s);
        if (valid(k)) {
          const p = pos;
          manage(s, f.o[k], cfg.adversePath ? (p.side === 'LONG' ? [f.l[k], f.h[k], f.c[k]] : [f.h[k], f.l[k], f.c[k]]) : pathPts(f.o[k], f.h[k], f.l[k], f.c[k]), false);
          closeStopCheck(s, k);
          // 15-EMA candle-close exit (EMA mode) at the bar close
          if (pos === p && (cfg.targetMode === 'EMA' || partialMode)) {
            const long = p.side === 'LONG';
            if (TF === 5) {
              const fav = long ? f.h[k] - p.entry : p.entry - f.l[k]; p.mfeR = Math.max(p.mfeR || 0, fav / p.risk0);
              const loose = cfg.exitLooseAfterR !== null && p.mfeR >= cfg.exitLooseAfterR;
              const r = loose ? { ema: cfg.exitEma2 || 15, swing: cfg.exitSwingBars2, confirm: cfg.exitConfirm2 }
                : cfg.exitLooseAfterR !== null ? { ema: 15, confirm: 1, session: cfg.exitEmaSession } : { ema: cfg.exitEma, swing: cfg.exitSwingBars, confirm: cfg.exitConfirm, vwap: cfg.exitVwap, session: cfg.exitEmaSession };
              if (!(cfg.exitOnlyAfterR !== null && p.mfeR < cfg.exitOnlyAfterR) && exitHit(p, p.st, d, s, k, r)) closeTrade(slip(f.c[k], p.tick, long ? -1 : 1), s, 'EMA');
            }
            else if (s % 5 === 4 && f.c5[k] > 0 && f.ema5[k] > 0 && (long ? f.c5[k] < f.ema5[k] : f.c5[k] > f.ema5[k])) closeTrade(slip(f.c5[k], p.tick, long ? -1 : 1), s, 'EMA');
          }
        }
      }

      // pending limit entry (entryRetracePct)
      if (!pos && pending) {
        const k = K(pending.st, d, s);
        if (s > pending.until || s >= cfg.entryCutoffSlot) { cooldown.set(pending.st, s + bars(15)); pending = null; }
        else if (valid(k)) tryPending(s, f.o[k], pathPts(f.o[k], f.h[k], f.l[k], f.c[k]));
      }
      if (pending) continue;
      if (!pos && watch) stepWatch(s);
      if (watch) continue;

      // intrabar: every armed opening-range setup (orbMulti); the first to trigger is taken
      if (!pos && orbList.length) {
        const hits = [];
        for (const a of orbList.slice()) {
          const k = K(a.st, d, s); if (!valid(k)) continue;
          if (s > a.slot + 4) { orbList.splice(orbList.indexOf(a), 1); continue; }
          const long = a.trend === 'LONG', o = f.o[k], pts = pathPts(o, f.h[k], f.l[k], f.c[k]);
          const hit = firstHit(o, pts, [{ level: a.trigger, up: long }, { level: a.inv, up: !long }]);
          if (hit && hit.i === 1) orbList.splice(orbList.indexOf(a), 1);
          else if (hit && hit.i === 0) hits.push({ a, hit, pts, k, o });
        }
        if (hits.length) {
          hits.sort((x, y) => y.a.score - x.a.score);
          const { a, hit, pts, k, o } = hits[0]; const long = a.trend === 'LONG';
          orbList = []; armed = null;
          const px = hit.gap ? o : a.trigger;
          if (openTrade(a.st, a.trend, px, s, a.type, long ? a.inv : a.trigger, long ? a.trigger : a.inv, a.atr)) { manage(s, px, pts.slice(hit.seg), true); closeStopCheck(s, k); }
        }
      }

      // intrabar: armed setup waiting for its trigger
      if (!pos && armed && s > armed.slot) {
        const k = K(armed.st, d, s);
        if (s > armed.slot + armed.maxWait) {
          cooldown.set(armed.st, s + bars(15)); invalidated.add(`${armed.st}:${armed.candleSlot}`); armed = null;
        } else if (valid(k)) {
          const long = armed.trend === 'LONG';
          const o = f.o[k], pts = pathPts(o, f.h[k], f.l[k], f.c[k]);
          const checks = [{ level: armed.trigger, up: long }];
          if (armed.inv) checks.push({ level: armed.inv, up: !long });
          const hit = firstHit(o, pts, checks);
          if (hit && hit.i === 0 && s < cfg.entryCutoffSlot) {
            const a = armed; armed = null;
            const px = hit.gap ? o : a.trigger;
            if (cfg.pbEntry && pbWanted(a, s, px)) startWatch(a, s, px);
            else if (cfg.entryRetracePct) {
              pending = { ...a, limit: roundTick(long ? px * (1 - cfg.entryRetracePct / 100) : px * (1 + cfg.entryRetracePct / 100), tickOf(px)), until: s + cfg.retraceWaitBars };
              tryPending(s, px, pts.slice(hit.seg));
            } else if (openTrade(a.st, a.trend, px, s, a.type, long ? a.inv : a.trigger, long ? a.trigger : a.inv, a.atr)) {
              const rest = pts.slice(hit.seg);
              manage(s, px, rest, true);
              closeStopCheck(s, k);
              if (pos && cfg.targetMode === 'EMA') { /* candle-close exit only from the next bar */ }
            }
          } else if (hit && hit.i === 1) {
            cooldown.set(armed.st, s + bars(15)); invalidated.add(`${armed.st}:${armed.candleSlot}`); armed = null;
          } else if (hit && hit.i === 0) armed = null; // after cutoff
        }
      }

      // ── decisions at the close of bar s ──
      if (pos || locked || nTrades >= cfg.maxTradesPerDay) continue;
      if (s < cfg.firstEntrySlot || s + 1 >= cfg.entryCutoffSlot) continue; // instant entries at 15:00 are blocked

      // trend re-entry (long only, once a day): close above EMA, VWAP and the exit price
      if (reEntry && !armed) {
        const k = K(reEntry.st, d, s);
        if (valid(k) && f.c[k] > f.ema[k] && f.c[k] > f.vwap[k] && f.c[k] > reEntry.swing) {
          const r = reEntry; reEntry = null; reEntryUsed = true;
          openTrade(r.st, 'LONG', f.c[k], s + 1, 'REENTRY', Math.min(f.l[k], f.ema[k]), r.swing, atrPct(r.st, d));
          if (pos) continue;
        }
      }

      if (cfg.orbEarly && cfg.orbMulti && s === 0) {
        for (const c of pickerTopN(d, s, run, expCum, new Set())) {
          const su = evalSetupGated(c.st, d, s);
          if (su && su.type === 'ORB_EARLY') orbList.push({ st: c.st, trend: su.trend, trigger: su.trigger, inv: su.sl, slot: s, type: su.type, atr: su.atr, score: c.score + su.boost });
        }
      }
      const idle = armed && s >= armed.slot + 1;
      if (armed && !idle) continue;
      const excluded = new Set();
      for (const [st, until] of cooldown) if (s < until) excluded.add(st);
      const cands = pickerTopN(d, s, run, expCum, excluded);
      let best = null;
      for (const c of cands) {
        const su = evalSetupGated(c.st, d, s);
        if (!su) continue;
        if (cfg.requireTrendMatch && su.trend !== c.trend) continue;
        if (invalidated.has(`${c.st}:${su.candleSlot}`)) continue;
        const score = c.score + su.boost;
        if (!best || score > best.score) best = { ...su, st: c.st, score };
      }
      if (!best) continue;
      if (armed) { if (best.st === armed.st || best.score <= 2300) continue; armed = null; }
      armed = { st: best.st, trend: best.trend, trigger: best.trigger, inv: best.sl, slot: s, candleSlot: best.candleSlot, type: best.type, atr: best.atr, maxWait: best.type === 'OPEN_DRIVE' || best.type === 'ORB_EARLY' ? 4 : 2 };
      // instant trigger: LTP (= close) already through the trigger
      const ltp = f.c[K(best.st, d, s)];
      if (armed.trend === 'LONG' ? ltp >= armed.trigger : ltp <= armed.trigger) {
        const a = armed; armed = null;
        if (cfg.pbEntry && pbWanted(a, s + 1, ltp)) { startWatch(a, s, ltp); continue; }
        if (cfg.entryRetracePct) { pending = { ...a, limit: roundTick(a.trend === 'LONG' ? ltp * (1 - cfg.entryRetracePct / 100) : ltp * (1 + cfg.entryRetracePct / 100), tickOf(ltp)), until: s + cfg.retraceWaitBars }; continue; }
        openTrade(a.st, a.trend, ltp, s + 1, a.type, a.trend === 'LONG' ? a.inv : a.trigger, a.trend === 'LONG' ? a.trigger : a.inv, a.atr);
      }
    }
    if (pos) { const k = K(pos.st, d, SLOTS - 1); closeTrade(f.c[k] || pos.entry, SLOTS - 1, 'EOD'); }
  }

  return { run, cfg };
}

function summarize(trades, label = '') {
  const n = trades.length;
  if (!n) return { label, n: 0 };
  const sum = (a, g) => a.reduce((x, t) => x + g(t), 0);
  const netR = trades.map((t) => t.netR);
  const mean = netR.reduce((a, b) => a + b, 0) / n;
  const sd = Math.sqrt(netR.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, n - 1));
  const net = sum(trades, (t) => t.net);
  const grossWin = sum(trades.filter((t) => t.net > 0), (t) => t.net), grossLoss = -sum(trades.filter((t) => t.net <= 0), (t) => t.net);
  let eq = 0, peak = 0, dd = 0;
  for (const t of trades) { eq += t.net; peak = Math.max(peak, eq); dd = Math.max(dd, peak - eq); }
  return {
    label, n, win: +(100 * trades.filter((t) => t.net > 0).length / n).toFixed(1),
    grossR: +(sum(trades, (t) => t.R) / n).toFixed(3), netR: +mean.toFixed(3), ci: +(1.96 * sd / Math.sqrt(n)).toFixed(3),
    costR: +(sum(trades, (t) => t.cost / t.riskRs) / n).toFixed(3),
    netRs: Math.round(net), pf: +(grossWin / Math.max(1, grossLoss)).toFixed(2), maxDD: Math.round(dd),
  };
}

function breakdown(trades, keyFn) {
  const g = new Map();
  for (const t of trades) { const k = keyFn(t); if (!g.has(k)) g.set(k, []); g.get(k).push(t); }
  return Array.from(g.entries()).sort((a, b) => (a[0] > b[0] ? 1 : -1)).map(([k, v]) => summarize(v, k));
}

module.exports = { loadData, makeSim, summarize, breakdown, DEFAULTS, zerodhaCosts };
