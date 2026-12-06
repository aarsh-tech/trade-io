// NR7 / Inside-Day compression breakout simulator on the aligned 2-year 5m cache (backtest/sim/cache).
// Zero lookahead: compression (NR7 / ID), 14-day ATR, 20-DMA, and 10-day volume pace use days < d only.
// Live entry triggers strictly when an intraday 5m bar trades through yesterday's high (LONG) or low (SHORT)
// after opening inside [PDL, PDH], sized to riskRs & capital * leverage with Zerodha intraday costs + slippage.
const { zerodhaCosts } = require('./engine-sim');

const SLOTS = 75;
const tickOf = (p) => (p >= 10000 ? 1 : p >= 5000 ? 0.5 : p >= 2000 ? 0.1 : 0.05);

const NR7_DEFAULTS = {
  pattern: 'NR7',            // 'NR7' | 'ID' | 'NR7_ID'
  directions: ['LONG', 'SHORT'],
  minPrice: 50,
  minAvgValueCr: 25,
  firstSlot: 1,              // 1 = 09:20 bar onwards (after opening 5m noise)
  entryDeadlineSlot: 57,     // 57 = 14:00 IST
  exitSlot: 70,              // 70 = 15:05 IST square-off
  requireInsideOpen: true,   // today's open must sit inside [PDL, PDH]
  trendFilter: false,        // LONG only if PDH > SMA20, SHORT only if PDL < SMA20
  niftyFilter: false,        // LONG only if NIFTY bar close >= NIFTY open, SHORT <= open
  minVolPace: 0,             // min cumulative volume pace vs 10-day average at entry slot (0 = off)
  closeConfirm: false,       // require 5m bar CLOSE beyond PDH/PDL instead of intra-bar touch
  stopMode: 'ATR',           // 'ATR' | 'RANGE'
  stopAtr: 0.35,             // stop distance = stopAtr * 14d ATR (or opposite side if RANGE)
  maxStopPct: 2.2,           // cap stop distance as % of entry (skip if wider and skipWideStops)
  skipWideStops: true,
  targetR: 2,                // null = hold until SL or 15:05
  beAtR: 1,                  // move stop to entry (+2 ticks) once +beAtR reached (null = off)
  maxTradesPerDay: 2,        // portfolio cap across universe, clock-ordered (ties by tightest range/ATR)
  riskRs: 500,
  capital: 15000,
  leverage: 5,
  slipTicks: 1,
  slipPct: 0.01,
  costs: true,
};

