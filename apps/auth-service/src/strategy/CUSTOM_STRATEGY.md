# Custom Strategy V1

Web builder: `/custom-strategy`; edit with `?edit=<strategy-id>`.
Strategy type: existing `CUSTOM` enum. No database migration is needed.

`custom-strategy.rules.ts` defines and validates the version-1 JSON configuration
and evaluates indicator conditions. `custom-strategy.engine.ts` runs paper
simulations through the existing strategy start/stop/status APIs, scheduler and
kill-switch engine routing. It never submits a broker order. A connected broker
is required for NSE equity instruments, candles and timestamped quotes.

## Semantics

- One timeframe (5 or 15 minutes), one direction, 1–10 explicit NSE equity symbols.
- One ALL/ANY group of 1–10 conditions; every required operand must be available.
- OHLC, volume, EMA, SMA, Wilder RSI, session HLC3 VWAP and volume SMA;
  numeric constants, multipliers, offsets of 0–5 candles, comparisons and crosses.
- Candles are opening timestamps. Only completed, current-session candles are
  evaluated; no historical catch-up on start. EMA uses an SMA seed, RSI uses
  Wilder smoothing, VWAP resets at the IST session boundary.
- One simulated position at a time. Conditions run once per symbol/candle.
- Entries use a quote no older than 60 seconds, never the earlier candle close.
  Stops/targets and daily loss exits are checked on 15-second polls, at the
  available quote, including gaps. These are simulated fills, not executable
  exchange stop orders. No leverage, partial fills or market-impact model.
- Risk-based quantity is capped by configured capital and the user's order limits.
  Daily loss includes estimated fees; the smaller of strategy/account loss limits
  applies. The global kill switch blocks entries and closes paper exposure.
- Paper orders are persisted idempotently. Restart reconstructs exposure and
  daily counts across runs; entry tags preserve exit levels, and recovered exits
  remain attached to the original execution. No automatic historical fill is
  invented if a session close was missed; fresh data is needed to close exposure.
- Stop before editing. Editing/deleting with unresolved paper exposure is refused.
- No live execution, options, nested groups, universe scanner or backtest in V1.

## Checks

From the repository root:

    pnpm --filter @algo-trade/auth-service build
    node --test apps/auth-service/test/custom-strategy.test.cjs
    pnpm --filter web build

The deployment script also runs the custom-strategy regressions before restarting
the backend. Do not enable live execution without extending broker reconciliation,
exchange protection, cross-strategy risk and execution tests.
