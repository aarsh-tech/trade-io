// Runs NR7 / Inside-Day compression breakout variants: Year 1 vs Year 2 out-of-sample on 2y 5m cache.
// Usage: node backtest/sim/nr7-run.js
const { loadData, summarize } = require('./engine-sim');
const { runNr7 } = require('./nr7-sim');

const VARIANTS = {
  nr7_base: { pattern: 'NR7', stopAtr: 0.35, targetR: 2, beAtR: 1, maxTradesPerDay: 2 },
  nr7_hold: { pattern: 'NR7', stopAtr: 0.35, targetR: null, beAtR: 1, maxTradesPerDay: 2 },
  nr7_vol15: { pattern: 'NR7', stopAtr: 0.35, targetR: 2, beAtR: 1, minVolPace: 1.5, maxTradesPerDay: 2 },
  nr7_trend: { pattern: 'NR7', stopAtr: 0.35, targetR: 2, beAtR: 1, trendFilter: true, minVolPace: 1.2, maxTradesPerDay: 2 },
  nr7_short_only: { pattern: 'NR7', directions: ['SHORT'], stopAtr: 0.35, targetR: 2, beAtR: 1, minVolPace: 1.2, maxTradesPerDay: 2 },
  nr7_long_only: { pattern: 'NR7', directions: ['LONG'], stopAtr: 0.35, targetR: 2, beAtR: 1, minVolPace: 1.2, maxTradesPerDay: 2 },
  id_base: { pattern: 'ID', stopAtr: 0.35, targetR: 2, beAtR: 1, minVolPace: 1.5, maxTradesPerDay: 2 },
  nr7_id_combo: { pattern: 'NR7_ID', stopAtr: 0.35, targetR: 2, beAtR: 1, minVolPace: 1.2, maxTradesPerDay: 2 },
  nr7_id_no_be: { pattern: 'NR7_ID', stopAtr: 0.35, targetR: 2, beAtR: null, minVolPace: 1.2, maxTradesPerDay: 2 },
  nr7_id_hold: { pattern: 'NR7_ID', stopAtr: 0.35, targetR: null, beAtR: null, minVolPace: 1.5, maxTradesPerDay: 2 },
  nr7_id_close: { pattern: 'NR7_ID', closeConfirm: true, stopAtr: 0.35, targetR: 2, beAtR: null, minVolPace: 1.5, maxTradesPerDay: 2 },
  nr7_id_vol2: { pattern: 'NR7_ID', stopAtr: 0.35, targetR: 2, beAtR: null, minVolPace: 2.0, maxTradesPerDay: 2 },
  nr7_range_sl: { pattern: 'NR7', stopMode: 'RANGE', targetR: 2, beAtR: 1, minVolPace: 1.5, maxTradesPerDay: 2 },
  nr7_1trade: { pattern: 'NR7', stopAtr: 0.35, targetR: 2.5, beAtR: 1, minVolPace: 1.5, trendFilter: true, maxTradesPerDay: 1 },
};

const data = loadData();
const split = data.meta.days[Math.floor(data.D / 2)];

function greenMonths(trades) {
  const m = new Map();
  for (const t of trades) m.set(t.month, (m.get(t.month) || 0) + t.net);
  const vals = Array.from(m.values());
  return `${vals.filter((v) => v > 0).length}/${vals.length}`;
}

function fmt(s, trades) {
  if (!s.n) return 'n=0';
  return `n=${String(s.n).padStart(4)} win=${String(s.win).padStart(5)}% netR=${s.netR.toFixed(3).padStart(6)} ±${s.ci.toFixed(3)} net=₹${String(s.netRs).padStart(6)} PF=${String(s.pf).padStart(4)} maxDD=₹${s.maxDD} greenMo=${greenMonths(trades)}`;
}

for (const [name, cfg] of Object.entries(VARIANTS)) {
  const trades = runNr7(data, cfg);
  const y1 = trades.filter((t) => t.day < split);
  const y2 = trades.filter((t) => t.day >= split);
  console.log(`\n== ${name} ==`);
  console.log(`  ALL  ${fmt(summarize(trades), trades)}`);
  console.log(`  Y1   ${fmt(summarize(y1), y1)}`);
  console.log(`  Y2   ${fmt(summarize(y2), y2)}`);
}
