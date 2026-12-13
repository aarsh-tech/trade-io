/**
 * Stock Option Selling Backtest Simulator (₹1,00,000 Capital Constraint, Always Hedged)
 *
 * Uses:
 *  - 2-year aligned 5m + daily cache (`backtest/sim/cache`, 2024-09-17 .. 2026-09-25)
 *  - Real NFO stock lot sizes & strike steps (`backtest/data/instruments-NFO.csv`)
 *  - Real NSE corporate events & ex-dates (`backtest/data/nse-events-2024-2026.json`)
 *  - Empirically calibrated Black-76 pricing (IV = 1.136 * HV20, calibrated to 6,619 real 26SEP stock option bars)
 *  - Full Zerodha charges + configurable bid-ask slippage on every leg
 *  - Strict NSE rules: monthly expiry only, T-5 physical-settlement cutoff, always-hedged (no naked sells)
 *
 * Run: node backtest/sim/stock-opt-sell.js
 */

const fs = require('fs');
const path = require('path');
const { loadData } = require('./engine-sim');

const CAPITAL = 100_000;
const IV_VRP = 1.136; // Median IV / HV20 calibrated from 6,619 real 26SEP stock option observations
const CARRY = 0.065;

const MON = { Jan: '01', Feb: '02', Mar: '03', Apr: '04', May: '05', Jun: '06', Jul: '07', Aug: '08', Sep: '09', Oct: '10', Nov: '11', Dec: '12' };