function runNr7(data, userCfg = {}) {
  const cfg = { ...NR7_DEFAULTS, ...userCfg };
  const { S, D, N, f, niftyC, niftyO, dOpen, dHigh, dLow, dClose, dVal } = data;
  const K = (st, d, s) => st * N + d * SLOTS + s;
  const dirs = new Set(cfg.directions);
  const trades = [];
  const slip = (px, tick, adv) => px + adv * (cfg.slipTicks * tick + (px * cfg.slipPct) / 100);

  for (let d = 22; d < D; d++) {
    // 1. Pre-market candidates from days <= d - 1
    const cands = [];
    for (let st = 0; st < S; st++) {
      const yIdx = st * D + (d - 1);
      const y2Idx = st * D + (d - 2);
      const yH = dHigh[yIdx], yL = dLow[yIdx], yC = dClose[yIdx];
      if (!(yH > 0 && yL > 0 && yC >= cfg.minPrice)) continue;
      const yRange = yH - yL;
      if (!(yRange > 0)) continue;

      // NR7 check: yesterday's H-L range strictly narrowest of last 7 valid sessions
      let isNr7 = true;
      for (let b = 2; b <= 7; b++) {
        const j = st * D + (d - b);
        if (!(dHigh[j] > 0 && dLow[j] > 0)) { isNr7 = false; break; }
        if (yRange >= (dHigh[j] - dLow[j])) { isNr7 = false; break; }
      }
      const isId = dHigh[y2Idx] > 0 && dLow[y2Idx] > 0 && yH < dHigh[y2Idx] && yL > dLow[y2Idx];
      if (cfg.pattern === 'NR7' && !isNr7) continue;
      if (cfg.pattern === 'ID' && !isId) continue;
      if (cfg.pattern === 'NR7_ID' && !(isNr7 && isId)) continue;

      // 14d ATR & Avg Daily Value & 20d SMA
      let tr = 0, tn = 0, val = 0, smaSum = 0, smaN = 0;
      for (let b = 1; b <= 20; b++) {
        const j = st * D + (d - b);
        if (!(dClose[j] > 0)) continue;
        smaSum += dClose[j]; smaN++;
        if (b <= 14) {
          const pc = dClose[j - 1] > 0 ? dClose[j - 1] : dOpen[j];
          tr += Math.max(dHigh[j], pc) - Math.min(dLow[j], pc);
          val += dVal[j];
          tn++;
        }
      }
      if (tn < 10 || smaN < 15) continue;
      const atr = tr / tn;
      const avgValCr = val / tn / 1e7;
      if (avgValCr < cfg.minAvgValueCr || !(atr > 0)) continue;
      const sma20 = smaSum / smaN;

      // Today's open must be valid and inside [PDL, PDH] if required
      const tOpen = dOpen[st * D + d];
      if (!(tOpen > 0)) continue;
      if (cfg.requireInsideOpen && (tOpen >= yH || tOpen <= yL)) continue;

      // Build 10-day cumulative volume baseline per slot if volume filter enabled
      let cumVolAvg = null;
      if (cfg.minVolPace > 0) {
        cumVolAvg = new Float64Array(SLOTS);
        let vDays = 0;
        for (let b = 1; b <= 10; b++) {
          const dd = d - b;
          let run = 0, hasBar = false;
          for (let s = 0; s < SLOTS; s++) {
            const v = f.v[K(st, dd, s)];
            if (v >= 0) { run += v; hasBar = true; }
            cumVolAvg[s] += run;
          }
          if (hasBar) vDays++;
        }
        if (vDays < 5) continue;
        for (let s = 0; s < SLOTS; s++) cumVolAvg[s] /= vDays;
      }

      cands.push({
        st, yH, yL, yRange, atr, sma20, avgValCr, cumVolAvg,
        compression: yRange / atr,
      });
    }

    if (cands.length === 0) continue;

    // 2. Scan clock-ordered triggers across all candidates on day d
    const rawTriggers = [];
    for (const c of cands) {
      let cumVol = 0;
      for (let s = 0; s < cfg.entryDeadlineSlot; s++) {
        const k = K(c.st, d, s);
        const o = f.o[k], h = f.h[k], l = f.l[k], cl = f.c[k], v = f.v[k];
        if (!(cl > 0)) continue;
        if (v > 0) cumVol += v;
        if (s < cfg.firstSlot) continue;

        const longHit = dirs.has('LONG') && (cfg.closeConfirm ? cl > c.yH : h >= c.yH) && (!cfg.trendFilter || c.yH > c.sma20);
        const shortHit = dirs.has('SHORT') && (cfg.closeConfirm ? cl < c.yL : l <= c.yL) && (!cfg.trendFilter || c.yL < c.sma20);
        if (!longHit && !shortHit) continue;
        // Skip ambiguous single bar hitting both PDH & PDL
        if (longHit && shortHit) continue;

        const side = longHit ? 'LONG' : 'SHORT';
        if (cfg.niftyFilter) {
          const nk = d * SLOTS + s;
          const nc = niftyC[nk], no = niftyO[d * SLOTS];
          if (nc > 0 && no > 0) {
            if (side === 'LONG' && nc < no) continue;
            if (side === 'SHORT' && nc > no) continue;
          }
        }
        if (cfg.minVolPace > 0 && c.cumVolAvg) {
          const baseV = c.cumVolAvg[s];
          if (!(baseV > 0) || cumVol / baseV < cfg.minVolPace) continue;
        }

        const trig = side === 'LONG' ? c.yH : c.yL;
        const rawPx = cfg.closeConfirm ? cl : (side === 'LONG' ? Math.max(o, trig) : Math.min(o, trig));
        const tick = tickOf(rawPx);
        const entry = slip(rawPx, tick, side === 'LONG' ? 1 : -1);
        const stopDist = cfg.stopMode === 'RANGE'
          ? Math.max(tick * 4, c.yRange)
          : Math.max(tick * 4, cfg.stopAtr * c.atr);
        if (cfg.skipWideStops && (stopDist / entry) * 100 > cfg.maxStopPct) continue;

        rawTriggers.push({ c, side, s, entry, tick, stopDist });
        break; // at most one trigger per stock per day
      }
    }

    // Sort by trigger time (earliest slot first), tie-break by tightest compression (range/ATR)
    rawTriggers.sort((a, b) => a.s - b.s || a.c.compression - b.c.compression);

    let taken = 0;
    for (const tr of rawTriggers) {
      if (taken >= cfg.maxTradesPerDay) break;
      const { c, side, s: es, entry, tick, stopDist } = tr;
      const long = side === 'LONG';
      const maxCapQty = Math.floor((cfg.capital * cfg.leverage) / entry);
      const riskQty = Math.floor(cfg.riskRs / stopDist);
      const qty = Math.min(riskQty, maxCapQty);
      if (qty < 1) continue;

      let sl = long ? entry - stopDist : entry + stopDist;
      const tgt = cfg.targetR ? (long ? entry + cfg.targetR * stopDist : entry - cfg.targetR * stopDist) : null;
      const beLevel = cfg.beAtR ? (long ? entry + cfg.beAtR * stopDist : entry - cfg.beAtR * stopDist) : null;
      const beStop = long ? entry + 2 * tick : entry - 2 * tick;

      let exitPx = null, reason = null, xs = -1, beMoved = false;
      // Conservative intrabar resolution on bars after entry (plus entry bar adverse check)
      for (let s = es; s < SLOTS; s++) {
        const k = K(c.st, d, s);
        const o = f.o[k], h = f.h[k], l = f.l[k], cl = f.c[k];
        if (!(cl > 0)) continue;
        if (s >= cfg.exitSlot) {
          exitPx = slip(o, tick, long ? -1 : 1);
          reason = 'EOD';
          xs = s;
          break;
        }
        if (s === es) {
          // On the entry bar, assume conservative SL check against bar extreme after entry
          if (long ? l <= sl : h >= sl) {
            // Only stop out on entry bar if candle actually went adverse after trigger (conservative: assume worst)
            exitPx = slip(sl, tick, long ? -1 : 1);
            reason = 'SL';
            xs = s;
            break;
          }
          if (beLevel !== null && !beMoved && (long ? h >= beLevel : l <= beLevel)) {
            sl = beStop;
            beMoved = true;
          }
          if (tgt !== null && (long ? h >= tgt : l <= tgt)) {
            exitPx = tgt;
            reason = 'TARGET';
            xs = s;
            break;
          }
          continue;
        }
        // Gap past SL or Target at bar open
        if (long ? o <= sl : o >= sl) { exitPx = slip(o, tick, long ? -1 : 1); reason = beMoved ? 'BE' : 'SL'; xs = s; break; }
        if (tgt !== null && (long ? o >= tgt : o <= tgt)) { exitPx = o; reason = 'TARGET'; xs = s; break; }

        // Conservative stop-first inside bar if both SL and Target could hit
        if (long ? l <= sl : h >= sl) {
          exitPx = slip(sl, tick, long ? -1 : 1);
          reason = beMoved ? 'BE' : 'SL';
          xs = s;
          break;
        }
        if (beLevel !== null && !beMoved && (long ? h >= beLevel : l <= beLevel)) {
          sl = beStop;
          beMoved = true;
        }
        if (tgt !== null && (long ? h >= tgt : l <= tgt)) {
          exitPx = tgt;
          reason = 'TARGET';
          xs = s;
          break;
        }
      }

      if (exitPx === null) {
        for (let s = SLOTS - 1; s >= 0; s--) {
          const cl = f.c[K(c.st, d, s)];
          if (cl > 0) { exitPx = slip(cl, tick, long ? -1 : 1); reason = 'EOD'; xs = s; break; }
        }
      }
      if (exitPx === null) continue;

      const gross = (long ? exitPx - entry : entry - exitPx) * qty;
      const cost = cfg.costs ? zerodhaCosts((long ? entry : exitPx) * qty, (long ? exitPx : entry) * qty) : 0;
      const riskRs = stopDist * qty;
      const net = gross - cost;
      trades.push({
        day: data.meta.days[d],
        month: data.meta.days[d].slice(0, 7),
        sym: data.meta.stocks[c.st],
        side,
        entrySlot: es,
        exitSlot: xs,
        entry,
        exit: exitPx,
        qty,
        riskRs,
        gross,
        cost,
        net,
        R: gross / riskRs,
        netR: net / riskRs,
        reason,
      });
      taken++;
    }
  }

  return trades;
}

module.exports = { runNr7, NR7_DEFAULTS };