function ncdf(x) {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989423 * Math.exp((-x * x) / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return x > 0 ? 1 - p : p;
}

function black76(F, K, T, sigma, call) {
  if (T <= 0) return Math.max(0, call ? F - K : K - F);
  const v = sigma * Math.sqrt(T);
  const d1 = (Math.log(F / K) + (v * v) / 2) / v;
  const d2 = d1 - v;
  return call ? F * ncdf(d1) - K * ncdf(d2) : K * ncdf(-d2) - F * ncdf(-d1);
}

function roundToStep(px, step, dir = 0) {
  if (dir > 0) return Math.ceil(px / step) * step;
  if (dir < 0) return Math.floor(px / step) * step;
  return Math.round(px / step) * step;
}

// Monthly expiry: last Thursday before Sep 2025, last Tuesday from Sep 2025 onward
function monthlyExpiryStr(dStr) {
  const wd = dStr >= '2025-09-01' ? 2 : 4;
  let y = +dStr.slice(0, 4), m = +dStr.slice(5, 7);
  const lastDay = (yr, mo) => {
    const x = new Date(Date.UTC(yr, mo, 0));
    while (x.getUTCDay() !== wd) x.setUTCDate(x.getUTCDate() - 1);
    return x.toISOString().slice(0, 10);
  };
  let exp = lastDay(y, m);
  if (exp < dStr) {
    m += 1;
    if (m > 12) { m = 1; y += 1; }
    exp = lastDay(y, m);
  }
  return exp;
}

const dteDays = (dStr, expStr) => (Date.parse(`${expStr}T15:30:00+05:30`) - Date.parse(`${dStr}T15:30:00+05:30`)) / 86400000;

function legCharges(buyVal, sellVal, orders) {
  const brk = 20 * orders;
  const stt = 0.001 * sellVal;
  const exch = 0.0003503 * (buyVal + sellVal);
  const sebi = 1e-6 * (buyVal + sellVal);
  const stamp = 0.00003 * buyVal;
  return brk + stt + exch + sebi + stamp + 0.18 * (brk + exch + sebi);
}

function applySlip(px, slipPct, tick, isBuy) {
  if (slipPct <= 0) return px;
  const s = Math.max(tick * 2, px * (slipPct / 100));
  return isBuy ? px + s : Math.max(tick, px - s);
}

function priceSpread(spot, ks, kb, T, sigma, call) {
  const F = spot * Math.exp(CARRY * T);
  const pShort = black76(F, ks, T, sigma, call);
  const pBuy = black76(F, kb, T, sigma, call);
  return { pShort, pBuy, credit: pShort - pBuy };
}

function loadNseEvents() {
  const file = path.join(__dirname, '..', 'data', 'nse-events-2024-2026.json');
  const symEvents = new Map();
  if (!fs.existsSync(file)) return symEvents;
  const rawNse = JSON.parse(fs.readFileSync(file, 'utf8'));
  const parseNseDate = (s) => {
    const m = String(s || '').match(/^(\d{2})-([A-Za-z]{3})-(\d{4})$/);
    return m ? `${m[3]}-${MON[m[2]]}-${m[1]}` : null;
  };
  const addEv = (sym, dStr) => {
    if (!sym || !dStr) return;
    const ms = Date.parse(`${dStr}T12:00:00+05:30`);
    if (!Number.isFinite(ms)) return;
    if (!symEvents.has(sym)) symEvents.set(sym, []);
    symEvents.get(sym).push(ms);
  };
  for (const e of rawNse.events || []) {
    if (/Financial Results|Buyback|Bonus|Split|Merger|Demerger|Fund Raising|Dividend/i.test(String(e.purpose || ''))) {
      addEv(e.symbol, parseNseDate(e.date));
    }
  }
  for (const a of rawNse.actions || []) addEv(a.symbol, parseNseDate(a.exDate));
  for (const [k, arr] of symEvents) symEvents.set(k, [...new Set(arr)].sort((a, b) => a - b));
  return symEvents;
}

function daysToNextEvent(symEvents, sym, dStr) {
  const arr = symEvents.get(sym);
  if (!arr || !arr.length) return 999;
  const cur = Date.parse(`${dStr}T12:00:00+05:30`);
  for (const ms of arr) {
    const diff = (ms - cur) / 86400000;
    if (diff >= -1) return diff;
  }
  return 999;
}

function loadNfoMeta(stocksList) {
  const csvPath = path.join(__dirname, '..', 'data', 'instruments-NFO.csv');
  const lines = fs.readFileSync(csvPath, 'utf8').trim().split(/\r?\n/).slice(1);
  const idxNames = new Set(['NIFTY', 'BANKNIFTY', 'FINNIFTY', 'MIDCPNIFTY', 'NIFTYNXT50']);
  const tmp = new Map();
  for (const l of lines) {
    const p = l.split(',');
    const name = (p[3] || '').replace(/"/g, '');
    const strike = Number(p[6]), lot = Number(p[8]), type = p[9], tick = Number(p[7]) || 0.05;
    if (type !== 'CE' || idxNames.has(name) || !(strike > 0) || !(lot > 0)) continue;
    if (!tmp.has(name)) tmp.set(name, { lot, tick, strikes: new Set() });
    tmp.get(name).strikes.add(strike);
  }
  const stockIdx = new Map(stocksList.map((s, i) => [s, i]));
  const out = new Map();
  for (const [name, info] of tmp) {
    const st = stockIdx.get(name);
    if (st === undefined) continue;
    const s = [...info.strikes].sort((a, b) => a - b);
    const diffs = [];
    for (let i = 1; i < s.length; i++) diffs.push(Number((s[i] - s[i - 1]).toFixed(2)));
    const step = Math.min(...diffs.filter((x) => x > 0));
    if (step > 0 && Number.isFinite(step)) out.set(st, { sym: name, lot: info.lot, tick: info.tick, step });
  }
  return out;
}

function computeFeatures(data, nfoMap) {
  const { S, D, dHigh, dLow, dClose, dVal } = data;
  const fnoIds = [...nfoMap.keys()];
  const hv20 = new Float32Array(S * D).fill(NaN);
  const rsi14 = new Float32Array(S * D).fill(NaN);
  const atr14 = new Float32Array(S * D).fill(NaN);
  const avgVal20Cr = new Float32Array(S * D).fill(0);

  for (const st of fnoIds) {
    let g14 = 0, l14 = 0;
    for (let d = 0; d < D; d++) {
      const j = st * D + d, c = dClose[j];
      if (!(c > 0)) continue;
      if (d >= 1 && dClose[j - 1] > 0) {
        const ch = c - dClose[j - 1], g = ch > 0 ? ch : 0, l = ch < 0 ? -ch : 0;
        if (d <= 14) {
          g14 += g / 14; l14 += l / 14;
          if (d === 14) rsi14[j] = l14 === 0 ? 100 : 100 - 100 / (1 + g14 / l14);
        } else {
          g14 = (g14 * 13 + g) / 14; l14 = (l14 * 13 + l) / 14;
          rsi14[j] = l14 === 0 ? 100 : 100 - 100 / (1 + g14 / l14);
        }
      }
      if (d >= 20) {
        let sv = 0, tr = 0, tn = 0;
        const rets = [];
        for (let k = d - 19; k <= d; k++) {
          const jk = st * D + k;
          sv += dVal[jk];
          const c1 = dClose[jk], c0 = dClose[jk - 1];
          if (c1 > 0 && c0 > 0) rets.push(Math.log(c1 / c0));
          if (k > d - 14 && c0 > 0) { tr += Math.max(dHigh[jk], c0) - Math.min(dLow[jk], c0); tn++; }
        }
        avgVal20Cr[j] = sv / 20 / 1e7;
        if (tn >= 10) atr14[j] = tr / tn;
        if (rets.length >= 15) {
          const m = rets.reduce((a, b) => a + b, 0) / rets.length;
          hv20[j] = Math.sqrt((rets.reduce((a, b) => a + (b - m) ** 2, 0) / (rets.length - 1)) * 252);
        }
      }
    }
  }
  return { fnoIds, hv20, rsi14, atr14, avgVal20Cr };
}

function runSafeIronCondor(data, nfoMap, feat, symEvents, cfg) {
  const { D, dOpen, dHigh, dLow, dClose } = data;
  const { fnoIds, hv20, rsi14, atr14, avgVal20Cr } = feat;
  const open = [];
  const trades = [];
  const cooldown = new Map();
  let curMonth = '', monthPnl = 0, peakMargin = 0;

  for (let d = 25; d < D; d++) {
    const dStr = data.meta.days[d];
    const ym = dStr.slice(0, 7);
    if (ym !== curMonth) { curMonth = ym; monthPnl = 0; }

    for (let pi = open.length - 1; pi >= 0; pi--) {
      const p = open[pi], j = p.st * D + d;
      const o = dOpen[j], h = dHigh[j], l = dLow[j], c = dClose[j];
      if (!(c > 0)) continue;
      const dte = dteDays(dStr, p.expStr), hold = d - p.entryD, T = Math.max(0.25, dte) / 365;
      let ex = null, reason = null;
      if (o >= p.cS || o <= p.pS) { ex = o; reason = 'GAP'; }
      else if (h >= p.cS) { ex = p.cS; reason = 'CALL_SL'; }
      else if (l <= p.pS) { ex = p.pS; reason = 'PUT_SL'; }

      if (ex === null) {
        const prC = priceSpread(c, p.cS, p.cB, T, p.sigma, true);
        const prP = priceSpread(c, p.pS, p.pB, T, p.sigma, false);
        const cs = applySlip(prC.pShort, cfg.slipPct, p.meta.tick, true);
        const cb = applySlip(prC.pBuy, cfg.slipPct, p.meta.tick, false);
        const ps = applySlip(prP.pShort, cfg.slipPct, p.meta.tick, true);
        const pb = applySlip(prP.pBuy, cfg.slipPct, p.meta.tick, false);
        const deb = (cs - cb) + (ps - pb);
        const estNet = (p.netCr - deb) * p.meta.lot - legCharges(p.buyVal + (cs + ps) * p.meta.lot, p.sellVal + (cb + pb) * p.meta.lot, 8);
        const pctCap = (p.rawCr - (prC.credit + prP.credit)) / p.rawCr;

        if (cfg.bookRs > 0 && estNet >= cfg.bookRs) { ex = c; reason = 'BOOK_RS'; }
        else if (cfg.tp > 0 && pctCap >= cfg.tp) { ex = c; reason = 'TP'; }
        else if (cfg.preEvExitDays >= 0 && daysToNextEvent(symEvents, p.meta.sym, dStr) <= cfg.preEvExitDays) { ex = c; reason = 'PRE_EV'; }
        else if (dte <= cfg.exitDte) { ex = c; reason = 'EXP'; }
        else if (hold >= cfg.maxHold) { ex = c; reason = 'TIME'; }
      }
      if (ex !== null) {
        const prC = priceSpread(ex, p.cS, p.cB, T, p.sigma, true);
        const prP = priceSpread(ex, p.pS, p.pB, T, p.sigma, false);
        const cs = applySlip(prC.pShort, cfg.slipPct, p.meta.tick, true);
        const cb = applySlip(prC.pBuy, cfg.slipPct, p.meta.tick, false);
        const ps = applySlip(prP.pShort, cfg.slipPct, p.meta.tick, true);
        const pb = applySlip(prP.pBuy, cfg.slipPct, p.meta.tick, false);
        const deb = (cs - cb) + (ps - pb);
        const qty = p.meta.lot;
        const gross = (p.netCr - deb) * qty;
        const chg = legCharges(p.buyVal + (cs + ps) * qty, p.sellVal + (cb + pb) * qty, 8);
        const net = gross - chg;
        if (dStr.slice(0, 7) === curMonth) monthPnl += net;
        trades.push({ entryD: data.meta.days[p.entryD], exitD: dStr, sym: p.meta.sym, net, gross, chg, reason });
        if (cfg.coolDays > 0) cooldown.set(p.st, d + cfg.coolDays);
        open.splice(pi, 1);
      }
    }

    const expStr = monthlyExpiryStr(dStr), dte = dteDays(dStr, expStr);
    if (dte < cfg.minDte || dte > cfg.maxDte || open.length >= cfg.maxConc) continue;
    if (cfg.monthStop && monthPnl <= cfg.monthStop) continue;

    let used = open.reduce((a, x) => a + x.margin, 0);
    const sigs = [];
    for (const st of fnoIds) {
      if (open.some((x) => x.st === st)) continue;
      if ((cooldown.get(st) || 0) > d) continue;
      const j = st * D + d, meta = nfoMap.get(st);
      if (avgVal20Cr[j] < cfg.minValCr) continue;
      if (cfg.preEvBlockDays > 0) {
        const dtEv = daysToNextEvent(symEvents, meta.sym, dStr);
        if (dtEv >= -1 && dtEv <= cfg.preEvBlockDays) continue;
      }
      const c = dClose[j], hv = hv20[j], r14 = rsi14[j], atr = atr14[j];
      if (!(c > 0) || !(hv > 0) || !(atr > 0) || Number.isNaN(r14)) continue;
      if ((atr / c) * 100 > cfg.maxAtrPct || r14 < cfg.rsiLo || r14 > cfg.rsiHi) continue;
      if (cfg.maxHv && hv > cfg.maxHv) continue;
      sigs.push({ st, meta, val: avgVal20Cr[j], c, hv });
    }

    sigs.sort((a, b) => b.val - a.val);
    for (const s of sigs) {
      if (open.length >= cfg.maxConc) break;
      const sigma = Math.min(0.75, Math.max(0.14, s.hv * IV_VRP)), T = dte / 365, qty = s.meta.lot;
      const cS = roundToStep(s.c * (1 + cfg.otmPct / 100), s.meta.step, 1);
      const cB = roundToStep(cS * (1 + cfg.wingPct / 100), s.meta.step, 1);
      const pS = roundToStep(s.c * (1 - cfg.otmPct / 100), s.meta.step, -1);
      const pB = roundToStep(pS * (1 - cfg.wingPct / 100), s.meta.step, -1);
      if (pB <= 0 || cB <= cS || pB >= pS) continue;

      const prC = priceSpread(s.c, cS, cB, T, sigma, true);
      const prP = priceSpread(s.c, pS, pB, T, sigma, false);
      if (prC.pBuy < cfg.minWingRs || prP.pBuy < cfg.minWingRs) continue;

      const cs = applySlip(prC.pShort, cfg.slipPct, s.meta.tick, false);
      const cb = applySlip(prC.pBuy, cfg.slipPct, s.meta.tick, true);
      const ps = applySlip(prP.pShort, cfg.slipPct, s.meta.tick, false);
      const pb = applySlip(prP.pBuy, cfg.slipPct, s.meta.tick, true);
      const netCr = (cs - cb) + (ps - pb);
      if (netCr * qty < cfg.minCreditRs) continue;

      const margin = (Math.max(cB - cS, pS - pB) - netCr) * qty * 1.25;
      if (used + margin > CAPITAL * 0.92 || margin > cfg.maxMarginTrade) continue;

      open.push({
        st: s.st, meta: s.meta, expStr, entryD: d, cS, cB, pS, pB, sigma,
        rawCr: prC.credit + prP.credit, netCr, margin,
        buyVal: (cb + pb) * qty, sellVal: (cs + ps) * qty,
      });
      used += margin;
      if (used > peakMargin) peakMargin = used;
    }
  }
  return { trades, peakMargin };
}

function summarize(label, res, fadeMonthly) {
  const { trades, peakMargin } = res;
  let eq = 0, pk = 0, dd = 0, w = 0, sw = 0, sl = 0, worstT = 0, y1 = 0, y2 = 0;
  const ym = new Map();
  for (const t of trades) {
    eq += t.net;
    if (eq > pk) pk = eq;
    dd = Math.max(dd, pk - eq);
    if (t.net > 0) { w++; sw += t.net; } else sl += t.net;
    if (t.net < worstT) worstT = t.net;
    if (t.exitD < '2025-10-01') y1 += t.net; else y2 += t.net;
    const m = t.exitD.slice(0, 7);
    ym.set(m, (ym.get(m) || 0) + t.net);
  }
  const mVals = [...ym.values()], pm = mVals.filter((x) => x > 0).length, worstM = mVals.length ? Math.min(...mVals) : 0;
  console.log(`\n=== ${label} ===`);
  console.log({
    trades: trades.length,
    winRatePct: +((100 * w) / (trades.length || 1)).toFixed(1),
    netRs: Math.round(eq),
    y1Rs: Math.round(y1),
    y2Rs: Math.round(y2),
    profitFactor: +(sw / Math.abs(sl || 1)).toFixed(2),
    maxDdRs: Math.round(dd),
    worstTradeRs: Math.round(worstT),
    worstMonthRs: Math.round(worstM),
    peakMarginRs: Math.round(peakMargin),
    greenMonths: `${pm}/${ym.size}`,
  });

  if (fadeMonthly) {
    let g1 = 0, g2 = 0, n1 = 0, n2 = 0, w1 = Infinity, w2 = Infinity, tot = 0;
    for (const [m, icNet] of [...ym.entries()].sort()) {
      const f = fadeMonthly[m]?.net || 0;
      tot++;
      const c1 = icNet + f, c2 = icNet + f * 2;
      if (c1 > 0) g1++; if (c2 > 0) g2++;
      n1 += c1; n2 += c2;
      if (c1 < w1) w1 = c1; if (c2 < w2) w2 = c2;
    }
    console.log(`  + Fade(1x Rs500 risk): green=${g1}/${tot}, net=₹${Math.round(n1)}, worstMonth=₹${Math.round(w1)}`);
    console.log(`  + Fade(2x Rs1000 risk): green=${g2}/${tot}, net=₹${Math.round(n2)}, worstMonth=₹${Math.round(w2)}`);
  }
}

const data = loadData();
const nfoMap = loadNfoMeta(data.meta.stocks);
const feat = computeFeatures(data, nfoMap);
const symEvents = loadNseEvents();

let fadeMonthly = null;
try {
  const fadeJson = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'research', 'monthly-consistency-2026-11-15', 'results.json'), 'utf8'));
  fadeMonthly = fadeJson.results[0].policies.baseline.monthly;
} catch { /* optional */ }

console.log(`Loaded ${data.meta.days.length} days, ${nfoMap.size} F&O stocks, ${symEvents.size} NSE event symbols.`);

for (const slipPct of [0.5, 1.0]) {
  console.log(`\n################ SLIPPAGE = ${slipPct}% PER LEG (8 orders/IC) ################`);
  summarize(
    'Quick Book & Rotate (1L, Book Rs 2,500, 4%+5% + NSE Ev)',
    runSafeIronCondor(data, nfoMap, feat, symEvents, {
      minValCr: 250, maxAtrPct: 2.4, rsiLo: 40, rsiHi: 60, maxHv: 0,
      otmPct: 4, wingPct: 5, minWingRs: 1.5, minCreditRs: 1500,
      minDte: 8, maxDte: 32, exitDte: 5, maxHold: 10, bookRs: 2500, tp: 0,
      maxConc: 2, maxMarginTrade: 65_000, preEvBlockDays: 10, preEvExitDays: 1,
      coolDays: 2, monthStop: 0, slipPct,
    }),
    fadeMonthly,
  );

  summarize(
    'Quick Book & Rotate (1L, Book Rs 3,000, 4%+5% + NSE Ev)',
    runSafeIronCondor(data, nfoMap, feat, symEvents, {
      minValCr: 250, maxAtrPct: 2.4, rsiLo: 40, rsiHi: 60, maxHv: 0,
      otmPct: 4, wingPct: 5, minWingRs: 1.5, minCreditRs: 1500,
      minDte: 8, maxDte: 32, exitDte: 5, maxHold: 10, bookRs: 3000, tp: 0,
      maxConc: 2, maxMarginTrade: 65_000, preEvBlockDays: 10, preEvExitDays: 1,
      coolDays: 2, monthStop: 0, slipPct,
    }),
    fadeMonthly,
  );

  summarize(
    'Safe Stock Iron Condor (4%+5% + NSE Ev + HV<=30% + mStop -5k)',
    runSafeIronCondor(data, nfoMap, feat, symEvents, {
      minValCr: 300, maxAtrPct: 2.4, rsiLo: 42, rsiHi: 58, maxHv: 0.30,
      otmPct: 4, wingPct: 5, minWingRs: 1.5, minCreditRs: 1500,
      minDte: 10, maxDte: 30, exitDte: 5, maxHold: 12, tp: 0.60,
      maxConc: 2, maxMarginTrade: 65_000, preEvBlockDays: 12, preEvExitDays: 1,
      monthStop: -5000, slipPct,
    }),
    fadeMonthly,
  );

  summarize(
    'Higher-Freq Stock Iron Condor (3.5%+4% + NSE Ev)',
    runSafeIronCondor(data, nfoMap, feat, symEvents, {
      minValCr: 300, maxAtrPct: 2.4, rsiLo: 42, rsiHi: 58, maxHv: 0,
      otmPct: 3.5, wingPct: 4, minWingRs: 1.5, minCreditRs: 1500,
      minDte: 10, maxDte: 30, exitDte: 5, maxHold: 10, tp: 0.50,
      maxConc: 2, maxMarginTrade: 65_000, preEvBlockDays: 10, preEvExitDays: 1,
      monthStop: 0, slipPct,
    }),
    fadeMonthly,
  );
}
