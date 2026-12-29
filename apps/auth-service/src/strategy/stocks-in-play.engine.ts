import * as fs from 'fs';
import * as path from 'path';
import { HttpException, Injectable, Logger, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { BrokerClientFactory } from '../brokers/broker-client.factory';
import { OrderParams } from '../brokers/interfaces/broker-client.interface';
import { getSharedInstruments } from '../brokers/instrument-store';
import { emitStrategyUpdate } from '../common/events';
import { sendAlert } from '../common/utils/alert';
import { loadResumableLogs, MAX_ENGINE_LOGS, persistExecutionLogs, pushEngineLog } from '../common/utils/engine-log';
import { NIFTY_500_UNIVERSE } from '../market/market.constants';
import { TickerService } from '../market/ticker.service';
import { OrderGateway } from '../order-gateway/order-gateway.service';
import { buildOrderTag } from '../order-gateway/order-rules';
import { PrismaService } from '../prisma/prisma.service';
import { getCompletedBrokerExitDetails, getLiveBrokerPosition, isSafeToExit, normalizeSymbol } from './broker-position-guard';
import { StocksInPlayConfig } from './dto/strategy.dto';
import { getIstDateStr, getIstHhmm } from './emavwap-signals';
import { EmaVwapCrossoverEngine } from './emavwap.engine';
import { FADE_MIN_HISTORY, FadeCandle, fadeLongTrigger, fadeReadings, fadeShortTrigger, FadeTrigger, toCompletedCandles } from './inplay-fade-signals';
import { buildSrZones, describeZonesAhead, prevDayHighLow, zonesAhead } from './inplay-sr-zones';
import { crossedBack, crossSide, TREND_SLOW, trendReadings, vwapAgrees } from './inplay-trend-signals';
import { loadOiPicks, OiPick } from './oi-buildup-signals';
import { OI_LIVE_FIRST_HHMM, OI_LIVE_LAST_HHMM, OI_LIVE_MIN_ATR_PCT, OI_LIVE_MIN_OI_PCT, OI_LIVE_MIN_PACE, OI_LIVE_MIN_PRICE_PCT, pickOiLiveSignals } from './oi-live-signals';
import { OiBuildupService } from '../market/oi-buildup.service';
import { countTodaysTradesForEntry, findOpenPosition, istDayStart, mayHaveFilled, PositionUnknownError, protectionNotice, recoverTodaysTrades, strategyOrderWhere } from './position-recovery';
import { getSurveillanceList, lastSurveillanceError, SurveillanceList } from './nse-surveillance';
import { classifyMarginError, isTransientMarginError, leverageText, MARGIN_WAIT_MS, MarginInfo, marginInfoFromRow, marginRequest, MarginRequest, qtyByCapital } from './sip-margin';
import { logSignal } from './signal-logger';
import { registerSymbolHolder, symbolHeldByOther, unregisterSymbolHolder } from './symbol-claims';

/**
 * Stocks-in-Play opening-range breakout (after Zarattini, Barbon & Aziz, "A Profitable Day Trading Strategy for the
 * U.S. Equity Market", 2024), fitted to NSE on 2 years of 5m data (backtest/sim/orb-*.js).
 *
 * - Universe: NIFTY 500 + F&O stocks, price >= minPrice, average daily traded value (14 sessions) >= minAvgValueCr.
 * - At 09:20, when the first 5m candle has closed: RVOL = that candle's volume / its average over the previous
 *   10 sessions. Stocks with RVOL >= minRvol are "in play". A red first candle is a SHORT candidate (break of its low),
 *   a green one a LONG candidate (break of its high, only with allowLongs). Doji candles are skipped.
 * - Entry: MARKET order when the price trades through the level, any time until the entry cutoff. One entry per stock.
 * - Stop: stopAtrFraction x the stock's 14-day ATR from the fill, placed at once as an exchange SL order.
 * - Exit: the stop, or the 15:05 square-off. No target: the winners that run all day pay for the many small stops.
 * - Size: the smaller of (max loss per trade / stop distance) and (capital / maxPositions x leverage / price).
 *   maxPositions is also the daily trade cap; several positions can be open together.
 *
 * Backtest (2024-09 .. 2026-09, Zerodha costs + slippage): shorts only, RVOL >= 10, stop 0.2 ATR, 2 positions:
 * positive in both years and 8/8 quarters; about 1 in 3 trades wins and the best 5% of trades carry the result.
 *
 * Setup FADE (In-play Fade, config setup: 'FADE') uses the same 09:20 RVOL scan but trades the rollover instead:
 * - Candidates: first 5m candle volume >= minRvol x usual AND the stock opened above the previous close (gap up).
 *   Any candle colour. Skipped when the upper circuit is within 2.5% (a short squeezed into the circuit cannot exit).
 * - Signal: on each 5m candle closing 09:20..10:00, MFI/Stochastic/CMF turning down from overbought
 *   (inplay-fade-signals.ts; Bollinger trigger disabled). The earliest candle wins; several on one candle -> highest RVOL first.
 * - Entry: SHORT at market right after that candle closes (skipped if more than 2 minutes late).
 * - Exits: stop stopPct above the fill (exchange SL order), target targetR x the stop below it (engine-watched,
 *   market exit), stop moved to the entry (+breakevenLockR) once the trade is breakevenAtR x the stop in profit, then (profitLock)
 *   to +0.4R at +1.5R and +1.4R at +2.5R (1.1R cushion); else 15:05.
 * - Backtest (2024-09 .. 2026-09, 1m bars, Zerodha costs + slippage, 1 trade/day, ₹500 risk, 1.2% / 3R / BE at 1R,
 *   avg value >= ₹10 Cr, price >= ₹50): +₹70.4k, year 1 +₹30.1k, year 2 +₹40.4k, 39% wins, avg loss ₹341,
 *   max drawdown ₹4.9k, 20/25 green months. Entering 1 minute late cut it to +₹46k, so entries must be prompt.
 * - fadeLongs adds the mirror on gap-down stocks: an oversold turn-up on the same closes ARMS a long, bought only when
 *   price then trades above the first 5m candle's high within 30 minutes (same % stop, target and stop ladder).
 *   maxPositions is the day's cap over BOTH sides: the first entry of the day takes it; a short signal is entered
 *   before the long breaks are checked, so in the same minute the short wins. Backtest (scratchpad onebook.js,
 *   3 Nov 2026, 1.2% / 3R / +0.2R at +1R, ₹500 risk, ₹1L notional): 1 a day over both sides +₹77.8k (year 1 +₹30.9k,
 *   year 2 +₹46.9k), 64% wins, max drawdown ₹4.2k, worst month -₹1.3k, vs short only +₹69.6k (DD ₹4.8k, worst month
 *   -₹2.5k) and 1 short + 1 long a day +₹77.6k (DD ₹6.5k, worst month -₹3.0k, twice the daily risk). Picking the
 *   highest-volume signal instead of the first did worse (+₹52.8k, even with hindsight). Engine replay Jun-Sep 2026
 *   (scratchpad fade-replay-onebook.ts): never more than 1 trade a day, same pick as the sim on 75 of 79 days.
 *   The long side alone +₹8.1k (year 1 +₹0.2k), weak. Buying the turn-up without the high break lost (-₹9.0k).
 * - breakevenLockR 0.2 (default): at +1R the stop goes to +0.2R, not the bare entry, so a trade that reached +1R and
 *   came back is a small win instead of a small loss after charges. Backtest both sides (scratchpad grid3.js,
 *   29 Oct 2026): 62% wins, +₹77.6k vs 49% wins, +₹76.7k with the stop at the entry; +0.1R..+0.3R all 62-64%.
 * - High win-rate exits (scratchpad grid2.js, 29 Oct 2026, both sides): stopPct 1.8, breakevenAtR 0.5,
 *   breakevenLockR 0.2, targetR 3 + profit lock -> 73% wins, +₹39.3k, max drawdown ₹2.9k, worst month -₹1.7k,
 *   vs the default 1.2% / BE at 1R: 49% wins, +₹76.7k. The neighbours (1.8-2.1%, +0.4..0.5R, +0.1..0.2R) were all 71-76%.
 *
 * Setup TREND (15/40 EMA trend, config setup: 'TREND'), built on the user's request on 2 Nov 2026:
 * - Watchlist at 09:20: the watchCount (default 1) liquid stocks with the highest first 5m candle volume vs usual.
 * - Signal: each side's FIRST 15/40 EMA crossover of the day on the 5m closes 09:25..14:30 (EMAs of the 5m closes,
 *   continuing from the previous sessions). Taken only when the close is on the VWAP side of the trade and, with
 *   withGapOnly (default), in the direction of the gap: a gap-up stock is never shorted, a gap-down one never bought
 *   (inplay-trend-signals.ts). Market entry right after the close; 1 trade a day.
 * - Stop: the day low (long) / day high (short) through the signal candle, at least 0.3% away; exchange SL order.
 * - Exit: the first 5m close where the 15-EMA has crossed back over the 40-EMA (market), the stop, or 15:05.
 * - VWAP is the session VWAP of the 1m closes (one 1m history call when a crossover passes the gap rule), as in the
 *   backtest; the 5m-close VWAP differs a lot after a huge first candle.
 * - Backtest (26 Aug 2024 .. 2 Nov 2026, 1m bars, Zerodha costs + 0.03% slippage, ₹500 risk, watchlist ranked over
 *   every liquid stock as at 09:20; scratchpad x1540.js / an9.js): top 1 with the gap +₹5.0k (year 1 +₹1.2k, year 2
 *   +₹3.7k), only 94 trades, 47% wins. Top 1 either side +₹3.7k, top 3 with the gap +₹2.0k, top 5 -₹0.5k..-₹4.7k,
 *   top 10 -₹12k..-₹16k, flat-open stocks only worse. About breakeven, not a proven edge: every 15/40 crossover on
 *   every stock loses -₹55..-₹125 a trade, and only the top-RVOL watchlist keeps it near zero.
 *
 * Setup OI_LIVE (OI build-up live, config setup: 'OI_LIVE'), built on the user's request on 23 Nov 2026: reads the live
 * OI board (market/oi-buildup.service.ts) every minute 09:21-11:00 and takes the first F&O stock whose price is >= 1%
 * against yesterday's close while its futures OI is >= 5% above yesterday's (short build-up -> SHORT, long build-up ->
 * BUY; biggest OI rise first), skipping stocks at their price band. Market entry, stopPct stop (default 1.8%) at
 * Zerodha, no target by default, 15:05 square-off, 1 trade a day. One day of evidence only, see oi-live-signals.ts.
 */

type Side = 'LONG' | 'SHORT';
type ExitReason = 'SL' | 'TARGET' | 'TREND' | 'SQUARE_OFF' | 'MANUAL' | 'BROKER_SL' | 'BROKER_SYNC' | 'NO_PROTECTION';
type Setup = 'ORB' | 'FADE' | 'TREND' | 'OI' | 'OI_LIVE';

const SQUARE_OFF_HHMM = 15 * 60 + 5;
const FIRST_CANDLE_CLOSE_HHMM = 9 * 60 + 20;
const DEFAULT_ENTRY_CUTOFF = '15:00';
/** Paper sizing when the Zerodha funds cannot be read (no login today). */
const PAPER_FALLBACK_FUNDS = 15_000;
/** Live: if the price sits beyond the SL this long without the broker SL filling, exit at market. */
const SL_BREACH_GRACE_MS = 3000;
/** Do not enter a breakout the price has already run past by more than this share of the stop distance. */
const MAX_CHASE_OF_STOP = 0.5;
const BASELINE_SESSIONS = 10;
const ATR_SESSIONS = 14;
const MAX_CANDIDATES = 10;

const FIVE_MIN_MS = 5 * 60_000;
/** FADE: signals on the candles starting 09:15..10:55 (closing 09:20..11:00). */
const FADE_FIRST_CANDLE_HHMM = 9 * 60 + 15;
const FADE_LAST_CANDLE_HHMM = 10 * 60 + 55;
/** FADE short delay: if >4.5% off day's high OR MFI never crossed 80 while > VWAP, wait for red close < VWAP & prior bar low up to 11:15. */
const FADE_SHORT_MAX_DROP_FROM_HIGH_PCT = 4.5;
const FADE_SHORT_DELAY_LAST_CANDLE_HHMM = 11 * 60 + 10;
/** FADE SL also scales with at least this fraction of the first 5m candle's range when ATR-scaled SL is active. */
const FADE_FIRST_RANGE_SL_MULT = 0.2;
const FADE_MAX_CANDIDATES = 25;
/** Calendar days of 5m history loaded per candidate for the indicator warm-up (needs the previous session). */
const FADE_HISTORY_DAYS = 10;
/** Wait this long after a candle closes before reading it, so Kite has the final candle. */
const FADE_SETTLE_MS = 2000;
/** A candle Kite has not published this long after its close is given up for that stock. */
const FADE_CANDLE_WAIT_MS = 45_000;
/** No entry on a signal older than this: the backtest edge fell from ₹70k to ₹46k with a 1-minute delay. */
const FADE_MAX_ENTRY_DELAY_MS = 120_000;
/** Skip a fade candidate whose upper circuit is this close (short squeezed into the circuit cannot be covered). */
const FADE_MIN_CIRCUIT_ROOM = 0.025;
/**
 * FADE wick stop (wickStopMaxPct > 0; off by default). Asked for by the user on 16 Nov 2026 after PFOCUS: short ₹285.55,
 * 1.5% stop ₹289.85, the 09:45 candle came within ₹0.10 of it (a 1.2% stop was hit) and the trade then made ₹2,181;
 * the user wanted the stop above the 09:20 wick (₹292.50). When the day's high so far (long: low) lies beyond the
 * stopPct stop but within wickStopMaxPct % of the price, the stop goes WICK_STOP_BUFFER_PCT past that high/low and the
 * quantity is sized to it; the target, stop ladder and room check then use that distance as 1R. Otherwise the stopPct
 * stop is used unchanged. Backtest 2y + 31 days, hold to 15:05, ₹500, both sides, worse candle order (scratchpad
 * 28ae25d7/wick.cjs): 1.2% alone ₹91.2k; 1.2% + wick up to 2% ₹81.9k, 2.5% ₹72.9k, 3% ₹65.2k; 1.5% alone ₹66.6k,
 * + wick up to 3% ₹50.6k; always past the wick ₹48.1k. Fewer stop-outs (48% -> 41%) but less money: wider = lower.
 */
const WICK_STOP_BUFFER_PCT = 0.05;
/**
 * FADE re-entry (fadeReentries, asked for by the user on 14 Nov 2026 after HUDCO / HINDCOPPER / GODREJIND hit the
 * 1.2% stop first and then fell). After a full stop-out the same stock is watched; on the first 5m close (by 11:30)
 * back below the session VWAP of the 1m closes (long: above), it is entered again at market with a fresh stopPct stop
 * and the same exits. Backtest 2y + 31 days, 1.2% stop / no target / hold to 15:05, both sides, ₹500, 2 re-entries
 * (scratchpad dynsl/reentry-close.cjs): ₹105.9k vs ₹91.7k without (Y1 47.5 vs 39.2, Y2 46.5 vs 42.4, last 31 days
 * 11.8 vs 10.1), worst day −₹1.5k (3 stops). Thin: ₹50–100 per re-entry, ~40% win. The watch is in memory only, so a
 * restart ends it.
 */
const FADE_MAX_REENTRIES = 2;
/** FADE re-entry: the last 5m close that can trigger one (11:30 IST). */
const FADE_REENTRY_LAST_CLOSE_HHMM = 11 * 60 + 30;
/**
 * FADE run-up short add-on (runShort; off by default). Asked for by the user on 20 Nov 2026 after TATACHEM (opened 0.66%
 * below yesterday's close, ran +5% to ₹678 by 09:50, fell to ₹637) while the fade took FSL. Any liquid stock (not a fade
 * candidate still being watched, not traded or held today) that is up >= RUN_MIN_UP_PCT from today's open on a 5m close
 * 09:30..10:15, with today's volume so far >= RUN_MIN_VOL_X x its usual volume to that candle, AND the fade's overbought
 * rollover on that close -> SHORT at market with the fade's stopPct stop, target and stop ladder; 15:05 square-off.
 * It is its own trade: at most RUN_MAX_TRADES a day on top of the fade's maxPositions (never takes the fade's slot).
 * Backtest 2y + 37 days (scratchpad 2a6aad97 run2.cjs; 1.8% stop, PFOCUS ladder, worst candle order, ₹500 risk, 523 stocks):
 * alone ₹47.5k (Y1 ₹27.2k, Y2 ₹20.5k, 21/27 green months); fade + this as 2 trades a day ₹87.3k vs the fade alone ₹48.1k,
 * max drawdown ₹7.4k, daily P&L correlation with the fade 0.16. Best of 48 settings (neighbours ₹34–44k), so expect less.
 * With the +0.8R→+0.2R stop step instead of the ladder it made only ₹24k. The long mirror lost in 47/48 settings.
 */
const RUN_MIN_UP_PCT = 4;
const RUN_MIN_VOL_X = 2;
const RUN_MAX_TRADES = 1;
/** Run-up short: signals on the candles starting 09:25..10:10 (closing 09:30..10:15). */
const RUN_FIRST_CANDLE_HHMM = 9 * 60 + 25;
const RUN_LAST_CANDLE_HHMM = 10 * 60 + 10;
/** Baseline cumulative volume per 5m candle from 09:15 through the last run-up candle (12 candles). */
const RUN_CUM_CANDLES = (RUN_LAST_CANDLE_HHMM - (9 * 60 + 15)) / 5 + 1;
/** Run-up short: most stocks whose 5m history is read on one close (the quote screen picks the biggest run-ups first). */
const RUN_MAX_SHORTLIST = 12;
/** FADE: minimum opening 5m candle rupee turnover (₹ Cr) to filter thin opens (Best Combo: ₹5 Cr + ATR >= 1.8% + Gap <= 8% -> 311 wins, ₹1.17L net, ₹3.7k DD, PF 2.20). */
const FADE_MIN_FIRST_BAR_VALUE_CR = 5;
/** FADE: minimum opening 5m candle high-low range (% of open) to skip flat/sleepy opens (PF 1.93 -> 1.98 over 517d). */
const FADE_MIN_FIRST_BAR_RANGE_PCT = 1.2;
/** FADE: default stock-selection filters & long minimum RVOL (L3 Best Combo). */
const FADE_MIN_ATR_PCT = 1.8;
const FADE_DEFAULT_MAX_GAP_PCT = 8;
const FADE_LONG_MIN_RVOL = 12;
/** FADE long: after the oversold turn-up, the first-candle high must break within this long. */
const FADE_LONG_BREAK_WINDOW_MS = 30 * 60_000;
/** FADE empty-day ORB Short fallback: red 1st 5m bar < Low, RVOL >= 10x, ATR >= 1.5%, until 11:45 IST. */
const ORB_FB_MIN_RVOL = 10;
const ORB_FB_MIN_ATR_PCT = 1.5;
const ORB_FB_LAST_HHMM = 11 * 60 + 45;
const ORB_FB_MAX_CANDIDATES = 15;
/**
 * Tight 5-day range breakdown short fallback (rangeFallback; default on for FADE): activates ONLY after FADE finishes
 * with 0 trades today (0 candidates at 09:20 or all candidates traded/expired unfilled), watching until 13:00 IST.
 * Requires 5D range <= 4.5%, 14D ATR >= 1.8% of prevClose, red 5m close below 5D low, >= 0.5% below yesterday's close,
 * below 1m session VWAP, volume pace >= 1.5x, non-LONG_BUILDUP on live F&O OI board, and Fade's dynamic ATR/1st-bar SL
 * + BE lock. Backtest over 485 sessions (2024-10..2026-09, 5m bars, 0.03%/side slip + Zerodha MIS, Rs500 risk):
 * +Rs6,661 (Y1 +1,758, Y2 +4,903, Q3 +1,089), 59.5% wins, Max DD Rs4,495 vs old 3.5% baseline -Rs1,690 (47.3% wins).
 */
const RANGE_FB_SESSIONS = 5;
const RANGE_FB_MAX_RANGE_PCT = 4.5;
const RANGE_FB_MIN_VOL_PACE = 1.5;
const RANGE_FB_MIN_DROP_FROM_PREV_CLOSE_PCT = 0.5;
const RANGE_FB_MIN_ATR_PCT = 1.8;
const RANGE_FB_LAST_CANDLE_HHMM = 12 * 60 + 55;
const RANGE_FB_MAX_SHORTLIST = 15;
const RANGE_FB_MIN_CIRCUIT_ROOM = 0.015;
const MINUTES_PER_SESSION = 375;
/** Retry a failed breakeven SL modification after this long. */
const BREAKEVEN_RETRY_MS = 10_000;
/** FADE profit lock after breakeven, as [profit reached in R, profit locked in R]. Backtest: same total as without
 *  (₹76.0k vs ₹76.4k), wins 39% -> 51%, worst month -₹3.6k -> -₹2.4k (scratchpad protect.js, 28 Oct 2026).
 *  Updated 2026-12-11 after 550-session trailing study: +0.4R at +1.5R, +1.4R at +2.5R.
 *  Updated 2026-12-24 after 517-session ladder check: added middle step [1.8, 0.7] (+₹96.4k -> +₹97.2k, DD ₹4.5k -> ₹4.3k, 41/41 3.5R targets kept).
 *  Updated 2026-12-29 for Best Combo (3.5R target): added [3.2, 2.1] final lock step. */
const FADE_PROFIT_LOCK_STEPS: [number, number][] = [[1.5, 0.4], [1.8, 0.7], [2.5, 1.4]];
const FADE_EXTENDED_LOCK_STEP: [number, number] = [3.2, 2.1];
const FADE_TRAIL_ROOM_R = 1.1;
const FADE_TRAIL_MAX_AT_R = 20.5;
/** TREND: crossovers on the candles starting 09:20..14:25 (closing 09:25..14:30). */
const TREND_FIRST_CANDLE_HHMM = 9 * 60 + 20;
const TREND_LAST_CANDLE_HHMM = 14 * 60 + 25;
/** TREND: the day-low/high stop is at least this % from the fill. */
const TREND_MIN_STOP_PCT = 0.3;
/** OI: pre-open order entry is 09:00-09:10 (since 7 Sep 2026: market orders only until 09:05, entry closes at a random moment
 *  09:08-09:10, matching 09:10-09:12; an unmatched limit carries into 09:15). The LIMIT goes in from 09:00, never after 09:07. */
const OI_ORDER_START_HHMM = 9 * 60;
const OI_ORDER_END_HHMM = 9 * 60 + 7;
const MARKET_OPEN_HHMM = 9 * 60 + 15;
/** OI: the pre-open SELL LIMIT sits this far under yesterday's close; the auction fills it at the opening price when the
 *  stock opens above it. Opening lower (a >5% gap down) means no fill and no trade (backtest Rs 41.0k vs 40.3k any gap). */
const OI_LIMIT_BELOW_CLOSE = 0.05;
/** OI: how often the pending pre-open order is read from Zerodha. */
const OI_ORDER_CHECK_MS = 5000;

/** Reply to an entry order lost: Zerodha's order book is read this many times, 1 s apart, before the entry is marked uncertain. */
const LOST_REPLY_POLLS = 3;
/** How often an entry of unknown outcome is re-read from Zerodha. */
const UNCERTAIN_CHECK_MS = 3000;
/** An entry that neither the order book nor the position book shows after this long is treated as never placed (Kite's HTTP timeout is 15 s). */
const UNCERTAIN_NOT_FOUND_MS = 20_000;
/** How often an entry order still working after its first fill, or a stop quantity to change, is followed up. */
const ENTRY_FOLLOW_MS = 1000;
/** A market entry gets this long to fill before what is left of it is cancelled. */
const ENTRY_FILL_WAIT_MS = 5000;
/** FADE: skip live entry when bid-ask spread exceeds this % (protects against wide/illiquid spreads). */
const FADE_MAX_ENTRY_SPREAD_PCT = 0.10;
/** FADE: marketable LIMIT entry collar (% beyond current bid/ask touch) to cap entry slippage while catching fast breaks. */
const FADE_ENTRY_LIMIT_COLLAR_PCT = 0.25;
/** Marketable LIMIT entry gets this long for its first fill before unfilled remainder is cancelled. */
const LIMIT_ENTRY_FILL_WAIT_MS = 2500;
/** Max chase (in R) allowed for the 1-time MARKET fallback if the initial marketable LIMIT cancels with 0 filled. */
const MAX_LIMIT_CANCEL_CHASE_R = 0.5;
/** Max wait for the pre-entry bid/ask quote read so a slow quote API never stalls an entry. */
const ENTRY_QUOTE_TIMEOUT_MS = 800;
/** A stop order rejected or cancelled at the broker is replaced this many times; after that the position is flattened. */
const MAX_STOP_REPLACEMENTS = 2;
/** The stop quantity cannot be matched to the position after this many tries: the position is flattened. */
const MAX_STOP_RESIZE_FAILS = 3;
/** The position book is ignored for this long after an entry (it can lag the order book). */
const QTY_CHECK_SETTLE_MS = 15_000;
/** A quantity difference seen at the broker is re-read after this long, and acted on only if it is still there. */
const QTY_RECHECK_MS = 3000;
/** Order postbacks from the Kite websocket are kept this long (they stand in for an order-book read while fresh). */
const ORDER_UPDATE_TTL_MS = 10 * 60_000;
/** From this IST time a missing Zerodha login is alerted (earlier it is normal: the user logs in before the open). */
const NO_LOGIN_ALERT_HHMM = 9 * 60 + 5;
/** Alert when one tick has been running this long (the 2 s loop is blocked). */
const TICK_STUCK_ALERT_MS = 60_000;
/** Alert after this many ticks in a row fail (about 10 s at the 2 s loop). */
const TICK_ERROR_ALERT_COUNT = 5;
/** Alert when an open position has had no price (websocket or REST) for this long during the session. */
const NO_PRICE_ALERT_MS = 30_000;

/** OI short build-up: the day's pick list and the pre-open order. */
interface OiState {
  picks: OiPick[] | null;
  signalDay: string | null;
  triedAt: number;
  loggedWait: boolean;
  orderId: string | null;
  pick: OiPick | null;
  /** Stock of the order sent today (also known after a restart, when `pick` is not). */
  symbol: string | null;
  limit: number;
  qty: number;
  tick: number;
  lastCheck: number;
  /** Nothing more to do today (filled and handed to the position code, rejected, not filled, or no pick). */
  resolved: boolean;
  doneReason: string | null;
}

interface ResolvedConfig {
  setup: Setup;
  /** FADE: fixed stop distance as % of the fill (used directly when stopAtrMult is 0 or baseline unavailable). */
  stopPct: number;
  /** FADE: volatility-scaled SL% = clamp(stopAtrMult * (ATR / prevClose * 100), stopMinPct, stopMaxPct); 0 = off. */
  stopAtrMult: number;
  stopMinPct: number;
  stopMaxPct: number;
  maxGapPct: number;
  /** FADE: when the day's high (short) / low (long) is beyond the stopPct stop but within this % of the price, the stop goes just past it (0 = off). See WICK_STOP_BUFFER_PCT. */
  wickStopMaxPct: number;
  /** FADE: target at this multiple of the stop distance (0 = no target). */
  targetR: number;
  /** FADE: move the stop to the entry once the trade is this multiple of the stop in profit (0 = off). */
  breakevenAtR: number;
  /** FADE: profit that first stop move locks, in R (0 = exactly the entry; default 0.2). Always below breakevenAtR. */
  breakevenLockR: number;
  /** FADE: skip a signal when yesterday's low (short) / high (long) lies less than this many R ahead of the price
   *  (0 = off, the default; the user switches it on). Asked for on 5 Nov 2026 after NYKAA bounced off yesterday's low at 1.8R. Backtest 2y,
   *  1 trade/day: 2R Rs77.1k vs Rs77.8k off (Recommended exits), Rs45.2k vs Rs48.1k (1.4%/2.5R/+0.5R) - about neutral. */
  skipNearPdlR: number;
  /** FADE: after breakeven, lock +0.5R at +1.5R and +1.5R at +2.5R (FADE_PROFIT_LOCK_STEPS). */
  profitLock: boolean;
  /** FADE: re-entries on the same stock after a full stop-out (0 = off, max FADE_MAX_REENTRIES). See checkFadeReentry. */
  fadeReentries: number;
  /** FADE: when the 09:20 scan finds no candidate at all, start the user's Intraday Stock Picker for the rest of the day. */
  pickerFallback: boolean;
  /** FADE: when Fade finishes with 0 trades today (at 09:20 or after candidates expire), short red 1st-5m-candle ORB breakdowns until 11:45. */
  orbFallback: boolean;
  /** FADE: legacy tight 5-day range breakdown fallback until 13:00 (default false; explicit opt-in overrides orbFallback). */
  rangeFallback: boolean;
  /** FADE: the run-up short add-on (RUN_MIN_UP_PCT), its own extra trade a day. See checkRunSignals. */
  runShort: boolean;
  stopLossRs: number;
  /** Dynamic risk % of live free equity funds (0 = off, always use fixed stopLossRs). */
  riskPct: number;
  /** Optional rupee cap when riskPct > 0 (0 = uncapped). */
  maxRiskRs: number;
  /** Daily trade cap and position slots (FADE with longs and TREND: both sides together). */
  maxPositions: number;
  /** Trades per side per day (= maxPositions: either side may take the whole day's cap). */
  perSideTrades: number;
  minRvol: number;
  stopAtrFraction: number;
  minAvgValueCr: number;
  minPrice: number;
  allowLongs: boolean;
  allowShorts: boolean;
  requireVwap: boolean;
  minAtrPct: number;
  oiBoost: boolean;
  leverage: number;
  entryCutoffTime: string;
  /** TREND: stocks watched from 09:20 (highest first-candle RVOL first). */
  watchCount: number;
  /** TREND: trade only with the gap (no short on a gap-up stock, no long on a gap-down one). */
  withGapOnly: boolean;
}

/** Per-stock numbers from the previous sessions, computed once a day. */
interface Baseline {
  avgFirstVol: number;
  atr: number;
  avgValueCr: number;
  prevClose: number;
  tick: number;
  /** Today's 09:15 candle when the history was loaded after 09:20. */
  first?: { o: number; h: number; l: number; c: number; v: number };
  /** Run-up short: average volume from 09:15 through each 5m candle up to 10:10 (RUN_CUM_CANDLES values) over the previous sessions. */
  avgCumVol?: number[];
  /** Tight 5-day range breakdown fallback: prior 5-session low, high, range %, and 10-session average full-day volume. */
  range5Low?: number;
  range5High?: number;
  range5Pct?: number;
  avgDayVol?: number;
}

interface Candidate {
  symbol: string;
  side: Side;
  level: number;
  stopDist: number;
  rvol: number;
  tick: number;
  first: { o: number; h: number; l: number; c: number; v: number };
  ltp: number | null;
  ltpAt: number;
  done: boolean;
  /** FADE: completed 5m candles (history + today) and the start of the last candle checked for a signal. */
  candles: FadeCandle[] | null;
  /** When candles was read from Kite (epoch ms). */
  candlesAt: number;
  checkedThrough: number;
  /** FADE long: the turn-up came; buy above `level` (first-candle high) until this time (epoch ms). 0 = not armed. */
  armedUntil: number;
  /** FADE short delay: original overbought trigger (`MFI`/`STOCH`/`CMF`) stored until red < VWAP confirms. */
  delayedTrigger?: FadeTrigger;
  /** FADE short delay: over-extended (>4.5% off day's high); enter once a red 5m bar closes below VWAP up to this time (epoch ms). */
  shortDelayUntil?: number;
  /** TREND: the day low (long) / high (short) through the signal candle = the stop. 0 = no signal yet. */
  stopLevel: number;
  /** TREND: sides whose first crossover of the day has been seen (only that one may be traded). */
  crossSeen: Set<Side>;
  /** FADE wick stop: highest / lowest price seen today outside the 5m candles (quotes and ticks). */
  seenHigh?: number;
  seenLow?: number;
  /** Today's circuit limits from the 09:20 quote (0 = unknown). */
  upperCircuit?: number;
  lowerCircuit?: number;
  /** FADE wick stop chosen when the order was sized (null/undefined = the stopPct stop). */
  wickSl?: number | null;
  /** ORB: timestamp of last VWAP check while price is beyond level but waiting on VWAP alignment. */
  lastVwapCheck?: number;
  vwapWaitLogged?: boolean;
  /** ORB: live OI buildup boost score when oiBoost is active. */
  oiRankBoost?: number;
  /** A run-up short add-on entry (its own trade slot). */
  run?: boolean;
  /** Empty-day ORB Short fallback entry (uses Fade dynamic SL and same 1-trade Fade cap). */
  orbFallback?: boolean;
  /** Tight 5-day range breakdown fallback entry (uses Fade dynamic SL and same 1-trade Fade cap). */
  rangeFallback?: boolean;
}

interface OpenPosition {
  symbol: string;
  side: Side;
  entryPrice: number;
  qty: number;
  sl: number;
  /** Engine-watched target (FADE); null = none. */
  target: number | null;
  /** The original stop distance in ₹ (1R), for the target and the breakeven trigger. */
  stopDist: number;
  /** Stop already at the entry (or breakeven not used). */
  /** Every lock step (breakeven + profit locks) already applied, or none in use. */
  beDone: boolean;
  lastBeAttempt: number;
  /** Profit (in R) the stop currently locks; null = still the original stop. */
  lockedR: number | null;
  /** Best profit seen, in R. */
  bestR: number;
  tick: number;
  rvol: number | null;
  slOrderId: string | null;
  openedAt: number;
  ltp: number | null;
  ltpAt: number;
  slBreachAt: number | null;
  retryExit: ExitReason | null;
  lastExitAttempt: number;
  lastOrdersCheck: number;
  lastBrokerPosCheck: number;
  /** TREND: 5m candles (history + today) for the crossback exit, and the start of the last candle checked. */
  candles: FadeCandle[] | null;
  trendCheckedThrough: number;
  trendFetchAt: number;
  /** The entry order's remainder could not be cancelled: later fills are added here and to the stop. */
  pendingEntry?: { orderId: string; filledQty: number; lastCheck: number; cancelAfter: number } | null;
  /** The stop order's quantity still has to be changed to match the position. */
  stopQtyDirty?: boolean;
  stopResizeFails?: number;
  lastStopResize?: number;
  /** Stop orders rejected or cancelled at the broker so far. */
  stopReplacements?: number;
  /** Broker quantity that differed from the engine's on the last check (acted on when seen twice). */
  qtyMismatch?: number | null;
  /** Problems already alerted, so a retry loop sends one alert. */
  alerted?: Set<string>;
  /** Opened by the run-up short add-on (no fade re-entry after it). */
  run?: boolean;
  /** Opened by empty-day ORB Short fallback (no fade re-entry after it). */
  orbFallback?: boolean;
  /** Opened by Tight 5-day range breakdown fallback (no fade re-entry after it). */
  rangeFallback?: boolean;
}

/** FADE empty-day ORB Short fallback: watches red 1st-5m-candle low breakdowns (RVOL >= 10, ATR >= 1.5%) until 11:45 IST. */
interface OrbFallbackWatch {
  active: boolean;
  done: boolean;
  candidates: Candidate[];
  loggedStart: boolean;
}

/** FADE Tight 5-day range breakdown fallback: watches after Fade finishes with 0 trades today until 13:00. */
interface RangeWatch {
  active: boolean;
  done: boolean;
  checkedThrough: number;
  loggedStart: boolean;
  screen?: { target: number; list: RangeScreened[] } | null;
}

interface RangeScreened { sym: string; pace: number; lo5: number; rng5Pct: number; upper: number; lower: number }

/** FADE run-up short add-on: the day's watch. */
interface RunWatch {
  /** Nothing more to do today (traded, or the 10:15 close is past). */
  done: boolean;
  /** Start (epoch ms) of the last 5m candle already checked. */
  checkedThrough: number;
  /** 5m history (previous sessions + today) of the stocks read so far. */
  hist: Map<string, { candles: FadeCandle[]; at: number }>;
  /** The "fade done, add-on still watching" line was logged. */
  loggedWaiting: boolean;
  /** The quote screen of one close, kept while its candles are waited for (one screen per close). */
  screen?: { target: number; list: RunScreened[] } | null;
}

interface RunScreened { sym: string; upPct: number; high: number; upper: number; lower: number }

/** FADE: a stopped-out stock waiting for a 5m close back on the trade's side of VWAP. */
interface FadeReentryWatch {
  symbol: string;
  side: Side;
  /** When the stop filled (epoch ms): only 5m candles closing after that minute count. */
  stopAtMs: number;
  /** Close time (epoch ms) of the last 5m candle already checked. */
  checkedClose: number;
}

/** An entry whose outcome at the broker is not known. While one exists no new entry is sent; exits and stops are unaffected. */
interface UncertainEntry {
  symbol: string;
  side: Side;
  qty: number;
  /** Null when the placement reply was lost: the order is then looked up by this strategy's entry tag. */
  orderId: string | null;
  /** The reply was lost, so the gateway never saved this order. */
  replyLost: boolean;
  since: number;
  lastCheck: number;
  /** Null for the OI pre-open order, which is followed by the OI flow once found. */
  candidate: Candidate | null;
  loggedBlock: boolean;
}

interface EntryFill {
  qty: number;
  price: number;
  orderId: string;
  orderType?: 'MARKET' | 'LIMIT';
  limitPrice?: number;
  /** The order is not final at the broker: part of it may still fill. */
  remainderOpen?: boolean;
  /** When the rest of a still-working entry is cancelled (epoch ms). */
  cancelAfter?: number;
  replyLost?: boolean;
}

interface EngineState {
  strategyId: string;
  executionId: string;
  userId: string;
  brokerAccountId: string;
  isPaperTrade: boolean;
  config: ResolvedConfig;
  baselines: Map<string, Baseline> | null;
  baselineLoading: boolean;
  candidates: Candidate[] | null;
  candidatesTriedAt: number;
  tradedSymbols: Set<string>;
  positions: OpenPosition[];
  /** Stock whose entry order is in flight (seen by other engines through symbol-claims before the position exists). */
  enteringSymbol: string | null;
  uncertainEntry: UncertainEntry | null;
  /** Engine problems already alerted today (stalls, repeated tick errors), so a retry loop sends one alert. */
  alertedKeys: Set<string>;
  /** Consecutive failed ticks (an alert goes out when it keeps failing). */
  tickErrors: number;
  /** When the tick now running started (epoch ms), for the stuck-tick alert. */
  busySince: number;
  tradesToday: number;
  /** Entries per side today (FADE per-side cap). */
  sideTrades: Record<Side, number>;
  /** FADE: the stock watched for a re-entry after its stop-out (null = none). */
  reentry: FadeReentryWatch | null;
  /** FADE: re-entry orders sent today (counted when sent, so an unconfirmed one still uses its place). */
  reentriesToday: number;
  /** FADE run-up short add-on watch (null = off). */
  run?: RunWatch | null;
  /** FADE empty-day ORB Short fallback watch (null = off). */
  orbWatch?: OrbFallbackWatch | null;
  /** FADE Tight 5-day range breakdown fallback watch (null = off). */
  rangeWatch?: RangeWatch | null;
  /** Run-up add-on entries sent today (counted when sent: an unconfirmed or rejected one still uses the add-on's trade). */
  runTradesToday?: number;
  /** Run-up add-on positions actually opened today: these are the trades not counted against the fade's maxPositions. */
  runBooked?: number;
  winsToday: number;
  lossesToday: number;
  realizedTodayRs: number;
  logs: string[];
  busy: boolean;
  /** True while `managePositions` / `exitPosition` / `checkTrendExits` is mutating open positions (independent of `busy`). */
  posBusy?: boolean;
  /** Per-day cache of partial 09:20 candle/history fetches across `buildCandidates` retries. */
  candidatePrefetch?: {
    day: string;
    firsts: Map<string, { o: number; h: number; l: number; c: number; v: number }>;
    histories: Map<string, { candles: FadeCandle[]; at: number }>;
    circuits: Map<string, { lower: number; upper: number }>;
  };
  stopping: boolean;
  completeReason: string | null;
  client: any | null;
  clientCheckedAt: number;
  subscribed: Set<string>;
  lastPnlLog: number;
  loggedNoSession: boolean;
  loggedCutoff: boolean;
  tickerUnsubscribe?: () => void;
  lastPersistedLogTail?: string;
  lastDbPersistTime?: number;
  /** OI setup only. */
  oi: OiState | null;
  /** OI_LIVE setup only: the last OI board minute read, stocks already logged as qualifying, one-time log flags. */
  oiLive: { lastMinute: number; logged: Set<string>; loggedNoBoard: boolean; loggedBase: boolean; loggedStart: boolean } | null;
  /** Zerodha's intraday margin per candidate stock (asked once, when the candidates are known). */
  margins: Map<string, MarginInfo>;
  /** The margin check in flight (awaited briefly at the entry). */
  marginCheck: Promise<void> | null;
  /** NSE's ASM/GSM list for today (stocks on it are never traded); null until loaded. */
  surveillance: SurveillanceList | null;
  survLogged: boolean;
}

/** The day's OHLC and volume from a quote, read just after 09:20 (log-only comparison with Kite's 09:15 candle). */
interface QuoteCandle { o: number; h: number; l: number; c: number; v: number; at: number }

interface OrderSnap {
  status: string;
  filledQty: number;
  avgPrice: number;
  message?: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const isFinalOrder = (o: OrderSnap) => ['COMPLETE', 'REJECTED', 'CANCELLED'].includes(o.status);
const toOrderSnap = (o: any): OrderSnap => ({ status: o.status, filledQty: Number(o.filled_quantity) || 0, avgPrice: Number(o.average_price) || 0, message: o.status_message });
/**
 * True when an order was refused before it could reach the exchange (our own gateway or client guards). The broker
 * client turns every Kite failure into a plain message, so anything else, a timeout included, may have gone through.
 */
/** A candidate's latest price; also widens the day's high/low seen so far (wick stop). */
const notePrice = (c: Candidate, px: number) => {
  c.ltp = px;
  c.ltpAt = Date.now();
  c.seenHigh = Math.max(c.seenHigh ?? 0, px);
  c.seenLow = Math.min(c.seenLow ?? Infinity, px);
};

/**
 * FADE wick stop for an entry at `px`: just past the day's high (short) / low (long) so far, taken from the first
 * candle, today's completed 5m candles, the 09:20 quote's high/low and every price seen since. Returns null when the
 * stopPct stop applies: the setting is off, the wick is no further than that stop, or it is further than maxPct.
 */
export function wickStop(c: Pick<Candidate, 'side' | 'first' | 'candles' | 'seenHigh' | 'seenLow' | 'tick'>, px: number, stopPct: number, maxPct: number, dayOpenMs: number) {
  if (!(maxPct > 0) || !(px > 0)) return null;
  const today = (c.candles ?? []).filter((k) => k.t >= dayOpenMs);
  const short = c.side === 'SHORT';
  const extreme = short
    ? Math.max(c.first.h, px, c.seenHigh ?? 0, ...today.map((k) => k.h))
    : Math.min(c.first.l, px, c.seenLow ?? Infinity, ...today.map((k) => k.l));
  const sl = short ? roundTo(extreme * (1 + WICK_STOP_BUFFER_PCT / 100), c.tick, 'up') : roundTo(extreme * (1 - WICK_STOP_BUFFER_PCT / 100), c.tick, 'down');
  const dist = Math.abs(sl - px);
  const pct = (dist / px) * 100;
  if (pct <= stopPct || pct > maxPct) return null;
  return { sl, dist, extreme, pct };
}

/** Resolves a stock's FADE stop distance %: max(stopAtrMult * ATR%, 0.20 * 1st-bar range%) clamped when ATR-scaled, else fixed stopPct. */
export function fadeStopPct(
  cfg: { stopPct: number; stopAtrMult: number; stopMinPct: number; stopMaxPct: number },
  baseline?: Pick<Baseline, 'atr' | 'prevClose'> | null,
  first?: { o: number; h: number; l: number } | null,
): number {
  if (cfg.stopAtrMult > 0 && baseline && baseline.atr > 0 && baseline.prevClose > 0) {
    const atrPct = (baseline.atr / baseline.prevClose) * 100;
    const rangePct = first && first.o > 0 && first.h >= first.l ? ((first.h - first.l) / first.o) * 100 : 0;
    return Math.min(cfg.stopMaxPct, Math.max(cfg.stopMinPct, atrPct * cfg.stopAtrMult, FADE_FIRST_RANGE_SL_MULT * rangePct));
  }
  return cfg.stopPct;
}

/** Resolves per-trade risk budget in ₹: when riskPct > 0, sizes as equity% (optionally capped by maxRiskRs), else fixed stopLossRs. */
export function effectiveRiskRs(
  cfg: Pick<ResolvedConfig, 'stopLossRs' | 'riskPct' | 'maxRiskRs'>,
  totalFunds: number | null | undefined,
): { riskRs: number; dynamic: boolean } {
  if (!(cfg.riskPct > 0) || !(totalFunds && totalFunds > 0)) {
    return { riskRs: cfg.stopLossRs, dynamic: false };
  }
  let riskRs = Math.max(100, Math.round(totalFunds * (cfg.riskPct / 100)));
  if (cfg.maxRiskRs > 0) riskRs = Math.min(riskRs, cfg.maxRiskRs);
  return { riskRs, dynamic: true };
}

/** Computes FADE bid-ask spread % and marketable LIMIT collar price from a live quote. */
export function fadeLimitEntry(
  quote: { bid: number; ask: number } | null | undefined,
  side: 'BUY' | 'SELL',
  tick: number,
  maxSpreadPct = FADE_MAX_ENTRY_SPREAD_PCT,
  collarPct = FADE_ENTRY_LIMIT_COLLAR_PCT,
): { spreadPct: number; maxSpreadPct: number; tooWide: boolean; limitPrice: number } | null {
  if (!quote || !(quote.bid > 0) || !(quote.ask > 0) || quote.ask < quote.bid) return null;
  const mid = (quote.ask + quote.bid) / 2;
  const spreadPct = ((quote.ask - quote.bid) * 100) / mid;
  const safeTick = tick > 0 ? tick : 0.05;
  // Allow at least 2.5 ticks (capped at 0.25%) so a normal 2-tick quote on ₹60-₹120 stocks is not rejected as illiquid.
  const effMaxSpreadPct = Math.max(maxSpreadPct, Math.min(0.25, ((safeTick * 2.5) / mid) * 100));
  const touch = side === 'BUY' ? quote.ask : quote.bid;
  const rawLimit = side === 'BUY' ? touch * (1 + collarPct / 100) : touch * (1 - collarPct / 100);
  const limitPrice = roundTo(rawLimit, safeTick, side === 'BUY' ? 'up' : 'down');
  if (!(limitPrice > 0)) return null;
  return { spreadPct, maxSpreadPct: effMaxSpreadPct, tooWide: spreadPct > effMaxSpreadPct, limitPrice };
}

/** TREND: from the price to the day low/high, at least TREND_MIN_STOP_PCT away. */
const trendStopDistance = (c: { stopLevel: number; side: Side }, px: number) => Math.max((px * TREND_MIN_STOP_PCT) / 100, (px - c.stopLevel) * (c.side === 'LONG' ? 1 : -1));
/** IST minutes since midnight as HH:MM. */
const hhmmText = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const isDefiniteRefusal = (e: any) => e instanceof HttpException || /^(🛑|IP Access Denied|Market is currently CLOSED|Zerodha AMO Error)/.test(String(e?.message || ''));
const roundTo = (p: number, tick: number, dir: 'up' | 'down' | 'near') => {
  const n = p / tick;
  const k = dir === 'up' ? Math.ceil(n - 1e-9) : dir === 'down' ? Math.floor(n + 1e-9) : Math.round(n);
  return Number((k * tick).toFixed(2));
};

@Injectable()
export class StocksInPlayEngine {
  private readonly logger = new Logger(StocksInPlayEngine.name);
  private readonly running = new Map<string, EngineState>();
  private readonly timers = new Map<string, ReturnType<typeof setInterval>>();
  /** Baselines are the same for every strategy on a day, so they are shared (and cached on disk). */
  private sharedBaselines: { day: string; data: Map<string, Baseline> } | null = null;
  private baselinePromise: Promise<Map<string, Baseline>> | null = null;

  constructor(
    private prisma: PrismaService,
    private factory: BrokerClientFactory,
    private tickerService: TickerService,
    private readonly orderGateway: OrderGateway,
    @Optional() private readonly moduleRef?: ModuleRef,
  ) {
    // Kite pushes every order change on the websocket. A final state seen there ends a fill wait at once,
    // instead of at the next order-book poll; the order book stays the fallback and the source for everything else.
    this.tickerService.registerOrderListener((_accountId, u) => this.onOrderUpdate(u));
  }

  /** Latest websocket postback per order id (final states are never overwritten by a late non-final one). */
  private readonly orderUpdates = new Map<string, { snap: OrderSnap; at: number }>();
  private readonly orderWaiters = new Map<string, Set<() => void>>();

  private onOrderUpdate(u: { orderId: string; status: string; filledQuantity?: number; averagePrice?: number; statusMessage?: string | null }) {
    if (!u?.orderId) return;
    const snap: OrderSnap = { status: String(u.status || '').toUpperCase(), filledQty: Number(u.filledQuantity) || 0, avgPrice: Number(u.averagePrice) || 0, message: u.statusMessage ?? undefined };
    const prev = this.orderUpdates.get(u.orderId);
    // Postbacks can arrive out of order: a final state stays, and the filled quantity never goes down.
    if (prev && (isFinalOrder(prev.snap) || prev.snap.filledQty > snap.filledQty) && !isFinalOrder(snap)) return;
    const now = Date.now();
    this.orderUpdates.set(u.orderId, { snap, at: now });
    if (this.orderUpdates.size > 500) {
      for (const [id, v] of this.orderUpdates) if (now - v.at > ORDER_UPDATE_TTL_MS) this.orderUpdates.delete(id);
    }
    const waiters = this.orderWaiters.get(u.orderId);
    if (waiters) for (const wake of waiters) wake();
  }

  /** The websocket's view of an order while fresh; null when none arrived. */
  private pushedOrder(orderId: string): OrderSnap | null {
    const v = this.orderUpdates.get(orderId);
    return v && Date.now() - v.at <= ORDER_UPDATE_TTL_MS ? v.snap : null;
  }

  /** Resolves after `ms`, or earlier when a postback for this order arrives. */
  private waitForOrderEvent(orderId: string, ms: number): Promise<void> {
    return new Promise((resolve) => {
      let set = this.orderWaiters.get(orderId);
      if (!set) {
        set = new Set();
        this.orderWaiters.set(orderId, set);
      }
      const done = () => {
        clearTimeout(timer);
        set!.delete(done);
        if (set!.size === 0) this.orderWaiters.delete(orderId);
        resolve();
      };
      const timer = setTimeout(done, ms);
      set.add(done);
    });
  }

  /**
   * All broker orders go through the OrderGateway (kill switch, limits, tagging, DB record).
   * `estimatedPrice` (a MARKET entry's last known price) lets the gateway's order-value check skip its own LTP call:
   * Kite allows one quote call a second, so that lookup queued 1-2 s behind the engine's own quotes on every entry.
   */
  private async placeOrder(state: EngineState, params: OrderParams, estimatedPrice?: number): Promise<string> {
    const placed = await this.orderGateway.place(state.userId, state.brokerAccountId, params, {
      strategyId: state.strategyId,
      executionId: state.executionId,
      estimatedPrice,
    });
    return placed.orderId;
  }

  // ── Lifecycle ──────────────────────────────────────────────────────────────

  async start(strategyId: string): Promise<{ executionId: string }> {
    if (this.running.has(strategyId)) return { executionId: this.running.get(strategyId)!.executionId };

    const strategy = await this.prisma.strategy.findUnique({ where: { id: strategyId }, include: { brokerAccount: true } });
    if (!strategy) throw new Error('Strategy not found');
    const config = this.resolveConfig(JSON.parse(strategy.config || '{}'));

    const resumedLogs = await loadResumableLogs(this.prisma, strategyId);
    await this.prisma.strategyExecution.updateMany({
      where: { strategyId, status: 'RUNNING' },
      data: { status: 'STOPPED', stoppedAt: new Date() },
    });
    const execution = await this.prisma.strategyExecution.create({ data: { strategyId, status: 'RUNNING' } });
    await this.prisma.strategy.update({ where: { id: strategyId }, data: { isActive: true } });

    const state: EngineState = {
      strategyId,
      executionId: execution.id,
      userId: strategy.userId,
      brokerAccountId: strategy.brokerAccountId!,
      isPaperTrade: strategy.isPaperTrade,
      config,
      baselines: null,
      baselineLoading: false,
      candidates: null,
      candidatesTriedAt: 0,
      tradedSymbols: new Set(),
      positions: [],
      enteringSymbol: null,
      uncertainEntry: null,
      alertedKeys: new Set(),
      tickErrors: 0,
      busySince: 0,
      tradesToday: 0,
      sideTrades: { LONG: 0, SHORT: 0 },
      reentry: null,
      reentriesToday: 0,
      run: config.runShort ? { done: false, checkedThrough: 0, hist: new Map(), loggedWaiting: false } : null,
      orbWatch: config.orbFallback ? { active: false, done: false, candidates: [], loggedStart: false } : null,
      rangeWatch: config.rangeFallback ? { active: false, done: false, checkedThrough: 0, loggedStart: false } : null,
      runTradesToday: 0,
      runBooked: 0,
      winsToday: 0,
      lossesToday: 0,
      realizedTodayRs: 0,
      logs: resumedLogs,
      busy: false,
      stopping: false,
      completeReason: null,
      client: null,
      clientCheckedAt: 0,
      subscribed: new Set(),
      lastPnlLog: 0,
      loggedNoSession: false,
      margins: new Map(),
      marginCheck: null,
      surveillance: null,
      survLogged: false,
      loggedCutoff: false,
      oi: config.setup === 'OI'
        ? { picks: null, signalDay: null, triedAt: 0, loggedWait: false, orderId: null, pick: null, symbol: null, limit: 0, qty: 0, tick: 0.05, lastCheck: 0, resolved: false, doneReason: null }
        : null,
      oiLive: config.setup === 'OI_LIVE' ? { lastMinute: -1, logged: new Set(), loggedNoBoard: false, loggedBase: false, loggedStart: false } : null,
    };
    this.running.set(strategyId, state);
    if (!state.isPaperTrade) {
      registerSymbolHolder(strategyId, state.brokerAccountId, strategy.name || 'Stocks in Play', (sym) =>
        state.enteringSymbol === sym || (!!state.uncertainEntry && normalizeSymbol(state.uncertainEntry.symbol) === sym) || state.positions.some((p) => normalizeSymbol(p.symbol) === sym));
    }

    const mode = state.isPaperTrade ? 'PAPER TRADING' : 'LIVE TRADING';
    void this.surveillanceFor(state, 15_000);
    const sides = [config.allowShorts ? 'shorts' : null, config.allowLongs ? 'longs' : null].filter(Boolean).join(' + ');
    const riskDesc = config.riskPct > 0
      ? `${config.riskPct}% of free funds (fallback ₹${config.stopLossRs}${config.maxRiskRs > 0 ? `, cap ₹${config.maxRiskRs}` : ''})`
      : `₹${config.stopLossRs}`;
    if (resumedLogs.length > 0) {
      this.log(state, `🔁 Engine reconnected — resuming console from the interrupted session (${mode})`);
    } else if (config.setup === 'OI') {
      this.log(state, `▶ OI short build-up (pre-open) started | ${mode}`);
      this.log(state, `⚙ From NSE's end-of-day files: the stock that fell >= 3% yesterday while its futures open interest rose the most (5–80%, not an expiry day, >= ₹25 Cr traded) | SHORT in the 09:00–09:07 pre-open auction with a SELL LIMIT ${OI_LIMIT_BELOW_CLOSE * 100}% under yesterday's close (fills at the 09:15 opening price; no fill on a bigger gap down = no trade) | Stop ${config.stopPct}% | Target ${config.targetR > 0 ? `${config.targetR}R (${(config.stopPct * config.targetR).toFixed(2)}%)` : 'none'} | Broker SL from 09:15 | Max loss/trade ${riskDesc} | 1 trade/day | Square-off 15:05`);
    } else if (config.setup === 'OI_LIVE') {
      const stopDesc = config.stopAtrMult > 0
        ? `max(${config.stopAtrMult}x ATR%, ${FADE_FIRST_RANGE_SL_MULT}x 1st-bar range) (${config.stopMinPct}%–${config.stopMaxPct}%)`
        : `${config.stopPct}%`;
      const gates = [
        config.requireVwap ? 'VWAP side' : null,
        config.requireVwap ? `pace >= ${OI_LIVE_MIN_PACE}x` : null,
        config.minAtrPct > 0 ? `ATR >= ${config.minAtrPct}%` : null,
      ].filter(Boolean).join(', ');
      this.log(state, `▶ OI build-up live (${sides}) started | ${mode}`);
      this.log(state, `⚙ Every minute ${hhmmText(OI_LIVE_FIRST_HHMM)}–${hhmmText(OI_LIVE_LAST_HHMM)} from the live OI board (every F&O stock): ${config.allowShorts ? `SHORT when price <= -${OI_LIVE_MIN_PRICE_PCT}% vs prev close and futures OI >= +${OI_LIVE_MIN_OI_PCT}%` : ''}${config.allowShorts && config.allowLongs ? ' | ' : ''}${config.allowLongs ? `BUY when price >= +${OI_LIVE_MIN_PRICE_PCT}% and futures OI >= +${OI_LIVE_MIN_OI_PCT}%` : ''}${gates ? ` | Filters: ${gates}` : ''} | The first stock to qualify takes the day (biggest OI rise if several in one minute); stocks at their price band are skipped | Stop ${stopDesc} at Zerodha | Target ${config.targetR > 0 ? `${config.targetR}R` : 'none'}${config.breakevenAtR > 0 ? ` | BE +${config.breakevenLockR}R @ +${config.breakevenAtR}R` : ''} | Max loss/trade ${riskDesc} | 1 trade/day, Zerodha's leverage per stock (fallback ${config.leverage}x) on free Zerodha funds | Square-off 15:05`);
    } else if (config.setup === 'FADE') {
      const stopDesc = config.stopAtrMult > 0
        ? `max(${config.stopAtrMult}x ATR%, ${FADE_FIRST_RANGE_SL_MULT}x 1st-bar range) (${config.stopMinPct}%–${config.stopMaxPct}%)`
        : `${config.stopPct}%`;
      const targetDesc = config.targetR > 0
        ? (config.stopAtrMult > 0 ? `${config.targetR}R` : `${config.targetR}R (${(config.stopPct * config.targetR).toFixed(2)}%)`)
        : 'none';
      const rawSteps = [...FADE_PROFIT_LOCK_STEPS, ...(config.targetR === 0 || config.targetR > 3.2 ? [FADE_EXTENDED_LOCK_STEP] : [])];
      const lockList = rawSteps.map(([at, lk]) => `+${lk}R at +${at}R`).join(', ');
      const profitLockDesc = !config.profitLock
        ? ''
        : config.targetR === 0
          ? ` | Profit lock: ${lockList}, then +1R trail each +1R (+2.4R at +3.5R, ...)`
          : ` | Profit lock: ${lockList}`;
      this.log(state, `▶ In-play Fade (${config.allowLongs ? 'short + long' : 'short'}) started | ${mode}`);
      const fadeFilters = [
        `RVOL >= ${config.minRvol}x`,
        `1st bar >= ₹${FADE_MIN_FIRST_BAR_VALUE_CR} Cr & >= ${FADE_MIN_FIRST_BAR_RANGE_PCT}%`,
        config.minAtrPct > 0 ? `ATR >= ${config.minAtrPct}%` : null,
        config.maxGapPct > 0 ? `gap <= ${config.maxGapPct}%` : null,
      ].filter(Boolean).join(', ');
      this.log(state, `⚙ At 09:20: stocks that opened ABOVE yesterday's close (${fadeFilters}; NIFTY 500 + F&O, price >= ₹${config.minPrice}, avg daily value >= ₹${config.minAvgValueCr} Cr) | SHORT on the first 5m close from 09:20 to ${hhmmText(FADE_LAST_CANDLE_HHMM + 5)} where MFI, Stochastic or CMF turns down from overbought (if > ${FADE_SHORT_MAX_DROP_FROM_HIGH_PCT}% off day's high or MFI < 80 & above VWAP, wait for a red 5m close below VWAP and prior bar low up to ${hhmmText(FADE_SHORT_DELAY_LAST_CANDLE_HHMM + 5)}) | Stop ${stopDesc}${config.wickStopMaxPct > 0 ? `, or just past the day's high (long: low) when that is further away but within ${config.wickStopMaxPct}% (fewer shares, same max loss)` : ''} | Target ${targetDesc} | Stop to ${config.breakevenLockR > 0 ? `entry +${config.breakevenLockR}R` : 'entry'} at ${config.breakevenAtR > 0 ? `+${config.breakevenAtR}R` : 'never'}${profitLockDesc}${config.fadeReentries > 0 ? ` | Re-entry: after a stop-out, the same stock again on a 5m close back below VWAP (long: above) until 11:30, up to ${config.fadeReentries}x a day` : ''}${config.skipNearPdlR > 0 ? ` | Skip when yesterday's low is less than ${config.skipNearPdlR}R below the price` : ''} | Max loss/trade ${riskDesc} | ${config.maxPositions} trade(s)/day, Zerodha's leverage per stock (fallback ${config.leverage}x) on the free Zerodha funds | Square-off 15:05`);
      if (config.orbFallback) {
        this.log(state, `⚙ Fallback (when Fade finishes with 0 trades today): ORB Short — red 1st 5m candle low breakdown (RVOL >= ${ORB_FB_MIN_RVOL}x, ATR >= ${ORB_FB_MIN_ATR_PCT}%) until ${hhmmText(ORB_FB_LAST_HHMM)} IST | Stop ${stopDesc} | Target ${targetDesc} | Same BE lock & 15:05 exit (max ${config.maxPositions} trade/day).`);
      } else if (config.rangeFallback) {
        this.log(state, `⚙ Fallback (when Fade finishes with 0 trades today): short tight 5-day range breakdowns (5D range <= ${RANGE_FB_MAX_RANGE_PCT}%, ATR >= ${RANGE_FB_MIN_ATR_PCT}%, red 5m close < 5D low, >= ${RANGE_FB_MIN_DROP_FROM_PREV_CLOSE_PCT}% below prev close & < VWAP, vol pace >= ${RANGE_FB_MIN_VOL_PACE}x, up to ${hhmmText(RANGE_FB_LAST_CANDLE_HHMM + 5)} close) | Stop ${stopDesc} | Same BE lock & 15:05 exit (max ${config.maxPositions} trade/day).`);
      } else if (config.pickerFallback) {
        this.log(state, `⚙ No candidate at 09:20 → your Intraday Stock Picker (EMA-VWAP) runs for the rest of the day instead (still 1 trade/day: the fade has none that day)`);
      }
      if (config.allowLongs) this.log(state, `⚙ Longs: gap-down stocks (RVOL >= ${FADE_LONG_MIN_RVOL}x) | on an oversold turn-up (MFI, Stochastic or CMF) from 09:20 to ${hhmmText(FADE_LAST_CANDLE_HHMM + 5)}, BUY only when 1st-candle high > VWAP and price breaks above it within 30 min | same stop, target and stop ladder | ${config.maxPositions} trade(s) a day over both sides`);
      if (config.runShort) this.log(state, `⚙ Run-up short add-on: any liquid stock up >= ${RUN_MIN_UP_PCT}% from today's open with >= ${RUN_MIN_VOL_X}x its usual volume so far | SHORT on the same overbought rollover on a 5m close from 09:30 to 10:15 | same stop, target and stop ladder | ${RUN_MAX_TRADES} extra trade a day, on top of the fade's ${config.maxPositions}`);
    } else if (config.setup === 'TREND') {
      this.log(state, `▶ 15/40 EMA trend (${sides}) started | ${mode}`);
      this.log(state, `⚙ At 09:20: watch the ${config.watchCount} stock(s) with the highest first 5m candle volume vs usual (NIFTY 500 + F&O, price >= ₹${config.minPrice}, avg daily value >= ₹${config.minAvgValueCr} Cr) | Each side's first 15/40 EMA crossover on the 5m closes 09:25–14:30: BUY when the 15-EMA crosses above the 40-EMA with the close above VWAP, SHORT when it crosses below with the close below VWAP${config.withGapOnly ? ' | Only with the gap: a gap-up stock is never shorted, a gap-down stock never bought' : ''} | Stop at the day low/high | Exit when the 15-EMA crosses back, else 15:05 | Max loss/trade ${riskDesc} | ${config.maxPositions} trade(s)/day, Zerodha's leverage per stock (fallback ${config.leverage}x) on the free Zerodha funds`);
    } else {
      const stopDesc = config.stopAtrMult > 0
        ? `max(${config.stopAtrMult}x ATR%, ${FADE_FIRST_RANGE_SL_MULT}x 1st-bar range) (${config.stopMinPct}%–${config.stopMaxPct}%)`
        : `${config.stopAtrFraction} x 14-day ATR`;
      const gates = [
        config.minAtrPct > 0 ? `ATR >= ${config.minAtrPct}%` : null,
        config.requireVwap ? 'VWAP side' : null,
        config.oiBoost ? 'OI buildup priority' : null,
      ].filter(Boolean).join(', ');
      this.log(state, `▶ Stocks-in-Play ORB started | ${mode}`);
      this.log(state, `⚙ At 09:20: stocks whose first 5m candle traded >= ${config.minRvol}x their usual volume (NIFTY 500 + F&O, price >= ₹${config.minPrice}, avg daily value >= ₹${config.minAvgValueCr} Cr${gates ? `, ${gates}` : ''}) | Trading ${sides} on the break of that candle | Stop ${stopDesc}${config.targetR > 0 ? ` | Target ${config.targetR}R` : ''}${config.breakevenAtR > 0 ? ` | BE +${config.breakevenLockR}R @ +${config.breakevenAtR}R` : ''} | Max loss/trade ${riskDesc} | Up to ${config.maxPositions} positions (= trades/day), Zerodha's leverage per stock (fallback ${config.leverage}x) on the free Zerodha funds | Entries until ${config.entryCutoffTime}, square-off 15:05`);
    }

    // Today's trades come from the broker's order book (live) or saved paper orders, so a restart cannot trade past the cap.
    const day = await recoverTodaysTrades({ prisma: this.prisma, factory: this.factory, strategyId, isPaper: !!strategy.isPaperTrade, brokerAccount: strategy.brokerAccount });
    state.tradesToday = day.trades;
    state.winsToday = day.wins;
    state.lossesToday = day.losses;
    state.realizedTodayRs = day.realizedPnlRs;
    if (day.trades > 0) {
      this.log(state, `📊 [STATE RECOVERY] Today so far: ${day.trades}/${config.maxPositions} trades | ${day.wins} wins | ${day.losses} losses | Realized P&L: ₹${day.realizedPnlRs.toFixed(2)} [${day.source === 'BROKER' ? 'Zerodha order book' : 'saved orders'}]`);
    }
    // A stock already ordered today is never entered again. Its first order that may have filled (the entry) gives the
    // side for the per-side cap; a rejected or unfilled-cancelled entry is not a trade and must not use up the side.
    const todays: any[] = await this.prisma.order.findMany({
      where: { ...strategyOrderWhere(strategyId), createdAt: { gte: istDayStart() }, isPaperTrade: state.isPaperTrade },
      select: { symbol: true, side: true, status: true, filledQty: true },
      orderBy: { createdAt: 'asc' },
    }).catch(() => []);
    const sideCounted = new Set<string>();
    for (const o of todays) {
      state.tradedSymbols.add(o.symbol);
      if (sideCounted.has(o.symbol) || !mayHaveFilled(o.status, Number(o.filledQty) || 0)) continue;
      sideCounted.add(o.symbol);
      state.sideTrades[o.side === 'BUY' ? 'LONG' : 'SHORT']++;
    }
    // Run-up add-on orders sent earlier today (saved when sent): they use up the add-on's trade, and the ones that may
    // have filled are not counted against the fade's own cap.
    const runSymbols = config.setup === 'FADE' ? this.readRunSymbols(strategyId) : new Set<string>();
    state.runTradesToday = Array.from(runSymbols).filter((s) => state.tradedSymbols.has(s)).length;
    state.runBooked = Array.from(runSymbols).filter((s) => sideCounted.has(s)).length;

    await this.recoverOpenPositions(state, strategy.brokerAccount);
    for (const p of state.positions) if (runSymbols.has(p.symbol)) p.run = true;
    if (state.positions.length > state.tradesToday) state.tradesToday = state.positions.length;
    if (state.oi) await this.recoverOiOrder(state);

    if (state.positions.length === 0 && this.fadeTrades(state) >= config.maxPositions && !this.runOpen(state, new Date())) {
      await this.stopWithStatus(strategyId, 'COMPLETED', `⛔ Max ${config.maxPositions} trades already taken today. Strategy completed.`);
      return { executionId: execution.id };
    }

    state.tickerUnsubscribe = this.tickerService.registerListener((ticks) => this.onTicks(state, ticks));
    await this.persistLogs(state);

    const timer = setInterval(() => this.tick(strategyId).catch((e) => this.logger.error(e)), 2_000);
    this.timers.set(strategyId, timer);
    this.tick(strategyId).catch((e) => this.logger.error(e));
    return { executionId: execution.id };
  }

  private resolveConfig(raw: Partial<StocksInPlayConfig> & Record<string, any>): ResolvedConfig {
    const stopLossRs = Number(raw.stopLossRs);
    if (!(stopLossRs > 0)) throw new Error('Stocks-in-Play needs a max loss per trade (stopLossRs) above ₹0 to size positions.');
    const num = (v: any, d: number) => (Number(v) > 0 ? Number(v) : d);
    // 0 is a real setting (off) for the target and the breakeven step; only a missing/invalid value takes the default.
    const numOrZero = (v: any, d: number) => (v === undefined || v === null || v === '' || !(Number(v) >= 0) ? d : Number(v));
    const setup: Setup = raw.setup === 'FADE' ? 'FADE' : raw.setup === 'TREND' ? 'TREND' : raw.setup === 'OI' ? 'OI' : raw.setup === 'OI_LIVE' ? 'OI_LIVE' : 'ORB';
    const fade = setup === 'FADE';
    const trend = setup === 'TREND';
    const oi = setup === 'OI';
    const oiLive = setup === 'OI_LIVE';
    const orb = setup === 'ORB';
    // The fade always shorts; its long mirror only with fadeLongs (and only on a break of the first-candle high).
    // TREND and OI_LIVE trade both sides unless one is switched off. OI is short only.
    const allowShorts = fade || oi ? true : raw.allowShorts !== false;
    const allowLongs = oi ? false : fade ? raw.fadeLongs !== false : trend || oiLive ? raw.allowLongs !== false : raw.allowLongs === true;
    if (!allowShorts && !allowLongs) throw new Error('Stocks-in-Play: enable shorts, longs or both.');
    // FADE with longs and TREND: maxPositions is the day's trade cap over both sides (each side may take all of it).
    // OI and OI_LIVE: 1 trade a day.
    const perSideTrades = oi || oiLive ? 1 : Math.min(5, Math.floor(num(raw.maxPositions, fade || trend ? 1 : 2)));
    // FADE (Best Combo): BE@1.0R (+0.2R lock) + 3.5R target + [1.5->0.4, 1.8->0.7, 2.5->1.4, 3.2->2.1], ATR>=1.8%, Gap<=8%, gated longs + ORB Short fallback.
    // OI_LIVE & ORB: no breakeven step and no target by default unless opted in (preserves legacy ORB & OI_LIVE behavior).
    const breakevenAtR = Math.min(20, numOrZero(raw.breakevenAtR, oiLive || orb ? 0 : 1));
    const stopMinPct = Math.min(5, Math.max(0.3, num(raw.stopMinPct, 1.0)));
    const stopMaxPct = Math.min(6, Math.max(stopMinPct, num(raw.stopMaxPct, 2.5)));
    const requireVwap = oiLive ? raw.requireVwap !== false : orb ? raw.requireVwap === true : false;
    const pickerFallback = fade && raw.pickerFallback !== false;
    const rangeFallback = fade && raw.rangeFallback === true && pickerFallback;
    const orbFallback = fade && !rangeFallback && raw.orbFallback !== false && pickerFallback;
    return {
      setup,
      stopPct: Math.min(5, Math.max(0.3, num(raw.stopPct, oi ? 1 : oiLive ? 1.8 : 1.2))),
      stopAtrMult: (fade || orb || oiLive) ? Math.min(2, numOrZero(raw.stopAtrMult, 0)) : 0,
      stopMinPct,
      stopMaxPct,
      maxGapPct: fade ? Math.min(50, numOrZero(raw.maxGapPct, FADE_DEFAULT_MAX_GAP_PCT)) : 0,
      targetR: Math.min(20, numOrZero(raw.targetR, fade ? 3.5 : oiLive || orb ? 0 : 3)),
      breakevenAtR,
      breakevenLockR: Math.min(numOrZero(raw.breakevenLockR, 0.2), breakevenAtR * 0.8),
      skipNearPdlR: Math.min(10, numOrZero(raw.skipNearPdlR, 0)),
      profitLock: oiLive || orb ? raw.profitLock === true : raw.profitLock !== false,
      fadeReentries: fade ? Math.min(FADE_MAX_REENTRIES, Math.floor(numOrZero(raw.fadeReentries, 0))) : 0,
      wickStopMaxPct: fade ? Math.min(6, numOrZero(raw.wickStopMaxPct, 0)) : 0,
      pickerFallback,
      orbFallback,
      rangeFallback,
      runShort: fade && raw.runShort === true,
      stopLossRs,
      riskPct: Math.min(10, numOrZero(raw.riskPct, 0)),
      maxRiskRs: numOrZero(raw.maxRiskRs, 0),
      maxPositions: perSideTrades,
      perSideTrades,
      minRvol: num(raw.minRvol, 10),
      stopAtrFraction: num(raw.stopAtrFraction, 0.2),
      minAvgValueCr: num(raw.minAvgValueCr, fade || trend ? 10 : 25),
      minPrice: num(raw.minPrice, 50),
      allowLongs,
      allowShorts,
      requireVwap,
      minAtrPct: Math.min(10, numOrZero(raw.minAtrPct, fade ? FADE_MIN_ATR_PCT : oiLive && requireVwap ? OI_LIVE_MIN_ATR_PCT : 0)),
      oiBoost: orb && raw.oiBoost === true,
      leverage: Math.min(5, num(raw.leverage, 4)),
      entryCutoffTime: /^\d{1,2}:\d{2}$/.test(raw.entryCutoffTime || '') ? raw.entryCutoffTime : DEFAULT_ENTRY_CUTOFF,
      watchCount: Math.min(10, Math.floor(num(raw.watchCount, 1))),
      withGapOnly: raw.withGapOnly !== false,
    };
  }

  private baselineForRecovery(state: EngineState, symbol: string): Baseline | null {
    const day = getIstDateStr(new Date());
    const cached = state.baselines?.get(symbol) ?? (this.sharedBaselines?.day === day ? this.sharedBaselines.data.get(symbol) : undefined);
    if (cached) return cached;
    try {
      const raw = JSON.parse(fs.readFileSync(this.baselineFile(day), 'utf8')) as Record<string, Baseline>;
      return raw[symbol] ?? null;
    } catch {
      return null;
    }
  }

  /** Re-adopts every stock position this strategy opened today (LIVE: broker, PAPER: saved orders). */
  private async recoverOpenPositions(state: EngineState, brokerAccount: any) {
    const adopted = new Set<string>();
    for (let i = 0; i < 6; i++) {
      let pos;
      try {
        pos = await findOpenPosition({
          prisma: this.prisma,
          factory: this.factory,
          strategyId: state.strategyId,
          executionId: state.executionId,
          isPaper: state.isPaperTrade,
          brokerAccount,
          accept: (sym) => !adopted.has(sym) && /^[A-Z0-9&-]+$/.test(sym) && !/(CE|PE|FUT)$/.test(sym),
        });
      } catch (err: any) {
        if (err instanceof PositionUnknownError) {
          await this.stopWithStatus(state.strategyId, 'STOPPED', `🛑 Start aborted: ${err.message}`);
          throw err;
        }
        this.logger.warn(`Position recovery failed for ${state.strategyId}: ${err?.message}`);
        return;
      }
      if (!pos) return;
      adopted.add(pos.symbol);
      const tick = 0.05;
      const sign = pos.side === 'LONG' ? -1 : 1;
      // Without a saved SL, cap the loss at the configured max loss for the quantity held.
      const sl = pos.slPrice && pos.slPrice > 0 ? pos.slPrice : roundTo(pos.avgPrice + sign * state.config.stopLossRs / pos.qty, tick, pos.side === 'LONG' ? 'down' : 'up');
      // FADE, OI, OI_LIVE, and ATR-pct ORB: the target and breakeven come from the stop %, so they are rebuilt from the fill.
      const fade = state.config.setup === 'FADE';
      const atrPctStop = (fade || state.config.setup === 'ORB' || state.config.setup === 'OI_LIVE') && state.config.stopAtrMult > 0;
      const pctStop = fade || state.config.setup === 'OI' || state.config.setup === 'OI_LIVE' || atrPctStop;
      const baseline = atrPctStop ? this.baselineForRecovery(state, pos.symbol) : null;
      const pctDist = atrPctStop && !baseline && pos.slPrice && pos.slPrice > 0 && (sl - pos.avgPrice) * sign > 0
        ? Math.abs(pos.avgPrice - sl)
        : (pos.avgPrice * (atrPctStop ? fadeStopPct(state.config, baseline, baseline?.first) : state.config.stopPct)) / 100;
      // FADE wick stop: a saved stop still on the loss side and wider than the % stop is the original stop, so it is 1R. Once a profit lock has moved it, the original distance is not known and the % distance is used (later lock steps then come sooner).
      const wickDist = fade && state.config.wickStopMaxPct > 0 && (sl - pos.avgPrice) * sign > pctDist ? Math.abs(pos.avgPrice - sl) : null;
      const stopDist = wickDist !== null ? wickDist : pctStop ? pctDist : Math.abs(pos.avgPrice - sl);
      // `sign` points at the stop side, so the target is the other way.
      const target = (pctStop || (state.config.setup === 'ORB' && state.config.targetR > 0)) && state.config.targetR > 0
        ? roundTo(pos.avgPrice - sign * state.config.targetR * stopDist, tick, pos.side === 'LONG' ? 'down' : 'up')
        : null;
      const probe = { side: pos.side, entryPrice: pos.avgPrice, stopDist } as OpenPosition;
      const lockedR = this.lockSteps(state.config).length > 0 ? this.lockedROf(probe, sl) : null;
      const beDone = this.lockSteps(state.config).every(([, lk]) => lockedR !== null && lk <= lockedR + 1e-6);
      state.positions.push({
        symbol: pos.symbol, side: pos.side, entryPrice: pos.avgPrice, qty: pos.qty, sl, target, stopDist, beDone, lastBeAttempt: 0, lockedR, bestR: lockedR ?? 0, tick, rvol: null,
        slOrderId: pos.slOrderId, openedAt: Date.now(), ltp: null, ltpAt: 0, slBreachAt: null, retryExit: null, lastExitAttempt: 0, lastOrdersCheck: 0, lastBrokerPosCheck: 0,
        candles: null, trendCheckedThrough: 0, trendFetchAt: 0,
      });
      state.tradedSymbols.add(pos.symbol);
      this.log(state, `🔄 [${pos.isPaper ? 'PAPER' : 'LIVE'} RECOVERY] Re-adopted ${pos.side} ${pos.symbol}: ${pos.qty} qty @ ₹${pos.avgPrice.toFixed(2)} | SL ₹${sl.toFixed(2)}${pos.slPrice ? '' : ' (no saved SL — set from the max loss)'}${target !== null ? ` | Target ₹${target.toFixed(2)}` : ''}${pos.slOrderId ? ` [Order ${pos.slOrderId}]` : ''}`);
      const notice = protectionNotice(pos);
      if (notice) this.log(state, notice);
      const p = state.positions[state.positions.length - 1];
      try { await this.tickerService.subscribeSymbol(state.brokerAccountId, p.symbol); } catch { /* REST prices cover it */ }
      // Before 09:15 (OI pre-open fill) the exchange takes no stop orders: the OI tick arms it at the open.
      if (!state.isPaperTrade && brokerAccount?.accessToken && !pos.slOrderId && getIstHhmm(new Date()) >= MARKET_OPEN_HHMM) await this.armStopLoss(state, p);
    }
  }

  async stop(strategyId: string): Promise<void> {
    await this.stopWithStatus(strategyId, 'STOPPED', '⏹ Strategy stopped by user');
  }

  /** Safe shutdown: open positions are squared off first; one that cannot be confirmed keeps its broker SL. */
  private async stopWithStatus(strategyId: string, status: 'COMPLETED' | 'STOPPED', reason: string): Promise<void> {
    const state = this.running.get(strategyId);
    if (state) {
      state.stopping = true;
      const deadline = Date.now() + 20_000;
      while (state.busy && Date.now() < deadline) await sleep(250);
      state.busy = true;

      this.log(state, reason);
      if (state.uncertainEntry) {
        // One last look, so a position that did open is squared off below rather than left behind.
        const client = await this.getClient(state);
        if (client) await this.reconcileUncertainEntry(state, client, true).catch(() => undefined);
        if (state.uncertainEntry) this.alert(state, `🚨 Stopping with the entry in ${state.uncertainEntry.symbol} still unconfirmed. Check Kite for an open position or order.`);
      }
      if (state.positions.length > 0) {
        const client = await this.getClient(state);
        if (client || state.isPaperTrade) {
          this.log(state, `🧯 ${state.positions.length} position(s) still open on shutdown — squaring off before stopping.`);
          for (const p of [...state.positions]) {
            try {
              await this.exitPosition(state, client, p, 'MANUAL', p.ltp ?? p.entryPrice);
            } catch (e: any) {
              this.log(state, `❌ Shutdown square-off of ${p.symbol} failed: ${e?.message || e}`);
            }
          }
        }
        for (const p of state.positions) {
          this.alert(state, `🚨 POSITION NOT CONFIRMED FLAT (${p.symbol}). The broker stop-loss order is left ACTIVE. Verify and close it in Kite.`);
        }
      }

      state.tickerUnsubscribe?.();
      clearInterval(this.timers.get(strategyId));
      this.timers.delete(strategyId);
      this.running.delete(strategyId);
      // A position left unconfirmed keeps its stock off-limits to the other engines until the next start.
      if (state.positions.length === 0 && !state.uncertainEntry) unregisterSymbolHolder(strategyId);
      state.busy = false;

      await this.prisma.strategyExecution.update({
        where: { id: state.executionId },
        data: { status, stoppedAt: new Date(), logs: JSON.stringify(state.logs.slice(-MAX_ENGINE_LOGS)) },
      }).catch(() => undefined);
      emitStrategyUpdate(strategyId, state.logs, () => this.snapshot(state));
    }
    // A day's normal end (COMPLETED) keeps autoStart so the strategy runs again next session; any stop clears it.
    const data = status === 'COMPLETED' ? { isActive: false } : { isActive: false, autoStart: false };
    await this.prisma.strategy.update({ where: { id: strategyId }, data }).catch(() => undefined);
  }

  isRunning(strategyId: string): boolean {
    return this.running.has(strategyId);
  }

  getLogs(strategyId: string): string[] {
    return this.running.get(strategyId)?.logs || [];
  }

  getState(strategyId: string) {
    const s = this.running.get(strategyId);
    return s ? this.snapshot(s) : null;
  }

  private snapshot(s: EngineState) {
    const pnlOf = (p: OpenPosition) => ((p.ltp ?? p.entryPrice) - p.entryPrice) * p.qty * (p.side === 'LONG' ? 1 : -1);
    const positions = s.positions.map((p) => ({
      symbol: p.symbol, side: p.side, entryPrice: p.entryPrice, qty: p.qty, stopLossPrice: p.sl, targetPrice: p.target, currentLtp: p.ltp, pnlRs: pnlOf(p), rvol: p.rvol,
    }));
    const first = s.positions[0];
    return {
      // First position at the top level, for the shared single-position cards.
      entryTriggered: first ? first.side : null,
      activeSymbol: first?.symbol ?? null,
      entryPrice: first?.entryPrice ?? null,
      currentLtp: first?.ltp ?? null,
      stopLossPrice: first?.sl ?? null,
      targetPrice: first?.target ?? null,
      qty: first?.qty ?? 0,
      pnlRs: s.positions.reduce((a, p) => a + pnlOf(p), 0),
      positions,
      candidates: (s.candidates || []).map((c) => ({ symbol: c.symbol, side: c.side, level: c.level, rvol: Number(c.rvol.toFixed(1)), ltp: c.ltp, done: c.done })),
      baselineReady: !!s.baselines,
      tradesToday: s.tradesToday,
      winningTradesToday: s.winsToday,
      losingTradesToday: s.lossesToday,
      realizedTodayRs: s.realizedTodayRs,
      isPaperTrade: s.isPaperTrade,
    };
  }

  async squareOff(strategyId: string): Promise<{ success: boolean; message: string }> {
    const state = this.running.get(strategyId);
    if (!state) return { success: false, message: 'Strategy is not running' };
    const deadline = Date.now() + 15_000;
    while ((state.busy || state.posBusy) && Date.now() < deadline) await sleep(200);
    if (state.busy || state.posBusy) return { success: false, message: 'Engine busy, try again in a moment' };
    if (state.positions.length === 0) return { success: false, message: 'No open position to square off' };

    state.busy = true;
    state.posBusy = true;
    try {
      const client = await this.getClient(state);
      this.log(state, `⚡ Manual square-off requested for ${state.positions.map((p) => p.symbol).join(', ')}`);
      for (const p of [...state.positions]) await this.exitPosition(state, client, p, 'MANUAL', p.ltp ?? p.entryPrice);
      return state.positions.length > 0
        ? { success: false, message: 'Exit not confirmed for every position — check the console and Kite' }
        : { success: true, message: 'Squared off all positions' };
    } finally {
      state.posBusy = false;
      state.busy = false;
      await this.persistLogs(state);
    }
  }

  // ── Main loop ──────────────────────────────────────────────────────────────

  private async tick(strategyId: string) {
    const state = this.running.get(strategyId);
    if (!state || state.stopping) return;
    if (state.busy) {
      // The 2 s timer finds the previous tick still running: one that hangs this long leaves positions unwatched.
      if (Date.now() - state.busySince > TICK_STUCK_ALERT_MS) {
        this.alertKey(state, 'stuck', `🚨 The engine has been stuck on one step for over ${Math.round(TICK_STUCK_ALERT_MS / 1000)} s. Open positions keep their broker stop; check the console.`);
      }
      return;
    }
    state.busy = true;
    state.busySince = Date.now();
    try {
      const now = new Date();
      const hhmm = getIstHhmm(now);

      const client = await this.getClient(state);
      if (!client) {
        if (!state.loggedNoSession) {
          state.loggedNoSession = true;
          this.log(state, `⚠ No Zerodha session for this account — waiting for login.`);
        }
        // Close to the open (or with a position open) a missing login costs the day's trade: tell the user.
        // OI sends its order from 09:00, so it is warned before that.
        const alertFrom = state.oi ? OI_ORDER_START_HHMM - 2 : NO_LOGIN_ALERT_HHMM;
        if (!state.isPaperTrade && (hhmm >= alertFrom || state.positions.length > 0) && hhmm < SQUARE_OFF_HHMM) {
          this.alertKey(state, 'no-session', `🚨 Not logged in to Zerodha${state.positions.length > 0 ? ` with ${state.positions.length} position(s) open (their broker stops stay at Zerodha)` : ''}. The engine cannot trade until you log in.`);
        }
        return;
      }
      this.clearAlertKey(state, 'no-session', `✅ Zerodha login is back; the engine is trading again.`);

      await this.reconcileUncertainEntry(state, client);

      if (state.oi) {
        // OI needs no volume baselines: it trades yesterday's NSE files in the pre-open auction (09:00-09:07).
        await this.tickOi(state, client, now);
        if (hhmm < MARKET_OPEN_HHMM) {
          await this.persistLogs(state);
          return;
        }
      } else if (!state.baselines && !state.baselineLoading) this.loadBaselines(state, client);
      if (hhmm < MARKET_OPEN_HHMM) return;

      await this.refreshPrices(state, client, now);
      if (state.positions.length > 0) await this.runManagePositions(state, client, now);

      // TREND exits on 5m closes (the 15-EMA crossing back), checked before any new entry (serialized with posBusy).
      if (state.config.setup === 'TREND' && state.positions.length > 0 && !state.posBusy) {
        state.posBusy = true;
        try {
          await this.checkTrendExits(state, client, new Date());
        } finally {
          state.posBusy = false;
        }
      }

      // No early `return` below: the completion check after the try block must still run.
      const fade = state.config.setup === 'FADE';
      const trend = state.config.setup === 'TREND';
      const sessionOver = hhmm >= SQUARE_OFF_HHMM;
      // FADE run-up short add-on: its own 09:30..10:15 closes, whether or not the fade has candidates or a trade.
      if (fade && state.run && !state.run.done && state.baselines && !sessionOver) await this.checkRunSignals(state, client, new Date());
      if (fade && state.orbWatch?.active && !state.orbWatch.done && state.baselines && !sessionOver) {
        await this.checkOrbFallbackBreaks(state, client, new Date());
      }
      if (fade && state.rangeWatch?.active && !state.rangeWatch.done && state.baselines && !sessionOver) {
        await this.checkRangeFallbackSignals(state, client, new Date());
      }
      // FADE only signals on the 09:20..11:00 closes, TREND on 09:25..14:30; started (or still without candidates) after that, nothing is left today.
      const windowOver = !state.candidates && ((fade && hhmm >= FADE_LAST_CANDLE_HHMM + 7) || (trend && hhmm >= TREND_LAST_CANDLE_HHMM + 7));
      if (sessionOver) {
        if (state.positions.length === 0) state.completeReason = `🏁 Session over (15:05). Strategy completed for today.`;
      } else if (windowOver) {
        if (state.positions.length === 0 && !state.completeReason) {
          if (fade && state.config.orbFallback && state.orbWatch && !state.orbWatch.done && state.baselines && state.orbWatch.candidates.length === 0) {
            await this.buildOrbFallbackPool(state, client, now);
          }
          this.finishOrActivateRangeFallback(
            state,
            fade
              ? `🏁 The fade window (09:20–${hhmmText(FADE_LAST_CANDLE_HHMM + 5)} closes) is over for today. Strategy completed.`
              : `🏁 The crossover window (09:25–14:30 closes) is over for today. Strategy completed.`,
            now,
          );
          if (fade && state.orbWatch?.active && !state.orbWatch.done && state.baselines) {
            await this.checkOrbFallbackBreaks(state, client, new Date());
          }
          if (fade && state.rangeWatch?.active && !state.rangeWatch.done && state.baselines) {
            await this.checkRangeFallbackSignals(state, client, new Date());
          }
        }
      } else if (state.oiLive) {
        // OI_LIVE: the OI board's minute readings; the baselines only give the tick size.
        if (state.baselines) await this.checkOiLiveSignals(state, client, new Date());
      } else if (state.baselines) {
        // FADE and TREND read the 09:15 candle's history at once, so give Kite a moment to finalise it.
        const firstCandleReady = !(fade || trend) || getIstHhmm(now) > FIRST_CANDLE_CLOSE_HHMM || now.getTime() % 60_000 >= FADE_SETTLE_MS;
        if (!state.candidates && hhmm >= FIRST_CANDLE_CLOSE_HHMM && firstCandleReady && now.getTime() - state.candidatesTriedAt >= 5000) {
          state.candidatesTriedAt = now.getTime();
          await this.buildCandidates(state, client, now);
        }
        if (state.candidates && !state.rangeWatch?.active && !state.orbWatch?.active) {
          if (fade) {
            await this.checkFadeSignals(state, client, new Date());
            if (state.config.allowLongs) await this.checkFadeLongBreaks(state, client, new Date());
            if (state.reentry) await this.checkFadeReentry(state, client, new Date());
          } else if (trend) await this.checkTrendSignals(state, client, new Date());
          else await this.checkEntries(state, client, now);
        }
      }
      this.tickSucceeded(state);
    } catch (err: any) {
      this.log(state, `❌ Tick error: ${err?.message || err}`);
      this.tickFailed(state, err);
    } finally {
      state.busy = false;
    }

    // An entry of unknown outcome may still be a live position, so the day does not end until it is resolved.
    // A fade re-entry watch keeps the day going too (it ends itself after the 11:30 close or at 15:05).
    if (state.reentry && getIstHhmm(new Date()) >= SQUARE_OFF_HHMM) state.reentry = null;
    // The run-up add-on watches until the 10:15 close even when the fade is done for the day.
    if (state.completeReason && state.positions.length === 0 && !state.uncertainEntry && !state.reentry && state.run && this.runOpen(state, new Date())) {
      if (!state.run.loggedWaiting) {
        state.run.loggedWaiting = true;
        this.log(state, `⏳ The fade is done for today; the run-up short add-on keeps watching until the 10:15 close.`);
      }
    } else if (state.completeReason && state.positions.length === 0 && !state.uncertainEntry && !state.reentry) {
      const reason = state.completeReason;
      state.completeReason = null;
      await this.stopWithStatus(strategyId, 'COMPLETED', reason);
      return;
    }
    await this.persistLogs(state);
  }

  /** Live ticks: record prices and react at once to entry levels and stop levels. */
  private onTicks(state: EngineState, ticks: Record<string, number>) {
    let touched = false;
    for (const c of state.candidates || []) {
      if (c.done) continue;
      const px = ticks[`NSE:${c.symbol}`] ?? ticks[c.symbol];
      if (px && px > 0) { notePrice(c, px); touched = true; }
    }
    if (state.orbWatch?.active && !state.orbWatch.done) {
      for (const c of state.orbWatch.candidates) {
        if (c.done) continue;
        const px = ticks[`NSE:${c.symbol}`] ?? ticks[c.symbol];
        if (px && px > 0) { notePrice(c, px); touched = true; }
      }
    }
    for (const p of state.positions) {
      const px = ticks[`NSE:${p.symbol}`] ?? ticks[p.symbol];
      // The best price is recorded on every tick, even while the engine is busy, so the stop ladder never misses a
      // brief move (4 Nov VIJAYA: a few seconds through the +1.5R level between checks, the lock never fired).
      if (px && px > 0) { p.ltp = px; p.ltpAt = Date.now(); this.trackBest(p, px); touched = true; }
    }
    if (!touched || state.stopping || !state.client) return;

    const now = new Date();
    // Target exits and profit-lock trailing run immediately on websocket ticks even while `tick()` holds `state.busy` polling histories.
    if (state.positions.length > 0 && !state.posBusy) {
      this.runManagePositions(state, state.client, now)
        .catch((e) => this.log(state, `❌ Realtime position check error: ${e?.message || e}`));
    }

    if (state.busy) return;
    state.busy = true;
    (async () => {
      // FADE shorts and TREND enter only on 5m closes (tick loop); armed FADE longs, ORB breaks, and ORB fallback react to every tick.
      if (getIstHhmm(now) < SQUARE_OFF_HHMM) {
        if (state.config.setup === 'FADE' && state.orbWatch?.active && !state.orbWatch.done) {
          await this.checkOrbFallbackBreaks(state, state.client, now);
        } else if (state.candidates) {
          if (state.config.setup === 'ORB') await this.checkEntries(state, state.client, now);
          else if (state.config.setup === 'FADE' && state.config.allowLongs) await this.checkFadeLongBreaks(state, state.client, now);
        }
      }
    })()
      .catch((e) => this.log(state, `❌ Realtime check error: ${e?.message || e}`))
      .finally(() => { state.busy = false; });
  }

  private async runManagePositions(state: EngineState, client: any, now: Date) {
    if (state.posBusy || state.stopping) return;
    state.posBusy = true;
    try {
      await this.managePositions(state, client, now);
    } finally {
      state.posBusy = false;
    }
  }

  private async getClient(state: EngineState): Promise<any | null> {
    if (state.client && Date.now() - state.clientCheckedAt < 60_000) return state.client;
    const account = await this.prisma.brokerAccount.findUnique({ where: { id: state.brokerAccountId } }).catch(() => null);
    state.clientCheckedAt = Date.now();
    state.client = account?.accessToken ? this.factory.createClient(account) : null;
    if (state.client) state.loggedNoSession = false;
    return state.client;
  }

  // ── Baselines (previous sessions) ──────────────────────────────────────────

  private baselineFile(day: string) {
    return path.join(process.cwd(), 'logs', 'stocks-in-play', `baseline-${day}.json`);
  }

  /** Starts (or joins) the day's baseline load; the state picks it up when it finishes. */
  private loadBaselines(state: EngineState, client: any) {
    const day = getIstDateStr(new Date());
    if (this.sharedBaselines?.day === day) {
      state.baselines = this.sharedBaselines.data;
      return;
    }
    state.baselineLoading = true;
    if (!this.baselinePromise) {
      this.baselinePromise = this.fetchBaselines(client, day, { log: (m) => this.log(state, m), alive: () => this.running.has(state.strategyId) })
        .finally(() => { this.baselinePromise = null; });
    }
    this.baselinePromise
      .then((data) => {
        if (data.size > 0) {
          this.sharedBaselines = { day, data };
          state.baselines = data;
          this.log(state, `✅ Volume baselines ready for ${data.size} liquid stocks.`);
        } else {
          this.log(state, `⚠ No volume baselines could be loaded — retrying.`);
        }
      })
      .catch((e) => this.log(state, `⚠ Baseline load failed: ${e?.message || e} — retrying.`))
      .finally(() => { state.baselineLoading = false; });
  }

  /**
   * Pre-market warm-up, called by the market scheduler from 08:30. The ~600 history calls take 3+ minutes at
   * Kite's shared 3/s rate, and half of the FADE backtest's trades come from the 09:20 close, so the baselines
   * must be ready before the 09:15 auto-start. Needs today's Kite session: without one it returns false and the
   * scheduler retries. A load with many failed stocks is not kept (also retried).
   */
  async prewarmBaselines(brokerAccount: any): Promise<boolean> {
    const day = getIstDateStr(new Date());
    if (this.sharedBaselines?.day === day) return true;
    if (this.baselinePromise || !brokerAccount?.accessToken) return false;
    const client = this.factory.createClient(brokerAccount);
    const kite = client['kite'] || client;
    try {
      await (kite.getProfile ? kite.getProfile() : client.getMargins());
    } catch {
      return false; // no valid session yet (not logged in today)
    }
    const stats = { failed: 0, total: 0 };
    const p = this.fetchBaselines(client, day, { log: (m) => this.logger.log(`[Baseline prewarm] ${m}`), alive: () => true, stats })
      .finally(() => { this.baselinePromise = null; });
    this.baselinePromise = p;
    const data = await p;
    if (data.size === 0 || stats.failed > stats.total * 0.1) {
      this.logger.warn(`[Baseline prewarm] Incomplete (${data.size} loaded, ${stats.failed}/${stats.total} failed) — will retry.`);
      return false;
    }
    this.sharedBaselines = { day, data };
    this.logger.log(`[Baseline prewarm] Volume baselines ready for ${data.size} stocks before the open.`);
    return true;
  }

  private async fetchBaselines(
    client: any,
    day: string,
    ctx: { log: (msg: string) => void; alive: () => boolean; stats?: { failed: number; total: number } },
  ): Promise<Map<string, Baseline>> {
    const file = this.baselineFile(day);
    try {
      const cached = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, Baseline>;
      const map = new Map(Object.entries(cached));
      const sample = map.values().next().value;
      if (map.size > 0 && typeof sample?.range5Low === 'number' && typeof sample?.avgDayVol === 'number') {
        ctx.log(`📦 Loaded today's volume baselines from cache (${map.size} stocks).`);
        // A cache written before 09:20 has no first candle; it is read from quotes at 09:20.
        return map;
      }
    } catch { /* no cache yet */ }

    const kite = client['kite'] || client;
    const nse = await getSharedInstruments(kite, 'NSE');
    const nfo = await getSharedInstruments(kite, 'NFO').catch(() => [] as any[]);
    const eq = new Map<string, any>();
    for (const i of nse) if ((i as any).instrument_type === 'EQ' && (i as any).exchange === 'NSE') eq.set((i as any).tradingsymbol, i);
    const universe = new Set<string>(NIFTY_500_UNIVERSE.filter((s) => eq.has(s)));
    for (const i of nfo) { const n = String((i as any).name || '').toUpperCase(); if (eq.has(n)) universe.add(n); }
    const symbols = Array.from(universe);
    ctx.log(`⏳ Loading volume baselines for ${symbols.length} stocks (NIFTY 500 + F&O, ~${Math.ceil(symbols.length / 3 / 60)} min at Kite's history rate)...`);

    const to = new Date();
    const from = new Date(`${day}T09:15:00.000+05:30`);
    from.setDate(from.getDate() - 24);
    const out = new Map<string, Baseline>();
    let failed = 0;
    for (let i = 0; i < symbols.length; i += 3) {
      if (!ctx.alive()) break;
      await Promise.all(symbols.slice(i, i + 3).map(async (sym) => {
        try {
          const raw: any[] = await client.getHistoricalData(sym, 'NSE', '5minute', from, to);
          const b = this.baselineFrom(raw, day, Number(eq.get(sym)?.tick_size) || 0.05);
          if (b) out.set(sym, b);
        } catch {
          failed++;
        }
      }));
    }
    if (failed > 0) ctx.log(`⚠ History unavailable for ${failed} stock(s); they are skipped today.`);
    if (ctx.stats) { ctx.stats.failed = failed; ctx.stats.total = symbols.length; }
    // A load with many failures (expired session, rate limits) is not cached, so the next load starts clean.
    if (out.size > 0 && failed <= symbols.length * 0.1) {
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const plain: Record<string, Baseline> = {};
        for (const [k, v] of out) { const { first, ...rest } = v; plain[k] = rest as Baseline; }
        fs.writeFileSync(file, JSON.stringify(plain));
      } catch { /* cache is optional */ }
    }
    return out;
  }

  /** Previous sessions' first-candle volume, 14-day ATR, traded value, and 5-day range / avg daily volume from 5m candles. */
  private baselineFrom(raw: any[], today: string, tick: number): Baseline | null {
    const days = new Map<string, { first: number | null; h: number; l: number; c: number; value: number; dayVol: number; f?: any; vols: number[] }>();
    for (const k of raw || []) {
      const d = new Date(k.date);
      const dayStr = getIstDateStr(d);
      const hhmm = getIstHhmm(d);
      if (hhmm < 9 * 60 + 15 || hhmm >= 15 * 60 + 30) continue;
      let r = days.get(dayStr);
      if (!r) { r = { first: null, h: -Infinity, l: Infinity, c: 0, value: 0, dayVol: 0, vols: new Array(RUN_CUM_CANDLES).fill(0) }; days.set(dayStr, r); }
      const o = Number(k.open), h = Number(k.high), l = Number(k.low), c = Number(k.close), v = Number(k.volume) || 0;
      if (hhmm === 9 * 60 + 15) { r.first = v; r.f = { o, h, l, c, v }; }
      const slot = (hhmm - (9 * 60 + 15)) / 5;
      if (Number.isInteger(slot) && slot < RUN_CUM_CANDLES) r.vols[slot] = v;
      r.h = Math.max(r.h, h); r.l = Math.min(r.l, l); r.c = c; r.value += c * v; r.dayVol += v;
    }
    const prior = Array.from(days.keys()).filter((d) => d < today).sort();
    if (prior.length < BASELINE_SESSIONS - 2) return null;
    const firstVols = prior.slice(-BASELINE_SESSIONS).map((d) => days.get(d)!.first).filter((v): v is number => !!v && v > 0);
    if (firstVols.length < BASELINE_SESSIONS - 2) return null;
    const atrDays = prior.slice(-(ATR_SESSIONS + 1));
    let trSum = 0, trN = 0, valSum = 0;
    for (let i = 1; i < atrDays.length; i++) {
      const r = days.get(atrDays[i])!, pc = days.get(atrDays[i - 1])!.c;
      trSum += Math.max(r.h, pc) - Math.min(r.l, pc); trN++; valSum += r.value;
    }
    if (trN < 8) return null;
    const last = days.get(prior[prior.length - 1])!;
    const todayRow = days.get(today);
    const last5 = prior.slice(-RANGE_FB_SESSIONS).map((d) => days.get(d)!);
    const range5Low = Math.min(...last5.map((r) => r.l));
    const range5High = Math.max(...last5.map((r) => r.h));
    const range5Pct = range5Low > 0 ? ((range5High - range5Low) / range5Low) * 100 : Infinity;
    const dayVolSessions = prior.slice(-BASELINE_SESSIONS).map((d) => days.get(d)!.dayVol);
    const avgDayVol = dayVolSessions.reduce((a, b) => a + b, 0) / Math.max(1, dayVolSessions.length);
    // Run-up short: the usual volume from 09:15 through each 5m candle, over the same sessions as the first-candle average.
    const cumSessions = prior.slice(-BASELINE_SESSIONS).map((d) => days.get(d)!).filter((r) => !!r.first);
    const avgCumVol = Array.from({ length: RUN_CUM_CANDLES }, (_, j) =>
      cumSessions.reduce((a, r) => a + r.vols.slice(0, j + 1).reduce((x, y) => x + y, 0), 0) / Math.max(1, cumSessions.length));
    return {
      avgFirstVol: firstVols.reduce((a, b) => a + b, 0) / firstVols.length,
      atr: trSum / trN,
      avgValueCr: valSum / trN / 1e7,
      prevClose: last.c,
      tick,
      avgCumVol,
      range5Low,
      range5High,
      range5Pct,
      avgDayVol,
      ...(todayRow?.f ? { first: todayRow.f } : {}),
    };
  }

  // ── Candidates (09:20) ─────────────────────────────────────────────────────

  private async buildCandidates(state: EngineState, client: any, now: Date) {
    const cfg = state.config;
    const base = state.baselines!;
    const kite = client['kite'] || client;
    const eligible = Array.from(base.entries()).filter(([, b]) => b.avgValueCr >= cfg.minAvgValueCr && b.prevClose >= cfg.minPrice);

    // The first candle of each stock: from the loaded history when the engine started after 09:20, else from
    // quotes (screen) + the 5m candle itself for the shortlist.
    const day = getIstDateStr(now);
    const cache = state.candidatePrefetch?.day === day
      ? state.candidatePrefetch
      : (state.candidatePrefetch = { day, firsts: new Map(), histories: new Map(), circuits: new Map() });
    const firsts = cache.firsts;
    for (const [sym, b] of eligible) if (b.first) firsts.set(sym, b.first);
    const circuits = cache.circuits;
    const fade = cfg.setup === 'FADE';
    const trend = cfg.setup === 'TREND';
    // FADE and TREND keep the shortlist's history (previous sessions included) as the indicators' warm-up.
    const histories = cache.histories;
    const missing = eligible.filter(([sym]) => !firsts.has(sym)).map(([sym]) => sym);
    if (missing.length > 0) {
      let shortlist: string[] = [];
      // TREND has no RVOL floor: it ranks every stock, so the quote screen keeps a margin over the watch count.
      const ranked: { sym: string; rv: number }[] = [];
      // The day's OHLC and volume from the same quotes, for the log-only check against Kite's 09:15 candle (see logQuoteCandleCheck).
      const quoteFirsts = new Map<string, QuoteCandle>();
      const screenMinRvol = fade
        ? Math.min(cfg.minRvol * 0.9, cfg.orbFallback ? ORB_FB_MIN_RVOL * 0.9 : cfg.minRvol * 0.9)
        : cfg.minRvol * 0.7;
      for (let i = 0; i < missing.length; i += 500) {
        const keys = missing.slice(i, i + 500).map((s) => `NSE:${s}`);
        let q: Record<string, any> = {};
        try { q = await kite.getQuote(keys); } catch (e: any) { this.log(state, `⚠ Quotes unavailable: ${e?.message || e}`); return; }
        const quotedAt = Date.now();
        for (const sym of missing.slice(i, i + 500)) {
          const x = q[`NSE:${sym}`];
          if (!x?.volume) continue;
          if (fade) quoteFirsts.set(sym, { o: Number(x.ohlc?.open) || 0, h: Number(x.ohlc?.high) || 0, l: Number(x.ohlc?.low) || 0, c: Number(x.last_price) || 0, v: Number(x.volume) || 0, at: quotedAt });
          circuits.set(sym, { lower: Number(x.lower_circuit_limit) || 0, upper: Number(x.upper_circuit_limit) || 0 });
          const rv = x.volume / base.get(sym)!.avgFirstVol;
          if (trend) ranked.push({ sym, rv });
          else if (rv >= screenMinRvol) shortlist.push(sym);
        }
      }
      if (trend) shortlist = ranked.sort((a, b) => b.rv - a.rv).slice(0, Math.max(15, cfg.watchCount * 5)).map((r) => r.sym);
      const from = new Date(`${day}T09:15:00.000+05:30`);
      if (fade || trend) from.setDate(from.getDate() - FADE_HISTORY_DAYS);
      const toFetch = shortlist.filter((sym) => !firsts.has(sym) || ((fade || trend) && !histories.has(sym)));
      for (let i = 0; i < toFetch.length; i += 3) {
        await Promise.all(toFetch.slice(i, i + 3).map(async (sym) => {
          try {
            const raw: any[] = await client.getHistoricalData(sym, 'NSE', '5minute', from, new Date());
            const k = (raw || []).find((r: any) => getIstHhmm(new Date(r.date)) === 9 * 60 + 15 && getIstDateStr(new Date(r.date)) === day);
            if (k) firsts.set(sym, { o: Number(k.open), h: Number(k.high), l: Number(k.low), c: Number(k.close), v: Number(k.volume) || 0 });
            if (fade || trend) histories.set(sym, { candles: toCompletedCandles(raw, Date.now()), at: Date.now() });
          } catch { /* retried below */ }
        }));
      }
      // Kite publishes the 09:15 candle a moment after 09:20: keep already-fetched data and retry only missing symbols shortly.
      const got = shortlist.filter((s) => firsts.has(s)).length;
      if (got < shortlist.length && getIstHhmm(now) < 9 * 60 + 22) return;
      if (fade) this.logQuoteCandleCheck(state, shortlist, firsts, quoteFirsts, histories, now);
    }
    state.candidatePrefetch = undefined;

    const oiRows = (() => {
      if (!cfg.oiBoost) return null;
      try {
        const svc = this.moduleRef?.get(OiBuildupService, { strict: false });
        const snap = svc?.liveRows();
        return snap?.day === getIstDateStr(now) ? new Map(snap.rows.map((r) => [r.symbol, r])) : null;
      } catch {
        return null;
      }
    })();
    const list: Candidate[] = [];
    const orbPool: Candidate[] = [];
    const gapSkipped: string[] = [];
    const thinSkipped: string[] = [];
    const flatSkipped: string[] = [];
    const atrSkipped: string[] = [];
    const longRvolSkipped: string[] = [];
    for (const [sym, b] of eligible) {
      const f = firsts.get(sym);
      if (!f || !(f.v > 0)) continue;
      const rvol = f.v / b.avgFirstVol;
      if (trend) {
        // Ranked by RVOL only; the side comes from the crossover (placeholder until then).
        if (state.tradedSymbols.has(sym)) continue;
        list.push({ symbol: sym, side: 'LONG', level: 0, stopDist: 0, rvol, tick: b.tick || 0.05, first: f, ltp: null, ltpAt: 0, done: false, candles: histories.get(sym)?.candles ?? null, candlesAt: histories.get(sym)?.at ?? 0, checkedThrough: 0, armedUntil: 0, stopLevel: 0, crossSeen: new Set() });
        continue;
      }
      const atrPct = b.prevClose > 0 ? (b.atr / b.prevClose) * 100 : 0;
      if (fade && cfg.orbFallback && f.c < f.o && rvol >= ORB_FB_MIN_RVOL && atrPct >= ORB_FB_MIN_ATR_PCT && !state.tradedSymbols.has(sym)) {
        orbPool.push({ symbol: sym, side: 'SHORT', level: f.l, stopDist: 0, rvol, tick: b.tick || 0.05, first: f, ltp: null, ltpAt: 0, done: false, candles: histories.get(sym)?.candles ?? null, candlesAt: histories.get(sym)?.at ?? 0, checkedThrough: 0, armedUntil: 0, stopLevel: 0, crossSeen: new Set(), orbFallback: true });
      }
      if (rvol < cfg.minRvol) continue;
      if (fade) {
        // Gap up -> short, gap down -> long (fadeLongs: requires RVOL >= 12x & break > VWAP); any first-candle colour.
        const side: Side | null = f.o > b.prevClose ? 'SHORT' : f.o < b.prevClose && cfg.allowLongs ? 'LONG' : null;
        if (!side || state.tradedSymbols.has(sym)) continue;
        if (side === 'LONG' && rvol < FADE_LONG_MIN_RVOL) {
          longRvolSkipped.push(`${sym} (${rvol.toFixed(1)}x < ${FADE_LONG_MIN_RVOL}x)`);
          continue;
        }
        const firstValCr = (f.c * f.v) / 1e7;
        if (firstValCr < FADE_MIN_FIRST_BAR_VALUE_CR) {
          thinSkipped.push(`${sym} (1st bar ₹${firstValCr.toFixed(1)}Cr, ${rvol.toFixed(1)}x)`);
          continue;
        }
        const firstRangePct = f.o > 0 && f.h >= f.l ? ((f.h - f.l) / f.o) * 100 : 0;
        if (firstRangePct < FADE_MIN_FIRST_BAR_RANGE_PCT) {
          flatSkipped.push(`${sym} (1st bar ${firstRangePct.toFixed(2)}%, ${rvol.toFixed(1)}x)`);
          continue;
        }
        if (cfg.minAtrPct > 0 && atrPct < cfg.minAtrPct) {
          atrSkipped.push(`${sym} (ATR ${atrPct.toFixed(1)}% < ${cfg.minAtrPct}%)`);
          continue;
        }
        const signedGapPct = (f.o / b.prevClose - 1) * 100;
        if (cfg.maxGapPct > 0 && Math.abs(signedGapPct) > cfg.maxGapPct) {
          gapSkipped.push(`${sym} (${signedGapPct >= 0 ? '+' : ''}${signedGapPct.toFixed(1)}%, ${rvol.toFixed(1)}x)`);
          continue;
        }
        list.push({ symbol: sym, side, level: side === 'SHORT' ? f.c : f.h, stopDist: 0, rvol, tick: b.tick || 0.05, first: f, ltp: null, ltpAt: 0, done: false, candles: histories.get(sym)?.candles ?? null, candlesAt: histories.get(sym)?.at ?? 0, checkedThrough: 0, armedUntil: 0, stopLevel: 0, crossSeen: new Set() });
        continue;
      }
      const side: Side | null = f.c < f.o ? 'SHORT' : f.c > f.o ? 'LONG' : null;
      if (!side || (side === 'SHORT' && !cfg.allowShorts) || (side === 'LONG' && !cfg.allowLongs)) continue;
      if (state.tradedSymbols.has(sym)) continue;
      if (cfg.minAtrPct > 0 && (b.atr / b.prevClose) * 100 < cfg.minAtrPct) continue;
      const cir = circuits.get(sym);
      if (cir && ((side === 'SHORT' && cir.lower > 0 && (f.c - cir.lower) / f.c < 0.01) || (side === 'LONG' && cir.upper > 0 && (cir.upper - f.c) / f.c < 0.01))) continue;
      const tick = b.tick || 0.05;
      const oiRow = oiRows?.get(sym);
      const oiMatch = oiRow && ((side === 'SHORT' && oiRow.buildup === 'SHORT_BUILDUP') || (side === 'LONG' && oiRow.buildup === 'LONG_BUILDUP')) && (oiRow.oiChgPct ?? 0) >= 3;
      const oiRankBoost = oiMatch ? 10 + Math.min(15, oiRow!.oiChgPct ?? 0) : 0;
      const orbDist = cfg.stopAtrMult > 0
        ? (f.l * fadeStopPct(cfg, b, f)) / 100
        : Math.max(tick * 4, cfg.stopAtrFraction * b.atr);
      list.push({ symbol: sym, side, level: side === 'SHORT' ? f.l : f.h, stopDist: orbDist, rvol, tick, first: f, ltp: null, ltpAt: 0, done: false, candles: null, candlesAt: 0, checkedThrough: 0, armedUntil: 0, stopLevel: 0, crossSeen: new Set(), oiRankBoost });
    }
    // NSE surveillance (ASM/GSM) stocks are never traded: dropped before ranking so they take no candidate slot.
    if (gapSkipped.length > 0) {
      this.log(state, `⏭ Skipped (> ${cfg.maxGapPct}% max gap): ${gapSkipped.slice(0, 8).join(', ')}${gapSkipped.length > 8 ? ` and ${gapSkipped.length - 8} more` : ''}`);
    }
    if (thinSkipped.length > 0) {
      this.log(state, `⏭ Skipped (thin 1st 5m bar < ₹${FADE_MIN_FIRST_BAR_VALUE_CR} Cr): ${thinSkipped.slice(0, 8).join(', ')}${thinSkipped.length > 8 ? ` and ${thinSkipped.length - 8} more` : ''}`);
    }
    if (flatSkipped.length > 0) {
      this.log(state, `⏭ Skipped (flat 1st 5m bar < ${FADE_MIN_FIRST_BAR_RANGE_PCT}% range): ${flatSkipped.slice(0, 8).join(', ')}${flatSkipped.length > 8 ? ` and ${flatSkipped.length - 8} more` : ''}`);
    }
    if (atrSkipped.length > 0) {
      this.log(state, `⏭ Skipped (< ${cfg.minAtrPct}% 14D ATR): ${atrSkipped.slice(0, 8).join(', ')}${atrSkipped.length > 8 ? ` and ${atrSkipped.length - 8} more` : ''}`);
    }
    if (longRvolSkipped.length > 0) {
      this.log(state, `⏭ Skipped long (< ${FADE_LONG_MIN_RVOL}x RVOL): ${longRvolSkipped.slice(0, 8).join(', ')}${longRvolSkipped.length > 8 ? ` and ${longRvolSkipped.length - 8} more` : ''}`);
    }
    const surv = await this.surveillanceFor(state, 500);
    if (fade && cfg.orbFallback && state.orbWatch && !state.orbWatch.done) {
      state.orbWatch.candidates = orbPool
        .filter((c) => !surv?.bySymbol.has(c.symbol))
        .sort((a, b) => b.rvol - a.rvol)
        .slice(0, ORB_FB_MAX_CANDIDATES);
    }
    const restricted = surv ? list.filter((c) => surv.bySymbol.has(c.symbol)).sort((a, b) => b.rvol - a.rvol) : [];
    if (restricted.length > 0) {
      const shown = restricted.slice(0, 10).map((c) => `${c.symbol} (${surv!.bySymbol.get(c.symbol)}, ${c.rvol.toFixed(1)}x volume)`).join(', ');
      this.log(state, `🚫 Not traded — on NSE's surveillance list: ${shown}${restricted.length > 10 ? ` and ${restricted.length - 10} more` : ''}`);
    }
    const tradeable = restricted.length > 0 ? list.filter((c) => !surv!.bySymbol.has(c.symbol)) : list;
    tradeable.sort((a, b) => (b.rvol + (b.oiRankBoost ?? 0)) - (a.rvol + (a.oiRankBoost ?? 0)));
    state.candidates = tradeable.slice(0, fade ? FADE_MAX_CANDIDATES : trend ? cfg.watchCount : MAX_CANDIDATES);
    if (fade && state.candidates.length > 0) state.candidates = await this.dropNearCircuit(state, kite, state.candidates);
    // Zerodha's intraday leverage for every candidate, asked once now (in the background) so the entry needs no extra call.
    if (state.candidates.length > 0) {
      const asked = state.candidates.map((c) => ({ symbol: c.symbol, side: c.side, price: c.first.c, tick: c.tick }));
      state.marginCheck = this.checkMargins(state, client, asked).then(() => this.dropBlockedCandidates(state)).catch(() => undefined);
    }

    if (state.candidates.length === 0) {
      this.log(state, fade
        ? `📭 No fade candidate today (no stock opened ${cfg.allowLongs ? 'above or below' : 'above'} yesterday's close with a first candle >= ${cfg.minRvol}x its usual volume in the ${eligible.length} liquid stocks).`
        : trend
          ? `📭 No first 5m candle could be read for the ${eligible.length} liquid stocks — nothing to watch today.`
          : `📭 No stock in play today (no first candle >= ${cfg.minRvol}x its usual volume in the ${eligible.length} liquid stocks${cfg.allowLongs ? '' : ' with a red candle'}).`);
      if (fade && (cfg.orbFallback || cfg.rangeFallback)) {
        this.finishOrActivateRangeFallback(state, `🏁 Nothing to trade today. Strategy completed.`, now);
        return;
      }
      if (fade && cfg.pickerFallback && state.positions.length === 0 && this.fadeTrades(state) === 0) await this.startPickerFallback(state);
      if (state.positions.length === 0) state.completeReason = `🏁 Nothing to trade today. Strategy completed.`;
      return;
    }
    for (const c of state.candidates) {
      if (trend) {
        const b = base.get(c.symbol)!;
        const gapPct = (c.first.o / b.prevClose - 1) * 100;
        const sides = cfg.withGapOnly
          ? gapPct > 0 ? (cfg.allowLongs ? 'LONG only (gap up)' : 'nothing (gap up, longs off)') : gapPct < 0 ? (cfg.allowShorts ? 'SHORT only (gap down)' : 'nothing (gap down, shorts off)') : 'both sides (flat open)'
          : [cfg.allowLongs ? 'LONG' : null, cfg.allowShorts ? 'SHORT' : null].filter(Boolean).join(' + ');
        this.log(state, `🎯 Watching: ${c.symbol} — opened ₹${c.first.o} (${gapPct >= 0 ? '+' : ''}${gapPct.toFixed(2)}% vs yesterday's ₹${b.prevClose}), first candle H ₹${c.first.h} L ₹${c.first.l} C ₹${c.first.c}, volume ${c.rvol.toFixed(1)}x usual | ${sides} on its first 15/40 EMA crossover (5m closes 09:25–14:30)`);
      } else if (fade) {
        const b = base.get(c.symbol)!;
        const gapPct = Math.abs((c.first.o / b.prevClose - 1) * 100).toFixed(1);
        this.log(state, c.side === 'SHORT'
          ?`🎯 In play: ${c.symbol} — opened ₹${c.first.o} (${gapPct}% above yesterday's ₹${b.prevClose}), first candle H ₹${c.first.h} L ₹${c.first.l} C ₹${c.first.c}, volume ${c.rvol.toFixed(1)}x usual | Watching for an overbought rollover until the ${hhmmText(FADE_LAST_CANDLE_HHMM + 5)} close`
          : `🎯 In play (long side): ${c.symbol} — opened ₹${c.first.o} (${gapPct}% below yesterday's ₹${b.prevClose}), first candle H ₹${c.first.h} L ₹${c.first.l} C ₹${c.first.c}, volume ${c.rvol.toFixed(1)}x usual | Watching for an oversold turn-up until the ${hhmmText(FADE_LAST_CANDLE_HHMM + 5)} close, then a break above ₹${c.first.h}`);
      } else {
        this.log(state, `🎯 In play: ${c.symbol} — first candle O ₹${c.first.o} H ₹${c.first.h} L ₹${c.first.l} C ₹${c.first.c}, volume ${c.rvol.toFixed(1)}x usual | ${c.side === 'SHORT' ? `Short below ₹${c.level.toFixed(2)}` : `Buy above ₹${c.level.toFixed(2)}`}, stop ₹${c.stopDist.toFixed(2)} from the fill`);
      }
      logSignal('SETUP', state.strategyId, { engine: 'STOCKS_IN_PLAY', setup: cfg.setup, symbol: c.symbol, side: c.side, level: c.level, stopDist: c.stopDist, rvol: c.rvol, first: c.first, isPaper: state.isPaperTrade });
      try { await this.tickerService.subscribeSymbol(state.brokerAccountId, c.symbol); state.subscribed.add(c.symbol); } catch { /* REST prices cover it */ }
    }
  }

  /** FADE: drops shorts within FADE_MIN_CIRCUIT_ROOM of the upper circuit and longs that close to the lower one (no exit there). */
  /**
   * Log only, no effect on trading. A faster 09:20 scan could build the first 5m candle from one batch of quotes instead
   * of one history call per stock (Kite allows 3 a second, so the scan takes 4-15 s). This checks, every day, whether
   * that would change anything: the fade signal is worked out on both versions of the candle and the results compared.
   */
  private logQuoteCandleCheck(state: EngineState, syms: string[], firsts: Map<string, { o: number; h: number; l: number; c: number; v: number }>, quotes: Map<string, QuoteCandle>, histories: Map<string, { candles: FadeCandle[]; at: number }>, now: Date) {
    try {
      const cfg = state.config;
      const base = state.baselines!;
      const dayOpenMs = new Date(`${getIstDateStr(now)}T09:15:00.000+05:30`).getTime();
      const closeMs = dayOpenMs + FIVE_MIN_MS;
      const rows: Record<string, unknown>[] = [];
      let compared = 0;
      let sameDecision = 0;
      for (const sym of syms) {
        const k = firsts.get(sym);
        const q = quotes.get(sym);
        const b = base.get(sym);
        if (!k || !q || !b) continue;
        const side: Side | null = k.o > b.prevClose ? 'SHORT' : k.o < b.prevClose ? 'LONG' : null;
        const inPlay = (v: number, o: number) => v / b.avgFirstVol >= cfg.minRvol && (o > b.prevClose || (o < b.prevClose && cfg.allowLongs));
        const candles = histories.get(sym)?.candles;
        const idx = candles ? candles.findIndex((x) => x.t === dayOpenMs) : -1;
        let kTrig: string | null = null;
        let qTrig: string | null = null;
        if (side && candles && idx >= FADE_MIN_HISTORY) {
          const alt = candles.slice(0, idx + 1);
          alt[idx] = { ...alt[idx], o: q.o, h: q.h, l: q.l, c: q.c, v: q.v };
          kTrig = (side === 'SHORT' ? fadeShortTrigger(candles, idx) : fadeLongTrigger(candles, idx)) ?? null;
          qTrig = (side === 'SHORT' ? fadeShortTrigger(alt, idx) : fadeLongTrigger(alt, idx)) ?? null;
        }
        const kIn = inPlay(k.v, k.o);
        const qIn = inPlay(q.v, q.o);
        compared++;
        const same = kIn === qIn && (!kIn || kTrig === qTrig);
        if (same) sameDecision++;
        if (!same || kIn || qIn) rows.push({ symbol: sym, kite: [k.o, k.h, k.l, k.c, k.v], quote: [q.o, q.h, q.l, q.c, q.v], inPlay: [kIn, qIn], trigger: [kTrig, qTrig], same });
      }
      const ageMs = Math.max(...Array.from(quotes.values()).map((q) => q.at)) - closeMs;
      logSignal('SCAN', state.strategyId, { engine: 'STOCKS_IN_PLAY', setup: 'FADE', event: 'QUOTE_CANDLE_CHECK', quoteAgeMs: ageMs, compared, sameDecision, rows, isPaper: state.isPaperTrade });
      this.logger.log(`[${state.strategyId}] Quote-vs-candle check (log only): ${sameDecision}/${compared} shortlisted stocks get the same decision from the quote-built 09:15 candle (quotes read ${(ageMs / 1000).toFixed(1)} s after the close).`);
    } catch (e: any) {
      this.logger.warn(`[${state.strategyId}] Quote-vs-candle check failed: ${e?.message || e}`);
    }
  }

  /**
   * FADE fallback (asked for 18 Nov 2026, a day with no fade candidate): when the 09:20 scan finds no candidate at all,
   * start the same user's Intraday Stock Picker (EMA_VWAP_CROSSOVER, same broker account, same paper/live mode) for the
   * rest of the day. Live-feasible: "no candidate" is known at 09:20 and the picker mostly enters 09:25-09:35. Only on
   * zero-candidate days: a fade that has candidates but no signal by 09:45 does not fall back (picker entries after 09:45
   * had no edge). Backtest 2y, Rs500 risk: 40 such days, picker +Rs9.7k (Y1 +4.0k, Y2 +5.7k, 53% win). The fade took no
   * trade, so the day still has one trade at most.
   */
  private async startPickerFallback(state: EngineState): Promise<void> {
    const mode = state.isPaperTrade ? 'paper' : 'live';
    try {
      const engine = this.moduleRef?.get(EmaVwapCrossoverEngine, { strict: false });
      if (!engine) return;
      const pickers = await this.prisma.strategy.findMany({
        where: {
          userId: state.userId,
          type: 'EMA_VWAP_CROSSOVER',
          isPaperTrade: state.isPaperTrade,
          OR: [{ brokerAccountId: state.brokerAccountId }, { brokerAccountId: null }],
        },
        orderBy: { updatedAt: 'desc' },
      });
      if (pickers.length === 0) {
        this.log(state, `ℹ No ${mode} Intraday Stock Picker strategy on this account, so there is nothing to switch to today.`);
        return;
      }
      const running = pickers.find((p) => engine.isRunning(p.id));
      if (running) {
        this.log(state, `🔀 No fade candidate: "${running.name}" (Intraday Stock Picker) is already running and takes today's trade.`);
        return;
      }
      const user = await this.prisma.user.findUnique({ where: { id: state.userId }, select: { killSwitchActive: true } });
      if (user?.killSwitchActive) {
        this.log(state, `🛑 No fade candidate, but the kill switch is on: the Stock Picker is not started.`);
        return;
      }
      const dayStart = istDayStart();
      for (const p of pickers) {
        const ranToday = await this.prisma.strategyExecution.findFirst({ where: { strategyId: p.id, startedAt: { gte: dayStart }, status: { in: ['COMPLETED', 'STOPPED'] } } });
        if (ranToday) continue;
        const { executionId } = await engine.start(p.id);
        this.log(state, `🔀 No fade candidate → started "${p.name}" (Intraday Stock Picker, ${mode}) for the rest of the day; its own rules, stop and 15:05 exit apply (execution ${executionId}).`);
        this.logger.log(`Fade fallback: started picker ${p.id} for ${state.strategyId}`);
        return;
      }
      this.log(state, `ℹ No fade candidate, and the Stock Picker already ran or was stopped today: not started again.`);
    } catch (e: any) {
      this.log(state, `⚠ No fade candidate, but the Stock Picker could not be started: ${e?.message ?? e}`);
    }
  }

  private async dropNearCircuit(state: EngineState, kite: any, list: Candidate[]): Promise<Candidate[]> {
    let q: Record<string, any>;
    try {
      q = await kite.getQuote(list.map((c) => `NSE:${c.symbol}`));
    } catch (e: any) {
      this.log(state, `⚠ Could not read circuit limits (${e?.message || e}) — keeping all ${list.length} candidates.`);
      return list;
    }
    return list.filter((c) => {
      const x = q[`NSE:${c.symbol}`];
      const upper = Number(x?.upper_circuit_limit) || 0, lower = Number(x?.lower_circuit_limit) || 0, last = Number(x?.last_price) || 0;
      if (last > 0) notePrice(c, last);
      // The exchange's day high/low so far and the circuit limits, for the wick stop.
      const hi = Number(x?.ohlc?.high) || 0, lo = Number(x?.ohlc?.low) || 0;
      if (hi > 0) c.seenHigh = Math.max(c.seenHigh ?? 0, hi);
      if (lo > 0) c.seenLow = Math.min(c.seenLow ?? Infinity, lo);
      c.upperCircuit = upper;
      c.lowerCircuit = lower;
      if (c.side === 'SHORT' && upper > 0 && last > 0 && (upper - last) / last < FADE_MIN_CIRCUIT_ROOM) {
        this.log(state, `⏭ ${c.symbol} skipped: ₹${last} is within ${(FADE_MIN_CIRCUIT_ROOM * 100).toFixed(1)}% of its upper circuit ₹${upper} (a short there may not be coverable).`);
        return false;
      }
      if (c.side === 'LONG' && lower > 0 && last > 0 && (last - lower) / last < FADE_MIN_CIRCUIT_ROOM) {
        this.log(state, `⏭ ${c.symbol} skipped: ₹${last} is within ${(FADE_MIN_CIRCUIT_ROOM * 100).toFixed(1)}% of its lower circuit ₹${lower} (a long there may not be sellable).`);
        return false;
      }
      return true;
    });
  }

  // ── FADE signals (5m closes 09:20..10:00) ──────────────────────────────────

  private async checkFadeSignals(state: EngineState, client: any, now: Date) {
    if (state.stopping || !state.candidates) return;
    const cfg = state.config;
    const nowMs = now.getTime();
    const dayOpenMs = new Date(`${getIstDateStr(now)}T09:15:00.000+05:30`).getTime();
    const lastStart = dayOpenMs + (FADE_LAST_CANDLE_HHMM - FADE_FIRST_CANDLE_HHMM) * 60_000;
    const delayLastStart = dayOpenMs + (FADE_SHORT_DELAY_LAST_CANDLE_HHMM - FADE_FIRST_CANDLE_HHMM) * 60_000;
    // A side that used up its trades stops watching; armed longs wait in checkFadeLongBreaks; delayed shorts wait for red < VWAP up to 10:30.
    for (const c of state.candidates) if (!c.done && this.fadeSideTrades(state, c.side) >= cfg.perSideTrades) c.done = true;

    const hitCap = this.fadeTrades(state) >= cfg.maxPositions;
    const baseWindowExpired = nowMs > lastStart + FIVE_MIN_MS + FADE_CANDLE_WAIT_MS;
    const delayWindowExpired = nowMs > delayLastStart + FIVE_MIN_MS + FADE_CANDLE_WAIT_MS;
    if (hitCap || baseWindowExpired) {
      for (const c of state.candidates) {
        if (c.done || c.armedUntil) continue;
        if (hitCap || !(c.shortDelayUntil && c.shortDelayUntil > 0) || delayWindowExpired || nowMs > c.shortDelayUntil) {
          if (!hitCap && c.shortDelayUntil && c.shortDelayUntil > 0) {
            this.log(state, `⏭ ${c.symbol} did not confirm a red close below VWAP and prior bar low by ${hhmmText(FADE_SHORT_DELAY_LAST_CANDLE_HHMM + 5)} after the >${FADE_SHORT_MAX_DROP_FROM_HIGH_PCT}% drop — no short.`);
          }
          c.done = true;
        }
      }
    }

    const live = state.candidates.filter((c) => !c.done && !c.armedUntil);
    const armed = state.candidates.some((c) => !c.done && c.armedUntil > 0);

    if (hitCap || (live.length === 0 && baseWindowExpired)) {
      if (!armed) {
        const reason = hitCap
          ? `⛔ Max ${cfg.maxPositions} trade(s) done for today. Strategy completed.`
          : `🏁 No ${cfg.allowLongs ? 'fade setup' : 'overbought rollover'} in the candidates by the ${hhmmText(FADE_LAST_CANDLE_HHMM + 5)} close — no ${state.tradesToday > 0 ? 'more fade trades' : 'fade trade'} today. Strategy completed.`;
        this.finishOrActivateRangeFallback(state, reason, now);
      }
      return;
    }
    if (live.length === 0) {
      if (!armed) this.finishOrActivateRangeFallback(state, `🏁 Every fade candidate has been traded or dropped. Strategy completed.`, now);
      return;
    }

    // Start of the latest candle that closed at least FADE_SETTLE_MS ago, capped at 10:00 (or 10:30 when only delayed shorts remain).
    const closedStart = Math.floor((nowMs - FADE_SETTLE_MS) / FIVE_MIN_MS) * FIVE_MIN_MS - FIVE_MIN_MS;
    if (closedStart < dayOpenMs) return;
    const capStart = baseWindowExpired && live.every((c) => (c.shortDelayUntil ?? 0) > 0) ? delayLastStart : lastStart;
    const target = Math.min(closedStart, capStart);
    const closeMs = target + FIVE_MIN_MS;
    const pending = live.filter((c) => c.checkedThrough < target);
    if (pending.length === 0) return;
    const hhmmOf = (ms: number) => { const m = getIstHhmm(new Date(ms)); return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`; };
    if (nowMs - closeMs > FADE_MAX_ENTRY_DELAY_MS) {
      for (const c of pending) c.checkedThrough = target;
      this.log(state, `⏭ The ${hhmmOf(closeMs)} candle closed over ${FADE_MAX_ENTRY_DELAY_MS / 60_000} min ago — too late to act on it; waiting for the next close.`);
      return;
    }

    const sessionVwap5m = (candles: FadeCandle[]): number => {
      let pv = 0, vv = 0;
      for (const b of candles) {
        if (b.t < dayOpenMs || b.t > target) continue;
        pv += ((b.h + b.l + b.c) / 3) * b.v;
        vv += b.v;
      }
      const lastBar = candles[candles.length - 1];
      return vv > 0 ? pv / vv : lastBar.c;
    };

    const signals: { c: Candidate; trigger: FadeTrigger; idx: number; delayedConfirm?: { vwap: number; prevLow: number }; delayNeeded?: { reason: 'OVEREXTENDED' | 'MFI_BELOW_80_ABOVE_VWAP'; vwap?: number; dropPct: number; dayHigh: number; idx: number; trigger: FadeTrigger } }[] = [];
    for (let i = 0; i < pending.length; i += 3) {
      await Promise.all(pending.slice(i, i + 3).map(async (c) => {
        // The 09:20 scan already read this candle after it settled: no second history call (saves seconds at 09:20).
        const haveFresh = !!c.candles && c.candlesAt >= closeMs + FADE_SETTLE_MS && c.candles.some((k) => k.t === target);
        if (!haveFresh) {
          const from = new Date(dayOpenMs);
          if (!c.candles) from.setDate(from.getDate() - FADE_HISTORY_DAYS);
          let fresh: FadeCandle[];
          try {
            fresh = toCompletedCandles(await client.getHistoricalData(c.symbol, 'NSE', '5minute', from, new Date()), Date.now());
          } catch (e: any) {
            this.logger.warn(`[${state.strategyId}] ${c.symbol} 5m history failed: ${e?.message || e}`);
            return; // retried on the next tick while the candle is still fresh
          }
          c.candles = c.candles ? [...c.candles.filter((k) => k.t < dayOpenMs), ...fresh.filter((k) => k.t >= dayOpenMs)] : fresh;
          c.candlesAt = Date.now();
        }
        const idx = c.candles.findIndex((k) => k.t === target);
        if (idx < 0) {
          if (nowMs - closeMs >= FADE_CANDLE_WAIT_MS) {
            c.checkedThrough = target;
            this.log(state, `⚠ ${c.symbol}: Kite has no ${hhmmOf(closeMs)} candle yet — skipped for that close.`);
          }
          return;
        }
        c.checkedThrough = target;
        if (idx < FADE_MIN_HISTORY) {
          c.done = true;
          this.log(state, `⚠ ${c.symbol}: only ${idx} earlier 5m candles available (needs ${FADE_MIN_HISTORY}) — dropped.`);
          return;
        }
        if (c.side === 'SHORT' && (c.shortDelayUntil ?? 0) > 0) {
          const bar = c.candles[idx];
          const prev = idx > 0 ? c.candles[idx - 1] : null;
          if (bar.c < bar.o && prev && prev.t >= dayOpenMs && bar.c < prev.l) {
            const vwap1m = await this.vwapFromMinutes(state, client, c.symbol, dayOpenMs, closeMs);
            const vwap = vwap1m ?? sessionVwap5m(c.candles);
            if (bar.c < vwap) signals.push({ c, trigger: c.delayedTrigger ?? 'CMF', idx, delayedConfirm: { vwap, prevLow: prev.l } });
          }
          return;
        }
        const trigger = c.side === 'SHORT' ? fadeShortTrigger(c.candles, idx) : fadeLongTrigger(c.candles, idx);
        if (!trigger) return;
        if (c.side === 'SHORT') {
          let dayHigh = -Infinity;
          let sawMfi80 = false;
          for (let j = 0; j <= idx; j++) {
            const b = c.candles[j];
            if (b.t >= dayOpenMs && b.t <= target) {
              if (b.h > dayHigh) dayHigh = b.h;
              if (j >= FADE_MIN_HISTORY) {
                const mfiVal = fadeReadings(c.candles, j)?.mfi;
                if (mfiVal !== undefined && mfiVal >= 80) sawMfi80 = true;
              }
            }
          }
          const bar = c.candles[idx];
          const dropPct = dayHigh > 0 && bar.c > 0 ? ((dayHigh - bar.c) / bar.c) * 100 : 0;
          if (dropPct > FADE_SHORT_MAX_DROP_FROM_HIGH_PCT) {
            signals.push({ c, trigger, idx, delayNeeded: { reason: 'OVEREXTENDED', dropPct, dayHigh, idx, trigger } });
            return;
          }
          // Anti-spike guard: when MFI has not reached 80 today and price is still above session VWAP,
          // wait for a red 5m close below VWAP & prior bar low instead of shorting into an unexhausted spike.
          if (!sawMfi80) {
            const vwap1m = await this.vwapFromMinutes(state, client, c.symbol, dayOpenMs, closeMs);
            const vwap = vwap1m ?? sessionVwap5m(c.candles);
            if (bar.c > vwap) {
              signals.push({ c, trigger, idx, delayNeeded: { reason: 'MFI_BELOW_80_ABOVE_VWAP', vwap, dropPct, dayHigh, idx, trigger } });
              return;
            }
          }
        }
        signals.push({ c, trigger, idx });
      }));
    }
    if (signals.length === 0) return;

    // Several on the same close: the highest opening volume first (as in the backtest).
    signals.sort((a, b) => b.c.rvol - a.c.rvol);
    for (const s of signals) {
      const k = s.c.candles![s.idx];
      if (s.delayedConfirm) {
        this.log(state, `📉 [FADE DELAYED SHORT CONFIRMED] ${s.c.symbol} ${hhmmOf(closeMs)} close ₹${k.c} — red candle below VWAP ₹${s.delayedConfirm.vwap.toFixed(2)} and prior low ₹${s.delayedConfirm.prevLow} | volume ${s.c.rvol.toFixed(1)}x`);
        logSignal('SETUP', state.strategyId, { engine: 'STOCKS_IN_PLAY', setup: 'FADE', event: 'SIGNAL_DELAYED_CONFIRM', symbol: s.c.symbol, side: 'SHORT', candle: k, vwap: s.delayedConfirm.vwap, prevLow: s.delayedConfirm.prevLow, rvol: s.c.rvol, isPaper: state.isPaperTrade });
        continue;
      }
      const r = fadeReadings(s.c.candles!, s.idx)!;
      const why: Record<FadeTrigger, string> = s.c.side === 'SHORT' ? {
        MFI: `MFI fell back to ${r.mfi.toFixed(1)} from above 80`,
        STOCH: `Stochastic %K ${r.stochK.toFixed(1)} crossed under %D ${r.stochD.toFixed(1)} from above 80`,
        BB: `closed ₹${k.c} back under the upper Bollinger band ₹${r.bbUpper.toFixed(2)}`,
        CMF: `CMF fell to ${r.cmf.toFixed(3)} (below -0.1)`,
      } : {
        MFI: `MFI rose back to ${r.mfi.toFixed(1)} from below 20`,
        STOCH: `Stochastic %K ${r.stochK.toFixed(1)} crossed over %D ${r.stochD.toFixed(1)} from below 20`,
        BB: `closed ₹${k.c} back over the lower Bollinger band ₹${r.bbLower.toFixed(2)}`,
        CMF: `CMF rose to ${r.cmf.toFixed(3)} (above +0.1)`,
      };
      if (s.delayNeeded) {
        const delayCause =
          s.delayNeeded.reason === 'MFI_BELOW_80_ABOVE_VWAP'
            ? `MFI never reached 80 today and close ₹${k.c} is above VWAP ₹${(s.delayNeeded.vwap ?? k.c).toFixed(2)}`
            : `already ${s.delayNeeded.dropPct.toFixed(2)}% below day's high ₹${s.delayNeeded.dayHigh} (> ${FADE_SHORT_MAX_DROP_FROM_HIGH_PCT}%)`;
        this.log(state, `⏳ [FADE SHORT DELAYED] ${s.c.symbol} ${hhmmOf(closeMs)} close ₹${k.c} — ${why[s.trigger]}, but ${delayCause} | waiting for a red 5m close below VWAP & prior bar low up to ${hhmmText(FADE_SHORT_DELAY_LAST_CANDLE_HHMM + 5)}`);
        logSignal('SETUP', state.strategyId, { engine: 'STOCKS_IN_PLAY', setup: 'FADE', event: 'SIGNAL_DELAYED', reason: s.delayNeeded.reason, symbol: s.c.symbol, side: 'SHORT', trigger: s.trigger, vwap: s.delayNeeded.vwap, dropFromHighPct: s.delayNeeded.dropPct, dayHigh: s.delayNeeded.dayHigh, candle: k, readings: r, rvol: s.c.rvol, isPaper: state.isPaperTrade });
        continue;
      }
      this.log(state, s.c.side === 'SHORT'
        ? `📉 [FADE SIGNAL] ${s.c.symbol} ${hhmmOf(closeMs)} close ₹${k.c} — ${why[s.trigger]} | volume ${s.c.rvol.toFixed(1)}x`
        : `📈 [FADE LONG SETUP] ${s.c.symbol} ${hhmmOf(closeMs)} close ₹${k.c} — ${why[s.trigger]} | volume ${s.c.rvol.toFixed(1)}x | buy only above the first-candle high ₹${s.c.level} until ${hhmmOf(closeMs + FADE_LONG_BREAK_WINDOW_MS)}`);
      logSignal('SETUP', state.strategyId, { engine: 'STOCKS_IN_PLAY', setup: 'FADE', event: 'SIGNAL', symbol: s.c.symbol, side: s.c.side, trigger: s.trigger, candle: k, readings: r, rvol: s.c.rvol, isPaper: state.isPaperTrade });
    }
    for (const s of signals) {
      if (s.c.side === 'LONG') {
        s.c.armedUntil = closeMs + FADE_LONG_BREAK_WINDOW_MS;
        continue;
      }
      if (s.delayNeeded) {
        s.c.delayedTrigger = s.trigger;
        s.c.shortDelayUntil = delayLastStart + FIVE_MIN_MS + FADE_CANDLE_WAIT_MS;
        continue;
      }
      s.c.level = s.c.candles![s.idx].c;
      if (this.fadeTrades(state) >= cfg.maxPositions || this.fadeSideTrades(state, 'SHORT') >= cfg.perSideTrades || state.stopping) {
        s.c.done = true;
        continue;
      }
      if (Date.now() - closeMs > FADE_MAX_ENTRY_DELAY_MS) {
        this.log(state, `⏭ ${s.c.symbol} fade signal is over ${FADE_MAX_ENTRY_DELAY_MS / 60_000} min old — not entering late.`);
        continue;
      }
      await this.refreshCandidateLtp(state, client, s.c);
      await this.enterTrade(state, client, s.c, new Date());
    }
    if (signals.some((s) => s.c.side === 'LONG')) {
      for (const s of signals) if (s.c.side === 'LONG') await this.refreshCandidateLtp(state, client, s.c);
      await this.checkFadeLongBreaks(state, client, new Date());
    }
  }

  /** FADE long: buys an armed candidate once price breaks above its first-candle high AND that level > session VWAP. */
  private async checkFadeLongBreaks(state: EngineState, client: any, now: Date) {
    if (state.stopping || !state.candidates) return;
    const cfg = state.config;
    for (const c of state.candidates) {
      if (c.done || !c.armedUntil) continue;
      if (this.fadeTrades(state) >= cfg.maxPositions || this.fadeSideTrades(state, 'LONG') >= cfg.perSideTrades) { c.done = true; continue; }
      if (now.getTime() > c.armedUntil) {
        c.done = true;
        this.log(state, `⏭ ${c.symbol} did not break above its VWAP-aligned first-candle high ₹${c.level} within ${FADE_LONG_BREAK_WINDOW_MS / 60_000} min of the turn-up — no long.`);
        continue;
      }
      if (c.ltp === null || now.getTime() - c.ltpAt > 10_000 || c.ltp <= c.level) continue;
      if (now.getTime() - (c.lastVwapCheck ?? 0) >= 5000) {
        c.lastVwapCheck = now.getTime();
        const vwap = await this.currentVwap(state, client, c.symbol, now);
        if (vwap !== null && c.level <= vwap) {
          if (!c.vwapWaitLogged) {
            c.vwapWaitLogged = true;
            this.log(state, `⏳ ${c.symbol} broke ₹${c.level} (₹${c.ltp.toFixed(2)}), but first-candle high ₹${c.level} is not above VWAP ₹${vwap.toFixed(2)} — waiting.`);
          }
          continue;
        }
      } else if (c.vwapWaitLogged) {
        continue;
      }
      await this.enterTrade(state, client, c, now);
    }
    if (state.candidates.every((c) => c.done) && getIstHhmm(now) >= FADE_LAST_CANDLE_HHMM + 5) {
      this.finishOrActivateRangeFallback(state, `🏁 Every fade candidate has been traded or dropped. Strategy completed.`, now);
    }
  }

  /** Completes the FADE day or hands over to ORB Short fallback (default) / Tight 5D Range fallback when 0 Fade trades occurred. */
  private finishOrActivateRangeFallback(state: EngineState, reason: string, now: Date) {
    if (state.positions.length > 0 || state.completeReason) return;
    if (
      state.config.setup === 'FADE'
      && this.fadeTrades(state) === 0
      && !state.uncertainEntry
      && !state.reentry
    ) {
      const ow = state.orbWatch;
      if (state.config.orbFallback && ow && !ow.done) {
        const alive = ow.candidates.filter((c) => !c.done && !state.tradedSymbols.has(c.symbol));
        ow.candidates = alive;
        if (getIstHhmm(now) < ORB_FB_LAST_HHMM && alive.length > 0) {
          ow.active = true;
          if (!ow.loggedStart) {
            ow.loggedStart = true;
            this.log(state, `🔀 No Fade trade today → activating ORB Short fallback (Red 1st 5m < Low, RVOL >= ${ORB_FB_MIN_RVOL}x, ATR >= ${ORB_FB_MIN_ATR_PCT}%) across ${alive.length} stock(s) until ${hhmmText(ORB_FB_LAST_HHMM)} IST.`);
            for (const c of alive) {
              this.tickerService.subscribeSymbol(state.brokerAccountId, c.symbol).then(() => state.subscribed.add(c.symbol)).catch(() => undefined);
            }
            const asked = alive.map((c) => ({ symbol: c.symbol, side: 'SHORT' as Side, price: c.first.c, tick: c.tick }));
            state.marginCheck = this.checkMargins(state, state.client, asked).catch(() => undefined);
          }
          return;
        }
        ow.done = true;
        ow.active = false;
      }
      const rw = state.rangeWatch;
      if (state.config.rangeFallback && rw && !rw.done) {
        if (getIstHhmm(now) <= RANGE_FB_LAST_CANDLE_HHMM + 7) {
          rw.active = true;
          if (!rw.loggedStart) {
            rw.loggedStart = true;
            this.log(state, `🔀 No Fade trade today → activating Tight 5D Range Breakdown fallback (5D range <= ${RANGE_FB_MAX_RANGE_PCT}%, ATR >= ${RANGE_FB_MIN_ATR_PCT}%, red close < 5D low, >= ${RANGE_FB_MIN_DROP_FROM_PREV_CLOSE_PCT}% down & < VWAP, vol pace >= ${RANGE_FB_MIN_VOL_PACE}x) until ${hhmmText(RANGE_FB_LAST_CANDLE_HHMM + 5)}.`);
          }
          return;
        }
        rw.done = true;
        rw.active = false;
      }
    }
    state.completeReason = reason;
  }

  /** Populates ORB Short fallback candidates after a late start (when buildCandidates has not run yet). */
  private async buildOrbFallbackPool(state: EngineState, client: any, now: Date) {
    const ow = state.orbWatch;
    const base = state.baselines;
    if (!ow || ow.done || !base) return;
    const cfg = state.config;
    const kite = client['kite'] || client;
    const eligible = Array.from(base.entries()).filter(([, b]) =>
      b.avgValueCr >= cfg.minAvgValueCr && b.prevClose >= cfg.minPrice && (b.atr / b.prevClose) * 100 >= ORB_FB_MIN_ATR_PCT,
    );
    const day = getIstDateStr(now);
    const from = new Date(`${day}T09:15:00.000+05:30`);
    const surv = await this.surveillanceFor(state, 500);
    const pool: Candidate[] = [];
    for (const [sym, b] of eligible) {
      if (state.tradedSymbols.has(sym) || surv?.bySymbol.has(sym)) continue;
      let f = b.first;
      if (!f) {
        try {
          const raw: any[] = await client.getHistoricalData(sym, 'NSE', '5minute', from, now);
          const k = (raw || []).find((r: any) => getIstHhmm(new Date(r.date)) === 9 * 60 + 15 && getIstDateStr(new Date(r.date)) === day);
          if (k) f = { o: Number(k.open), h: Number(k.high), l: Number(k.low), c: Number(k.close), v: Number(k.volume) || 0 };
        } catch { /* skip on transient error */ }
      }
      if (!f || !(f.v > 0) || !(f.c < f.o)) continue;
      const rvol = f.v / b.avgFirstVol;
      if (rvol < ORB_FB_MIN_RVOL) continue;
      pool.push({
        symbol: sym, side: 'SHORT', level: f.l, stopDist: 0, rvol, tick: b.tick || 0.05, first: f,
        ltp: null, ltpAt: 0, done: false, candles: null, candlesAt: 0, checkedThrough: 0, armedUntil: 0, stopLevel: 0, crossSeen: new Set(), orbFallback: true,
      });
    }
    ow.candidates = pool.sort((a, b) => b.rvol - a.rvol).slice(0, ORB_FB_MAX_CANDIDATES);
    void kite;
  }

  /** ORB Short fallback: shorts red 1st-5m-candle low breakdowns (RVOL >= 10, ATR >= 1.5%) up to 11:45 IST. */
  private async checkOrbFallbackBreaks(state: EngineState, client: any, now: Date) {
    const ow = state.orbWatch;
    if (!ow || !ow.active || ow.done || state.stopping) return;
    const cfg = state.config;
    if (state.positions.length > 0 || this.fadeTrades(state) >= cfg.maxPositions || state.uncertainEntry) {
      ow.done = true;
      ow.active = false;
      return;
    }
    if (getIstHhmm(now) >= ORB_FB_LAST_HHMM) {
      ow.done = true;
      ow.active = false;
      if (state.positions.length === 0 && !state.completeReason) {
        state.completeReason = `🏁 ORB Short fallback window (until ${hhmmText(ORB_FB_LAST_HHMM)} IST) is over — no trade today. Strategy completed.`;
      }
      return;
    }
    for (const c of ow.candidates) {
      if (c.done || state.tradedSymbols.has(c.symbol)) continue;
      if (c.ltp === null || now.getTime() - c.ltpAt > 10_000 || c.ltp > c.level) continue;
      this.log(state, `📉 [ORB SHORT FALLBACK] ${c.symbol} broke red 1st-5m low ₹${c.level.toFixed(2)} (LTP ₹${c.ltp.toFixed(2)}, ${c.rvol.toFixed(1)}x RVOL)`);
      logSignal('SETUP', state.strategyId, { engine: 'STOCKS_IN_PLAY', setup: 'FADE', event: 'ORB_FALLBACK_SIGNAL', symbol: c.symbol, side: 'SHORT', level: c.level, ltp: c.ltp, rvol: c.rvol, isPaper: state.isPaperTrade });
      await this.enterTrade(state, client, c, now);
      if (state.positions.length > 0 || this.fadeTrades(state) >= cfg.maxPositions) {
        ow.done = true;
        ow.active = false;
        return;
      }
    }
  }

  /** Tight 5-day range breakdown short fallback: scans liquid <= 3.5% range stocks on every 5m close up to 13:00. */
  private async checkRangeFallbackSignals(state: EngineState, client: any, now: Date) {
    const rw = state.rangeWatch;
    if (!rw || !rw.active || rw.done || state.stopping) return;
    const cfg = state.config;
    if (state.positions.length > 0 || this.fadeTrades(state) >= cfg.maxPositions) {
      rw.done = true;
      rw.active = false;
      return;
    }
    const nowMs = now.getTime();
    const scanStartedAt = Date.now();
    const dayOpenMs = new Date(`${getIstDateStr(now)}T09:15:00.000+05:30`).getTime();
    const lastStart = dayOpenMs + (RANGE_FB_LAST_CANDLE_HHMM - FADE_FIRST_CANDLE_HHMM) * 60_000;
    const hhmmOf = (ms: number) => { const m = getIstHhmm(new Date(ms)); return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`; };
    if (rw.checkedThrough >= lastStart || nowMs > lastStart + FIVE_MIN_MS + FADE_CANDLE_WAIT_MS) {
      rw.done = true;
      rw.active = false;
      if (state.positions.length === 0 && !state.completeReason) {
        state.completeReason = `🏁 Tight 5D range breakdown fallback window (until ${hhmmText(RANGE_FB_LAST_CANDLE_HHMM + 5)} close) is over — no trade today. Strategy completed.`;
      }
      return;
    }
    const closedStart = Math.floor((nowMs - FADE_SETTLE_MS) / FIVE_MIN_MS) * FIVE_MIN_MS - FIVE_MIN_MS;
    if (closedStart < dayOpenMs) return;
    const target = Math.min(closedStart, lastStart);
    if (rw.checkedThrough >= target) return;
    const closeMs = target + FIVE_MIN_MS;
    if (nowMs - closeMs > FADE_MAX_ENTRY_DELAY_MS) {
      rw.checkedThrough = target;
      this.log(state, `⏭ Range fallback: the ${hhmmOf(closeMs)} close was seen over ${FADE_MAX_ENTRY_DELAY_MS / 60_000} min late — waiting for the next close.`);
      return;
    }
    if (state.uncertainEntry) return;

    const elapsedMin = Math.max(5, Math.round((closeMs - dayOpenMs) / 60_000));
    const base = state.baselines!;
    const kite = client['kite'] || client;
    const held = new Set(state.positions.map((p) => normalizeSymbol(p.symbol)));
    const surv = state.surveillance;
    const todayDay = getIstDateStr(now);
    const liveOi = (() => {
      try {
        const svc = this.moduleRef?.get(OiBuildupService, { strict: false });
        const snap = svc?.liveRows();
        return snap?.day === todayDay ? new Map(snap.rows.map((r) => [r.symbol, r])) : null;
      } catch {
        return null;
      }
    })();
    const pool = Array.from(base.entries()).filter(([s, b]) =>
      b.avgValueCr >= cfg.minAvgValueCr
      && b.prevClose >= cfg.minPrice
      && (b.range5Pct ?? Infinity) <= RANGE_FB_MAX_RANGE_PCT
      && (b.range5Low ?? 0) > 0
      && (b.avgDayVol ?? 0) > 0
      && (b.atr / b.prevClose) * 100 >= RANGE_FB_MIN_ATR_PCT
      && liveOi?.get(s)?.buildup !== 'LONG_BUILDUP'
      && !state.tradedSymbols.has(s)
      && !held.has(s)
      && !surv?.bySymbol.has(s));

    if (pool.length === 0) {
      rw.checkedThrough = target;
      return;
    }

    if (rw.screen?.target !== target) {
      const list = await this.rangeScreen(state, kite, pool, elapsedMin);
      if (!list) return;
      rw.screen = { target, list };
    }
    const shortlist = rw.screen.list.slice(0, RANGE_FB_MAX_SHORTLIST);
    if (shortlist.length === 0) {
      rw.checkedThrough = target;
      return;
    }

    const from = new Date(dayOpenMs);
    const signals: { s: RangeScreened; candles: FadeCandle[]; idx: number; pace: number; vwap: number }[] = [];
    let waiting = false;
    for (let i = 0; i < shortlist.length; i += 3) {
      await Promise.all(shortlist.slice(i, i + 3).map(async (s) => {
        try {
          const candles = toCompletedCandles(await client.getHistoricalData(s.sym, 'NSE', '5minute', from, now), nowMs);
          const idx = candles.findIndex((k) => k.t === target);
          if (idx < 0) { waiting = true; return; }
          const today = candles.filter((k) => k.t >= dayOpenMs && k.t <= target);
          if (today.length === 0) return;
          const k = candles[idx];
          const cumVol = today.reduce((sum, x) => sum + x.v, 0);
          const b = base.get(s.sym)!;
          const pace = (cumVol / (elapsedMin / MINUTES_PER_SESSION)) / b.avgDayVol!;
          const minDropPx = b.prevClose * (1 - RANGE_FB_MIN_DROP_FROM_PREV_CLOSE_PCT / 100);
          if (k.c < s.lo5 && k.c < k.o && k.c <= minDropPx && pace >= RANGE_FB_MIN_VOL_PACE) {
            const mv = await this.minuteCloseAndVwap(state, client, s.sym, dayOpenMs, closeMs);
            if (!mv) { waiting = true; return; }
            if (k.c < mv.vwap) signals.push({ s, candles, idx, pace, vwap: mv.vwap });
          }
        } catch (e: any) {
          this.logger.warn(`[${state.strategyId}] ${s.sym} 5m history failed (range fallback): ${e?.message || e}`);
          waiting = true;
        }
      }));
    }
    if (waiting && signals.length === 0 && nowMs - closeMs < FADE_CANDLE_WAIT_MS) return;
    rw.checkedThrough = target;
    if (signals.length === 0) return;

    signals.sort((a, b) => {
      const aShort = liveOi?.get(a.s.sym)?.buildup === 'SHORT_BUILDUP' ? 1 : 0;
      const bShort = liveOi?.get(b.s.sym)?.buildup === 'SHORT_BUILDUP' ? 1 : 0;
      return bShort !== aShort ? bShort - aShort : b.pace - a.pace;
    });
    for (const g of signals) {
      if (state.positions.length > 0 || this.fadeTrades(state) >= cfg.maxPositions || state.stopping || state.uncertainEntry) break;
      if (nowMs + (Date.now() - scanStartedAt) - closeMs > FADE_MAX_ENTRY_DELAY_MS) {
        this.log(state, `⏭ ${g.s.sym} tight 5D breakdown signal is over ${FADE_MAX_ENTRY_DELAY_MS / 60_000} min old — not entering late.`);
        break;
      }
      const k = g.candles[g.idx];
      const f = g.candles[0];
      this.log(state, `📉 [5D RANGE BREAKDOWN] ${g.s.sym} ${hhmmOf(closeMs)} red close ₹${k.c} < 5D low ₹${g.s.lo5.toFixed(2)} & VWAP ₹${g.vwap.toFixed(2)} (5D range ${g.s.rng5Pct.toFixed(1)}%), volume pace ${g.pace.toFixed(1)}x usual`);
      logSignal('SETUP', state.strategyId, { engine: 'STOCKS_IN_PLAY', setup: 'FADE', event: 'RANGE_FALLBACK_SIGNAL', symbol: g.s.sym, side: 'SHORT', candle: k, lo5: g.s.lo5, vwap: g.vwap, rng5Pct: g.s.rng5Pct, pace: g.pace, isPaper: state.isPaperTrade });
      const b = base.get(g.s.sym)!;
      const cand: Candidate = {
        symbol: g.s.sym, side: 'SHORT', level: g.s.lo5, stopDist: 0, rvol: g.pace, tick: b.tick || 0.05,
        first: { o: f.o, h: f.h, l: f.l, c: f.c, v: f.v }, ltp: null, ltpAt: 0, done: false,
        candles: g.candles, candlesAt: Date.now(), checkedThrough: k.t, armedUntil: 0, stopLevel: 0, crossSeen: new Set(),
        upperCircuit: g.s.upper, lowerCircuit: g.s.lower, rangeFallback: true,
      };
      try { await this.tickerService.subscribeSymbol(state.brokerAccountId, cand.symbol); state.subscribed.add(cand.symbol); } catch { /* REST prices cover it */ }
      state.marginCheck = this.checkMargins(state, client, [{ symbol: cand.symbol, side: 'SHORT', price: k.c, tick: cand.tick }]).catch(() => undefined);
      await this.refreshCandidateLtp(state, client, cand);
      await this.enterTrade(state, client, cand, now);
    }
    if (state.positions.length > 0 || this.fadeTrades(state) >= cfg.maxPositions) {
      rw.done = true;
      rw.active = false;
    }
  }

  /** Tight 5D breakdown quote screen: stocks near/below 5-day low on elevated pace, excluding stocks near lower circuit. */
  private async rangeScreen(state: EngineState, kite: any, pool: [string, Baseline][], elapsedMin: number): Promise<RangeScreened[] | null> {
    const screened: RangeScreened[] = [];
    for (let i = 0; i < pool.length; i += 500) {
      const part = pool.slice(i, i + 500);
      let q: Record<string, any>;
      try {
        q = await kite.getQuote(part.map(([s]) => `NSE:${s}`));
      } catch (e: any) {
        this.logger.warn(`[${state.strategyId}] Range fallback quotes failed: ${e?.message || e}`);
        return null;
      }
      for (const [sym, b] of part) {
        const x = q[`NSE:${sym}`];
        const last = Number(x?.last_price) || 0, vol = Number(x?.volume) || 0, avgPx = Number(x?.average_price) || 0;
        if (!(last > 0) || !(vol > 0)) continue;
        const lo5 = b.range5Low!;
        if (last > lo5 * 1.003) continue;
        if (last > b.prevClose * (1 - (RANGE_FB_MIN_DROP_FROM_PREV_CLOSE_PCT - 0.2) / 100)) continue;
        if (avgPx > 0 && last > avgPx * 1.003) continue;
        const pace = (vol / (elapsedMin / MINUTES_PER_SESSION)) / b.avgDayVol!;
        if (pace < RANGE_FB_MIN_VOL_PACE * 0.85) continue;
        const lower = Number(x?.lower_circuit_limit) || 0;
        if (lower > 0 && (last - lower) / last < RANGE_FB_MIN_CIRCUIT_ROOM) continue;
        screened.push({ sym, pace, lo5, rng5Pct: b.range5Pct!, upper: Number(x?.upper_circuit_limit) || 0, lower });
      }
    }
    return screened.sort((a, b) => b.pace - a.pace);
  }

  // ── FADE run-up short add-on (5m closes 09:30..10:15) ──────────────────────

  /** Trades today that count against the fade's own cap (an opened run-up add-on trade does not). */
  private fadeTrades(state: EngineState): number {
    return Math.max(0, state.tradesToday - (state.runBooked ?? 0));
  }

  private fadeSideTrades(state: EngineState, side: Side): number {
    return Math.max(0, state.sideTrades[side] - (side === 'SHORT' ? state.runBooked ?? 0 : 0));
  }

  /** The run-up add-on may still trade today (on, its trade not used, the 10:15 close not long past). */
  private runOpen(state: EngineState, now: Date): boolean {
    const r = state.run;
    if (!r || r.done || state.stopping || !state.config.runShort) return false;
    if ((state.runTradesToday ?? 0) >= RUN_MAX_TRADES) return false;
    return now.getTime() <= new Date(`${getIstDateStr(now)}T09:15:00.000+05:30`).getTime() + (RUN_LAST_CANDLE_HHMM + 5 - FADE_FIRST_CANDLE_HHMM) * 60_000 + FADE_CANDLE_WAIT_MS;
  }

  private runFile(strategyId: string, day: string) {
    return path.join(process.env.SIP_STATE_DIR || path.join(process.cwd(), 'logs', 'stocks-in-play'), `run-${strategyId}-${day}.json`);
  }

  /** Stocks the run-up add-on sent an entry for today (read at start, so a restart neither re-trades it nor gives its slot to the fade). */
  private readRunSymbols(strategyId: string): Set<string> {
    try {
      const list = JSON.parse(fs.readFileSync(this.runFile(strategyId, getIstDateStr(new Date())), 'utf8'));
      return new Set(Array.isArray(list) ? list.map(String) : []);
    } catch {
      return new Set();
    }
  }

  /** Counts a run-up add-on entry as sent and saves its stock for a restart. */
  private noteRunSent(state: EngineState, symbol: string) {
    state.runTradesToday = (state.runTradesToday ?? 0) + 1;
    try {
      const file = this.runFile(state.strategyId, getIstDateStr(new Date()));
      const list = Array.from(new Set([...this.readRunSymbols(state.strategyId), symbol]));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(list));
    } catch (e: any) {
      this.logger.warn(`[${state.strategyId}] Could not save the run-up add-on trade: ${e?.message || e}`);
    }
  }

  /**
   * Run-up short add-on (runShort), on each 5m close 09:30..10:15: one batch of quotes screens every liquid stock for a
   * day high >= RUN_MIN_UP_PCT above today's open and today's volume >= RUN_MIN_VOL_X x usual for that time; the biggest
   * run-ups (at most RUN_MAX_SHORTLIST) then get their 5m history, and the rule is checked on the candles themselves:
   * the high since the open >= RUN_MIN_UP_PCT above the open, the volume since the open >= RUN_MIN_VOL_X x avgCumVol for
   * that candle, and fadeShortTrigger on the candle that just closed. Several on one close: the highest volume first.
   * Fade candidates still being watched, stocks already traded or held today and NSE ASM/GSM stocks are skipped.
   */
  private async checkRunSignals(state: EngineState, client: any, now: Date) {
    const r = state.run!;
    const cfg = state.config;
    if ((state.runTradesToday ?? 0) >= RUN_MAX_TRADES) { r.done = true; return; }
    const nowMs = now.getTime();
    const dayOpenMs = new Date(`${getIstDateStr(now)}T09:15:00.000+05:30`).getTime();
    const firstStart = dayOpenMs + (RUN_FIRST_CANDLE_HHMM - FADE_FIRST_CANDLE_HHMM) * 60_000;
    const lastStart = dayOpenMs + (RUN_LAST_CANDLE_HHMM - FADE_FIRST_CANDLE_HHMM) * 60_000;
    const hhmmOf = (ms: number) => { const m = getIstHhmm(new Date(ms)); return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`; };
    if (r.checkedThrough >= lastStart || nowMs > lastStart + FIVE_MIN_MS + FADE_CANDLE_WAIT_MS) {
      r.done = true;
      this.log(state, `🏁 Run-up short add-on: its window (09:30–10:15 closes) is over — no add-on trade today.`);
      return;
    }
    const closedStart = Math.floor((nowMs - FADE_SETTLE_MS) / FIVE_MIN_MS) * FIVE_MIN_MS - FIVE_MIN_MS;
    if (closedStart < firstStart) return;
    const target = Math.min(closedStart, lastStart);
    if (r.checkedThrough >= target) return;
    const closeMs = target + FIVE_MIN_MS;
    if (nowMs - closeMs > FADE_MAX_ENTRY_DELAY_MS) {
      r.checkedThrough = target;
      this.log(state, `⏭ Run-up add-on: the ${hhmmOf(closeMs)} close was seen over ${FADE_MAX_ENTRY_DELAY_MS / 60_000} min late — waiting for the next close.`);
      return;
    }
    // An earlier entry of unknown outcome blocks every new entry; retried on the next tick while the close is fresh.
    if (state.uncertainEntry) return;

    const j = Math.round((target - dayOpenMs) / FIVE_MIN_MS);
    const base = state.baselines!;
    const kite = client['kite'] || client;
    const watchedByFade = new Set((state.candidates ?? []).filter((c) => !c.done).map((c) => c.symbol));
    const held = new Set(state.positions.map((p) => normalizeSymbol(p.symbol)));
    const surv = state.surveillance;
    const pool = Array.from(base.entries()).filter(([s, b]) =>
      b.avgValueCr >= cfg.minAvgValueCr && b.prevClose >= cfg.minPrice && (b.avgCumVol?.[j] ?? 0) > 0
      && !state.tradedSymbols.has(s) && !watchedByFade.has(s) && !held.has(s) && !surv?.bySymbol.has(s));

    // Screen: quotes for the whole pool (500 per call), once per close. A little slack: the candles decide below.
    if (r.screen?.target !== target) {
      const list = await this.runScreen(state, kite, pool, j);
      if (!list) return; // retried on the next tick while the close is fresh
      r.screen = { target, list };
    }
    const shortlist = r.screen.list.slice(0, RUN_MAX_SHORTLIST);

    // The rule on the candles: high and volume since the open through this candle, then the overbought rollover.
    const signals: { s: RunScreened; candles: FadeCandle[]; idx: number; trigger: FadeTrigger; upPct: number; volX: number; open: number; hi: number }[] = [];
    let waiting = false;
    for (let i = 0; i < shortlist.length; i += 3) {
      await Promise.all(shortlist.slice(i, i + 3).map(async (s) => {
        const cached = r.hist.get(s.sym);
        let candles = cached?.candles ?? null;
        if (!(cached && cached.at >= closeMs + FADE_SETTLE_MS && cached.candles.some((k) => k.t === target))) {
          const from = new Date(dayOpenMs);
          if (!cached) from.setDate(from.getDate() - FADE_HISTORY_DAYS);
          try {
            const fresh = toCompletedCandles(await client.getHistoricalData(s.sym, 'NSE', '5minute', from, new Date()), Date.now());
            candles = cached ? [...cached.candles.filter((k) => k.t < dayOpenMs), ...fresh.filter((k) => k.t >= dayOpenMs)] : fresh;
            r.hist.set(s.sym, { candles, at: Date.now() });
          } catch (e: any) {
            this.logger.warn(`[${state.strategyId}] ${s.sym} 5m history failed (run-up add-on): ${e?.message || e}`);
            waiting = true;
            return;
          }
        }
        const idx = candles!.findIndex((k) => k.t === target);
        if (idx < 0) { waiting = true; return; }
        const today = candles!.filter((k) => k.t >= dayOpenMs && k.t <= target);
        if (today.length === 0 || today[0].t !== dayOpenMs || idx < FADE_MIN_HISTORY) return;
        const open = today[0].o;
        const hi = Math.max(...today.map((k) => k.h));
        const volX = today.reduce((a, k) => a + k.v, 0) / base.get(s.sym)!.avgCumVol![j];
        const upPct = (hi / open - 1) * 100;
        if (upPct < RUN_MIN_UP_PCT || volX < RUN_MIN_VOL_X) return;
        const trigger = fadeShortTrigger(candles!, idx);
        if (trigger) signals.push({ s, candles: candles!, idx, trigger, upPct, volX, open, hi });
      }));
    }
    // A candle Kite has not published yet: try again shortly, unless it has been waited for long enough.
    if (waiting && signals.length === 0 && nowMs - closeMs < FADE_CANDLE_WAIT_MS) return;
    r.checkedThrough = target;
    if (signals.length === 0) return;
    await this.enterRunSignal(state, client, signals, closeMs, dayOpenMs, base);
    if ((state.runTradesToday ?? 0) >= RUN_MAX_TRADES) r.done = true;
  }

  /** Run-up add-on quote screen of one close: biggest run-ups first; null when the quotes could not be read. */
  private async runScreen(state: EngineState, kite: any, pool: [string, Baseline][], j: number): Promise<RunScreened[] | null> {
    const screened: RunScreened[] = [];
    for (let i = 0; i < pool.length; i += 500) {
      const part = pool.slice(i, i + 500);
      let q: Record<string, any>;
      try {
        q = await kite.getQuote(part.map(([s]) => `NSE:${s}`));
      } catch (e: any) {
        this.logger.warn(`[${state.strategyId}] Run-up add-on quotes failed: ${e?.message || e}`);
        return null;
      }
      for (const [sym, b] of part) {
        const x = q[`NSE:${sym}`];
        const open = Number(x?.ohlc?.open) || 0, high = Number(x?.ohlc?.high) || 0, last = Number(x?.last_price) || 0, vol = Number(x?.volume) || 0;
        if (!(open > 0) || !(high > 0)) continue;
        const upPct = (high / open - 1) * 100;
        if (upPct < RUN_MIN_UP_PCT - 0.25 || vol < RUN_MIN_VOL_X * b.avgCumVol![j] * 0.8) continue;
        const upper = Number(x?.upper_circuit_limit) || 0;
        // A short close to the upper circuit may not be coverable (as for the fade).
        if (upper > 0 && last > 0 && (upper - last) / last < FADE_MIN_CIRCUIT_ROOM) continue;
        screened.push({ sym, upPct, high, upper, lower: Number(x?.lower_circuit_limit) || 0 });
      }
    }
    return screened.sort((a, b) => b.upPct - a.upPct);
  }

  /** Run-up add-on: logs the signals of one close and enters the first one Zerodha takes (highest volume first). */
  private async enterRunSignal(
    state: EngineState, client: any,
    signals: { s: RunScreened; candles: FadeCandle[]; idx: number; trigger: FadeTrigger; upPct: number; volX: number; open: number; hi: number }[],
    closeMs: number, dayOpenMs: number, base: Map<string, Baseline>,
  ) {
    const hhmmOf = (ms: number) => { const m = getIstHhmm(new Date(ms)); return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`; };
    signals.sort((a, b) => b.volX - a.volX);
    for (const g of signals) {
      if ((state.runTradesToday ?? 0) >= RUN_MAX_TRADES || state.stopping || state.uncertainEntry) break;
      if (Date.now() - closeMs > FADE_MAX_ENTRY_DELAY_MS) {
        this.log(state, `⏭ ${g.s.sym} run-up short signal is over ${FADE_MAX_ENTRY_DELAY_MS / 60_000} min old — not entering late.`);
        break;
      }
      const k = g.candles[g.idx];
      const rd = fadeReadings(g.candles, g.idx)!;
      const why: Record<FadeTrigger, string> = {
        MFI: `MFI fell back to ${rd.mfi.toFixed(1)} from above 80`,
        STOCH: `Stochastic %K ${rd.stochK.toFixed(1)} crossed under %D ${rd.stochD.toFixed(1)} from above 80`,
        BB: `closed ₹${k.c} back under the upper Bollinger band ₹${rd.bbUpper.toFixed(2)}`,
        CMF: `CMF fell to ${rd.cmf.toFixed(3)} (below -0.1)`,
      };
      this.log(state, `📉 [RUN-UP SHORT] ${g.s.sym} ${hhmmOf(closeMs)} close ₹${k.c} — up ${g.upPct.toFixed(1)}% from today's open ₹${g.open} (high ₹${g.hi}), volume ${g.volX.toFixed(1)}x usual so far, ${why[g.trigger]}`);
      logSignal('SETUP', state.strategyId, { engine: 'STOCKS_IN_PLAY', setup: 'FADE', event: 'RUN_SIGNAL', symbol: g.s.sym, side: 'SHORT', trigger: g.trigger, candle: k, readings: rd, upPct: g.upPct, volX: g.volX, isPaper: state.isPaperTrade });
      const f = g.candles.find((x) => x.t === dayOpenMs)!;
      const c: Candidate = {
        symbol: g.s.sym, side: 'SHORT', level: k.c, stopDist: 0, rvol: g.volX, tick: base.get(g.s.sym)!.tick || 0.05,
        first: { o: f.o, h: f.h, l: f.l, c: f.c, v: f.v }, ltp: null, ltpAt: 0, done: false, candles: g.candles, candlesAt: Date.now(), checkedThrough: g.candles[g.idx].t,
        armedUntil: 0, stopLevel: 0, crossSeen: new Set(), seenHigh: g.s.high, upperCircuit: g.s.upper, lowerCircuit: g.s.lower, run: true,
      };
      try { await this.tickerService.subscribeSymbol(state.brokerAccountId, c.symbol); state.subscribed.add(c.symbol); } catch { /* REST prices cover it */ }
      // Zerodha's intraday leverage for this stock (also refuses 1x / not-allowed stocks); the entry waits for it briefly.
      state.marginCheck = this.checkMargins(state, client, [{ symbol: c.symbol, side: 'SHORT', price: k.c, tick: c.tick }]).catch(() => undefined);
      await this.refreshCandidateLtp(state, client, c);
      await this.enterTrade(state, client, c, new Date(), { run: true });
    }
  }

  /**
   * FADE re-entry: on each 5m close after the stop-out (up to the 11:30 close), compare that close with the session
   * VWAP of today's 1m closes. Back below it (long: above) = enter the same stock again at market, as in the backtest.
   */
  private async checkFadeReentry(state: EngineState, client: any, now: Date) {
    const w = state.reentry;
    if (!w || state.stopping) return;
    const cfg = state.config;
    const nowMs = now.getTime();
    const dayOpenMs = new Date(`${getIstDateStr(now)}T09:15:00.000+05:30`).getTime();
    const lastCloseMs = dayOpenMs + (FADE_REENTRY_LAST_CLOSE_HHMM - FADE_FIRST_CANDLE_HHMM) * 60_000;
    const hhmmOf = (ms: number) => { const m = getIstHhmm(new Date(ms)); return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`; };
    const end = (msg: string) => {
      state.reentry = null;
      this.log(state, msg);
      if (state.positions.length === 0 && !state.completeReason) state.completeReason = `🏁 Fade trade${state.tradesToday > 1 ? 's' : ''} done for today. Strategy completed.`;
    };
    // The latest 5m candle that closed at least FADE_SETTLE_MS ago; only candles closing after the stop's minute count.
    const closeMs = Math.floor((nowMs - FADE_SETTLE_MS) / FIVE_MIN_MS) * FIVE_MIN_MS;
    if (closeMs > lastCloseMs) {
      end(`⏭ ${w.symbol}: no 5m close back ${w.side === 'SHORT' ? 'below' : 'above'} VWAP by 11:30 — no re-entry today.`);
      return;
    }
    if (closeMs <= Math.floor(w.stopAtMs / 60_000) * 60_000 + 60_000 || closeMs <= w.checkedClose) return;
    if (nowMs - closeMs > FADE_MAX_ENTRY_DELAY_MS) {
      w.checkedClose = closeMs;
      this.log(state, `⏭ ${w.symbol} re-entry: the ${hhmmOf(closeMs)} close was seen over ${FADE_MAX_ENTRY_DELAY_MS / 60_000} min late — waiting for the next close.`);
      return;
    }
    if (state.uncertainEntry || state.positions.some((p) => p.symbol === w.symbol)) return;
    const c = state.candidates?.find((x) => x.symbol === w.symbol && x.side === w.side);
    if (!c) {
      end(`⚠ ${w.symbol}: its candidate data is gone — no re-entry.`);
      return;
    }
    const m = await this.minuteCloseAndVwap(state, client, w.symbol, dayOpenMs, closeMs);
    if (!m) {
      if (nowMs - closeMs >= FADE_CANDLE_WAIT_MS) {
        w.checkedClose = closeMs;
        this.log(state, `⚠ ${w.symbol}: Kite has no 1m candles up to the ${hhmmOf(closeMs)} close yet — re-entry check skipped for that close.`);
      }
      return; // retried on the next tick
    }
    w.checkedClose = closeMs;
    const back = w.side === 'SHORT' ? m.close < m.vwap : m.close > m.vwap;
    if (!back) {
      this.log(state, `ℹ ${w.symbol} re-entry: ${hhmmOf(closeMs)} close ₹${m.close} is still ${w.side === 'SHORT' ? 'above' : 'below'} VWAP ₹${m.vwap.toFixed(2)} — waiting.`);
      return;
    }
    if (state.reentriesToday >= cfg.fadeReentries) {
      end(`ℹ ${w.symbol}: no re-entry — the ${cfg.fadeReentries} for today are used.`);
      return;
    }
    state.reentry = null;
    const n = state.reentriesToday + 1;
    this.log(state, `${w.side === 'SHORT' ? '📉' : '📈'} [FADE RE-ENTRY ${n}/${cfg.fadeReentries}] ${w.symbol} ${hhmmOf(closeMs)} close ₹${m.close} back ${w.side === 'SHORT' ? 'below' : 'above'} VWAP ₹${m.vwap.toFixed(2)} after the stop-out.`);
    logSignal('SETUP', state.strategyId, { engine: 'STOCKS_IN_PLAY', setup: 'FADE', event: 'REENTRY', symbol: w.symbol, side: w.side, close: m.close, vwap: m.vwap, reentry: n, isPaper: state.isPaperTrade });
    // The long's chase guard measures from this close (not the first-candle high it first broke).
    c.level = m.close;
    await this.refreshCandidateLtp(state, client, c);
    const before = state.reentriesToday;
    await this.enterTrade(state, client, c, new Date(), { reentry: true });
    if (state.reentriesToday === before && state.positions.length === 0 && !state.uncertainEntry && !state.completeReason) {
      state.completeReason = `🏁 Fade re-entry in ${w.symbol} not taken. Strategy completed.`;
    }
  }

  /** The close of the last 1m candle before `untilMs` and the session VWAP of today's 1m closes up to it; null when that candle is not published yet. */
  private async minuteCloseAndVwap(state: EngineState, client: any, symbol: string, dayOpenMs: number, untilMs: number): Promise<{ close: number; vwap: number } | null> {
    try {
      const raw: any[] = await client.getHistoricalData(symbol, 'NSE', 'minute', new Date(dayOpenMs), new Date(untilMs));
      let pv = 0, vv = 0, close = 0, lastT = 0;
      for (const k of raw || []) {
        const t = new Date(k.date).getTime();
        if (t < dayOpenMs || t >= untilMs) continue;
        const cl = Number(k.close), v = Number(k.volume) || 0;
        if (!(cl > 0)) continue;
        pv += cl * v;
        vv += v;
        if (t > lastT) { lastT = t; close = cl; }
      }
      if (lastT < untilMs - 60_000 || !(vv > 0)) return null;
      return { close, vwap: pv / vv };
    } catch (e: any) {
      this.logger.warn(`[${state.strategyId}] ${symbol} 1m history failed: ${e?.message || e}`);
      return null;
    }
  }

  // ── TREND signals (5m closes 09:25..14:30) and the crossback exit ──────────

  /**
   * TREND: on each 5m close, every 15/40 EMA crossover since the last check is recorded; only each side's FIRST one
   * of the day counts (as in the backtest), and it is traded only on the candle that just closed, on the VWAP side,
   * with the gap (withGapOnly). Market entry right after the close.
   */
  private async checkTrendSignals(state: EngineState, client: any, now: Date) {
    if (state.stopping || !state.candidates) return;
    const cfg = state.config;
    const nowMs = now.getTime();
    const dayOpenMs = new Date(`${getIstDateStr(now)}T09:15:00.000+05:30`).getTime();
    const firstStart = dayOpenMs + (TREND_FIRST_CANDLE_HHMM - FADE_FIRST_CANDLE_HHMM) * 60_000;
    const lastStart = dayOpenMs + (TREND_LAST_CANDLE_HHMM - FADE_FIRST_CANDLE_HHMM) * 60_000;
    const live = state.candidates.filter((c) => !c.done);

    if (state.tradesToday >= cfg.maxPositions || nowMs > lastStart + FIVE_MIN_MS + FADE_CANDLE_WAIT_MS) {
      for (const c of live) c.done = true;
      if (state.positions.length === 0 && !state.completeReason) {
        state.completeReason = state.tradesToday >= cfg.maxPositions
          ? `⛔ Max ${cfg.maxPositions} trade(s) done for today. Strategy completed.`
          : `🏁 No tradable 15/40 EMA crossover on the watched stock(s) by the 14:30 close — no trade today. Strategy completed.`;
      }
      return;
    }
    if (live.length === 0) {
      if (state.positions.length === 0 && !state.completeReason) state.completeReason = `🏁 Every watched stock has used its crossovers for today. Strategy completed.`;
      return;
    }

    const closedStart = Math.floor((nowMs - FADE_SETTLE_MS) / FIVE_MIN_MS) * FIVE_MIN_MS - FIVE_MIN_MS;
    if (closedStart < firstStart) return;
    const target = Math.min(closedStart, lastStart);
    const closeMs = target + FIVE_MIN_MS;
    const pending = live.filter((c) => c.checkedThrough < target);
    if (pending.length === 0) return;
    const hhmmOf = (ms: number) => { const m = getIstHhmm(new Date(ms)); return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`; };
    const tooLate = nowMs - closeMs > FADE_MAX_ENTRY_DELAY_MS;

    const signals: { c: Candidate; side: Side; r: NonNullable<ReturnType<typeof trendReadings>> }[] = [];
    for (let i = 0; i < pending.length; i += 3) {
      await Promise.all(pending.slice(i, i + 3).map(async (c) => {
        const haveFresh = !!c.candles && c.candlesAt >= closeMs + FADE_SETTLE_MS && c.candles.some((k) => k.t === target);
        if (!haveFresh) {
          const got = await this.fetchCandles(state, client, c.symbol, c.candles, dayOpenMs);
          if (!got) return; // retried on the next tick
          c.candles = got;
          c.candlesAt = Date.now();
        }
        const k = c.candles!;
        const idx = k.findIndex((x) => x.t === target);
        if (idx < 0) {
          if (nowMs - closeMs >= FADE_CANDLE_WAIT_MS) {
            c.checkedThrough = target;
            this.log(state, `⚠ ${c.symbol}: Kite has no ${hhmmOf(closeMs)} candle yet — skipped for that close.`);
          }
          return;
        }
        if (idx < TREND_SLOW + 1) {
          c.done = true;
          this.log(state, `⚠ ${c.symbol}: only ${idx} earlier 5m candles available (the 40-EMA needs ${TREND_SLOW + 1}) — dropped.`);
          return;
        }
        const b = state.baselines?.get(c.symbol);
        const gap = b && b.prevClose > 0 ? c.first.o / b.prevClose - 1 : 0;
        const tradable = (side: Side) => (side === 'LONG' ? cfg.allowLongs : cfg.allowShorts) && !(cfg.withGapOnly && (side === 'LONG' ? gap < 0 : gap > 0));
        // Every unchecked candle up to the latest close: a crossover on a candle that was missed still uses up its side.
        for (let j = 0; j <= idx; j++) {
          if (k[j].t < firstStart || k[j].t <= c.checkedThrough) continue;
          const r = trendReadings(k, j, dayOpenMs);
          const side = r ? crossSide(r) : null;
          if (!r || !side || c.crossSeen.has(side)) continue;
          c.crossSeen.add(side);
          const at = hhmmOf(k[j].t + FIVE_MIN_MS);
          const what = `15-EMA ₹${r.fast.toFixed(2)} crossed ${side === 'LONG' ? 'above' : 'below'} the 40-EMA ₹${r.slow.toFixed(2)} at the ${at} close ₹${r.close}`;
          if (k[j].t !== target || tooLate) this.log(state, `⏭ ${c.symbol}: ${what} — seen too late to trade; ${side} is done for today.`);
          else if (!(side === 'LONG' ? cfg.allowLongs : cfg.allowShorts)) this.log(state, `ℹ ${c.symbol}: ${what} — ${side} trades are switched off.`);
          else if (!tradable(side)) this.log(state, `ℹ ${c.symbol}: ${what} — not taken: against the ${gap > 0 ? 'gap up' : 'gap down'} (${(gap * 100).toFixed(2)}%).`);
          else {
            // VWAP of the 1m closes, as in the backtest (the 5m one differs a lot after a huge first candle).
            const vwap1m = await this.vwapFromMinutes(state, client, c.symbol, dayOpenMs, target + FIVE_MIN_MS);
            if (vwap1m !== null) r.vwap = vwap1m;
            else this.log(state, `⚠ ${c.symbol}: 1m candles unavailable — using the 5m VWAP ₹${r.vwap.toFixed(2)}.`);
            if (!vwapAgrees(side, r)) this.log(state, `ℹ ${c.symbol}: ${what} — not taken: the close is ${side === 'LONG' ? 'below' : 'above'} VWAP ₹${r.vwap.toFixed(2)}; ${side} is done for today.`);
            else signals.push({ c, side, r });
          }
        }
        c.checkedThrough = target;
        if ((['LONG', 'SHORT'] as Side[]).every((s) => !tradable(s) || c.crossSeen.has(s))) c.done = true;
      }));
    }
    if (tooLate && pending.length > 0) this.log(state, `⏭ The ${hhmmOf(closeMs)} candle closed over ${FADE_MAX_ENTRY_DELAY_MS / 60_000} min ago — too late to act on it; waiting for the next close.`);
    if (signals.length === 0) return;

    // Several on the same close: the highest opening volume first.
    signals.sort((a, b) => b.c.rvol - a.c.rvol);
    for (const s of signals) {
      if (state.tradesToday >= cfg.maxPositions || state.stopping) break;
      if (Date.now() - closeMs > FADE_MAX_ENTRY_DELAY_MS) {
        this.log(state, `⏭ ${s.c.symbol} crossover is over ${FADE_MAX_ENTRY_DELAY_MS / 60_000} min old — not entering late.`);
        continue;
      }
      const long = s.side === 'LONG';
      s.c.side = s.side;
      s.c.level = s.r.close;
      s.c.stopLevel = long ? s.r.dayLow : s.r.dayHigh;
      this.log(state, `${long ? '📈' : '📉'} [TREND SIGNAL] ${s.c.symbol} ${hhmmOf(closeMs)} close ₹${s.r.close} — 15-EMA ₹${s.r.fast.toFixed(2)} crossed ${long ? 'above' : 'below'} the 40-EMA ₹${s.r.slow.toFixed(2)}, close ${long ? 'above' : 'below'} VWAP ₹${s.r.vwap.toFixed(2)} | stop at the day ${long ? 'low' : 'high'} ₹${s.c.stopLevel} | volume ${s.c.rvol.toFixed(1)}x`);
      logSignal('SETUP', state.strategyId, { engine: 'STOCKS_IN_PLAY', setup: 'TREND', event: 'SIGNAL', symbol: s.c.symbol, side: s.side, readings: s.r, rvol: s.c.rvol, isPaper: state.isPaperTrade });
      await this.refreshCandidateLtp(state, client, s.c);
      await this.enterTrade(state, client, s.c, new Date());
    }
  }

  /** Completed 5m candles: today's re-read, earlier sessions kept from `existing` (10 calendar days when there is none). */
  private async fetchCandles(state: EngineState, client: any, symbol: string, existing: FadeCandle[] | null, dayOpenMs: number): Promise<FadeCandle[] | null> {
    const from = new Date(dayOpenMs);
    if (!existing) from.setDate(from.getDate() - FADE_HISTORY_DAYS);
    try {
      const fresh = toCompletedCandles(await client.getHistoricalData(symbol, 'NSE', '5minute', from, new Date()), Date.now());
      return existing ? [...existing.filter((k) => k.t < dayOpenMs), ...fresh.filter((k) => k.t >= dayOpenMs)] : fresh;
    } catch (e: any) {
      this.logger.warn(`[${state.strategyId}] ${symbol} 5m history failed: ${e?.message || e}`);
      return null;
    }
  }

  /** Session VWAP of today's 1m closes before `untilMs`; null when Kite has none. */
  private async vwapFromMinutes(state: EngineState, client: any, symbol: string, dayOpenMs: number, untilMs: number): Promise<number | null> {
    try {
      const raw: any[] = await client.getHistoricalData(symbol, 'NSE', 'minute', new Date(dayOpenMs), new Date(untilMs));
      let pv = 0, vv = 0;
      for (const k of raw || []) {
        const t = new Date(k.date).getTime();
        if (t < dayOpenMs || t >= untilMs) continue;
        const c = Number(k.close), v = Number(k.volume) || 0;
        if (c > 0) { pv += c * v; vv += v; }
      }
      return vv > 0 ? pv / vv : null;
    } catch (e: any) {
      this.logger.warn(`[${state.strategyId}] ${symbol} 1m history failed: ${e?.message || e}`);
      return null;
    }
  }

  /** TREND exit: on each 5m close from the entry candle on, exit at market once the 15-EMA has crossed back over the 40-EMA. */
  private async checkTrendExits(state: EngineState, client: any, now: Date) {
    const nowMs = now.getTime();
    const dayOpenMs = new Date(`${getIstDateStr(now)}T09:15:00.000+05:30`).getTime();
    const closedStart = Math.floor((nowMs - FADE_SETTLE_MS) / FIVE_MIN_MS) * FIVE_MIN_MS - FIVE_MIN_MS;
    for (const p of [...state.positions]) {
      if (!state.positions.includes(p) || p.retryExit) continue;
      if (closedStart < Math.floor(p.openedAt / FIVE_MIN_MS) * FIVE_MIN_MS || closedStart <= p.trendCheckedThrough) continue;
      if (!p.candles?.some((k) => k.t === closedStart)) {
        if (nowMs - p.trendFetchAt < 5000) continue;
        p.trendFetchAt = nowMs;
        const got = await this.fetchCandles(state, client, p.symbol, p.candles, dayOpenMs);
        if (got) p.candles = got;
      }
      const idx = p.candles ? p.candles.findIndex((k) => k.t === closedStart) : -1;
      const closeHhmm = getIstHhmm(new Date(closedStart + FIVE_MIN_MS));
      const at = `${Math.floor(closeHhmm / 60)}:${String(closeHhmm % 60).padStart(2, '0')}`;
      if (idx < 0) {
        if (nowMs - (closedStart + FIVE_MIN_MS) >= FADE_CANDLE_WAIT_MS) {
          p.trendCheckedThrough = closedStart;
          this.log(state, `⚠ ${p.symbol}: Kite has no ${at} candle — the crossback exit is checked again on the next close (the SL stays on the exchange).`);
        }
        continue;
      }
      p.trendCheckedThrough = closedStart;
      const x = crossedBack(p.side, p.candles!, idx);
      if (!x) continue;
      const close = p.candles![idx].c;
      this.log(state, `${p.side === 'LONG' ? '📉' : '📈'} [TREND EXIT] ${p.symbol} ${at} close ₹${close} — the 15-EMA ₹${x.fast.toFixed(2)} crossed back ${p.side === 'LONG' ? 'below' : 'above'} the 40-EMA ₹${x.slow.toFixed(2)} — exiting at market.`);
      await this.exitPosition(state, client, p, 'TREND', p.ltp ?? close);
    }
  }

  /** Fresh price right before a FADE entry (ticks if under 3s old, else REST). */
  private async refreshCandidateLtp(state: EngineState, client: any, c: Candidate) {
    if (c.ltp !== null && Date.now() - c.ltpAt < 3000) return;
    try {
      const ltps: Record<string, number> = await client.getLTP([`NSE:${c.symbol}`]);
      const px = ltps[`NSE:${c.symbol}`];
      if (px && px > 0) notePrice(c, px);
    } catch (e: any) {
      this.logger.warn(`[${state.strategyId}] LTP for ${c.symbol} failed: ${e?.message || e}`);
    }
  }

  // ── OI build-up live (OI_LIVE) ─────────────────────────────────────────────

  /**
   * OI_LIVE, every tick: on each new OI board minute from 09:21 to 11:00, the first F&O stock with a fresh short
   * (long) build-up is entered at market (see oi-live-signals.ts). Every qualifying stock is logged once a day for the
   * later study, traded or not.
   */
  private async checkOiLiveSignals(state: EngineState, client: any, now: Date) {
    const st = state.oiLive!;
    const cfg = state.config;
    if (state.stopping || state.uncertainEntry || state.positions.length > 0) return;
    const hhmm = getIstHhmm(now);
    if (state.tradesToday >= cfg.maxPositions) {
      if (!state.completeReason) state.completeReason = `⛔ Max ${cfg.maxPositions} trade(s) done for today. Strategy completed.`;
      return;
    }
    if (hhmm > OI_LIVE_LAST_HHMM) {
      if (!state.completeReason) state.completeReason = `🏁 No stock qualified (price >= ${OI_LIVE_MIN_PRICE_PCT}% against yesterday's close with futures OI >= ${OI_LIVE_MIN_OI_PCT}% up) by ${hhmmText(OI_LIVE_LAST_HHMM)} — no trade today. Strategy completed.`;
      return;
    }
    if (hhmm < OI_LIVE_FIRST_HHMM) return;

    let board: OiBuildupService | undefined;
    try { board = this.moduleRef?.get(OiBuildupService, { strict: false }); } catch { board = undefined; }
    const snap = board?.liveRows() ?? null;
    if (!snap || snap.day !== getIstDateStr(now)) {
      if (!st.loggedNoBoard && hhmm >= OI_LIVE_FIRST_HHMM + 2) {
        st.loggedNoBoard = true;
        this.log(state, `⚠ The OI build-up board has no reading yet today (it needs the Zerodha login and NSE's futures list) — waiting.`);
      }
      return;
    }
    if (snap.minute <= st.lastMinute || snap.minute < OI_LIVE_FIRST_HHMM) return;
    // A board that stopped updating is not traded on: its prices are old.
    if (hhmm - snap.minute > 2) return;
    st.lastMinute = snap.minute;
    if (snap.base !== 'PREV_DAY') {
      if (!st.loggedBase) {
        st.loggedBase = true;
        this.log(state, `⚠ Yesterday's futures OI from NSE is not loaded (the board measures from today's first reading) — no OI_LIVE trade until it is.`);
      }
      return;
    }
    if (!st.loggedStart) {
      st.loggedStart = true;
      this.log(state, `👀 Watching ${snap.rows.length} F&O stocks on the OI board (OI vs yesterday's close) until ${hhmmText(OI_LIVE_LAST_HHMM)}.`);
    }

    const surv = await this.surveillanceFor(state, 300);
    const exclude = new Set<string>(state.tradedSymbols);
    for (const r of snap.rows) {
      if (surv?.bySymbol.has(r.symbol)) exclude.add(r.symbol);
      if (!state.baselines?.get(r.symbol)) exclude.add(r.symbol);
      if (state.margins.get(r.symbol)?.kind === 'BLOCKED') exclude.add(r.symbol);
    }
    const enrichedRows = snap.rows.map((r) => {
      const b = state.baselines?.get(r.symbol);
      return {
        ...r,
        avgDayVol: b?.avgDayVol,
        atrPct: b && b.prevClose > 0 ? (b.atr / b.prevClose) * 100 : undefined,
      };
    });
    const { picks, skipped } = pickOiLiveSignals(enrichedRows, {
      allowShorts: cfg.allowShorts,
      allowLongs: cfg.allowLongs,
      minPrice: cfg.minPrice,
      requireVwap: cfg.requireVwap,
      minVolumePace: cfg.requireVwap ? OI_LIVE_MIN_PACE : 0,
      minAtrPct: cfg.minAtrPct,
      minuteIst: snap.minute,
      exclude,
    });
    const at = hhmmText(snap.minute);
    // Study log: every qualifying stock, once a day each.
    for (const s of [...picks, ...skipped]) {
      if (st.logged.has(s.symbol)) continue;
      st.logged.add(s.symbol);
      const why = 'reason' in s ? ` — skipped: ${(s as any).reason}` : '';
      this.log(state, `📊 [OI ${at}] ${s.symbol} ${s.side === 'SHORT' ? 'short' : 'long'} build-up: price ${s.priceChgPct >= 0 ? '+' : ''}${s.priceChgPct.toFixed(2)}% vs yesterday, futures OI +${s.oiChgPct.toFixed(1)}%${why}`);
      logSignal('SETUP', state.strategyId, { engine: 'STOCKS_IN_PLAY', setup: 'OI_LIVE', event: 'OI_LIVE_QUALIFIED', minute: at, symbol: s.symbol, side: s.side, ltp: s.ltp, priceChgPct: s.priceChgPct, oiChgPct: s.oiChgPct, bandRoomPct: s.bandRoomPct, skipped: 'reason' in s ? (s as any).reason : null, isPaper: state.isPaperTrade });
    }

    for (const s of picks) {
      if (state.tradesToday >= cfg.maxPositions || state.stopping || state.uncertainEntry || state.positions.length > 0) break;
      const b = state.baselines!.get(s.symbol)!;
      const tick = b.tick || 0.05;
      const row = snap.rows.find((r) => r.symbol === s.symbol);
      const c: Candidate = {
        symbol: s.symbol, side: s.side, level: s.ltp, stopDist: 0, rvol: 0, tick,
        first: { o: s.ltp, h: s.ltp, l: s.ltp, c: s.ltp, v: 0 }, ltp: null, ltpAt: 0, done: false,
        candles: null, candlesAt: 0, checkedThrough: 0, armedUntil: 0, stopLevel: 0, crossSeen: new Set(),
        upperCircuit: row?.upperCircuit ?? 0, lowerCircuit: row?.lowerCircuit ?? 0,
      };
      this.log(state, `${s.side === 'SHORT' ? '📉' : '📈'} [OI_LIVE SIGNAL] ${s.symbol} at the ${at} board reading — ${s.side === 'SHORT' ? 'short' : 'long'} build-up: price ${s.priceChgPct >= 0 ? '+' : ''}${s.priceChgPct.toFixed(2)}% vs yesterday's ₹${row?.prevClose ?? '—'}, futures OI +${s.oiChgPct.toFixed(1)}% vs yesterday${s.bandRoomPct !== null ? ` | ${s.bandRoomPct.toFixed(1)}% from the price band` : ''}`);
      logSignal('SETUP', state.strategyId, { engine: 'STOCKS_IN_PLAY', setup: 'OI_LIVE', event: 'SIGNAL', minute: at, symbol: s.symbol, side: s.side, ltp: s.ltp, priceChgPct: s.priceChgPct, oiChgPct: s.oiChgPct, isPaper: state.isPaperTrade });
      // Zerodha's leverage for this stock (one margin call), the fresh price, and the websocket for the open position.
      state.marginCheck = this.checkMargins(state, client, [{ symbol: s.symbol, side: s.side, price: s.ltp, tick }]).catch(() => undefined);
      await Promise.all([state.marginCheck, this.refreshCandidateLtp(state, client, c)]);
      try { await this.tickerService.subscribeSymbol(state.brokerAccountId, s.symbol); state.subscribed.add(s.symbol); } catch { /* REST prices cover it */ }
      // The price may have moved back since the board read it: still against yesterday by the threshold?
      const px = c.ltp ?? 0;
      const chg = b.prevClose > 0 && px > 0 ? (px / b.prevClose - 1) * 100 : s.priceChgPct;
      if (s.side === 'SHORT' ? chg > -OI_LIVE_MIN_PRICE_PCT : chg < OI_LIVE_MIN_PRICE_PCT) {
        this.log(state, `⏭ ${s.symbol}: now ₹${px.toFixed(2)} (${chg >= 0 ? '+' : ''}${chg.toFixed(2)}% vs yesterday) — back inside ${OI_LIVE_MIN_PRICE_PCT}%, not entering; it may qualify again on a later minute.`);
        st.logged.delete(s.symbol);
        continue;
      }
      await this.enterTrade(state, client, c, new Date());
    }
  }

  // ── OI short build-up (pre-open auction) ───────────────────────────────────

  /**
   * OI flow, every tick from the start (08:50 pre-open auto-start): load yesterday's NSE picks, send the SELL LIMIT in
   * 09:00-09:07, read its auction fill (matched ~09:08), arm the broker SL at 09:15, then the normal position code runs.
   */
  private async tickOi(state: EngineState, client: any, now: Date) {
    const o = state.oi!;
    const hhmm = getIstHhmm(now);
    const open = hhmm >= MARKET_OPEN_HHMM;

    // The exchange takes stop orders only from 09:15; a position that cannot get one is flattened.
    if (open && !state.isPaperTrade) {
      for (const p of [...state.positions]) {
        if (p.slOrderId) continue;
        await this.armStopLoss(state, p);
        if (!p.slOrderId) {
          this.alert(state, `🚨 Broker SL could not be placed for ${p.symbol}. Flattening the position now.`);
          await this.exitPosition(state, client, p, 'NO_PROTECTION', p.ltp ?? p.entryPrice);
        }
      }
    }

    if (state.uncertainEntry) {
      // The pre-open order's reply was lost: no second order and no "window passed" until Zerodha has been read.
    } else if (!o.resolved && !o.orderId) {
      if (hhmm >= OI_ORDER_END_HHMM) {
        this.resolveOi(state, `⏱ The pre-open order window (09:00–09:07) has passed with no order sent today — this setup only trades at the auction price.`);
      } else {
        if (!o.picks) await this.loadOiPicksFor(state, now);
        if (o.picks && !o.resolved) {
          if (hhmm < OI_ORDER_START_HHMM) {
            if (!o.loggedWait) {
              o.loggedWait = true;
              this.log(state, `⏳ Waiting for the pre-open session: the order goes in at 09:00.`);
            }
          } else {
            await this.placeOiOrder(state, client, now);
          }
        }
      }
    } else if (!o.resolved && o.orderId && now.getTime() - o.lastCheck >= OI_ORDER_CHECK_MS) {
      if (state.isPaperTrade) {
        // Paper: the auction fill is the day's opening price, readable once trading starts.
        if (open) {
          o.lastCheck = now.getTime();
          await this.fillPaperOi(state, client, now);
        }
      } else if (hhmm >= OI_ORDER_END_HHMM + 1) {
        o.lastCheck = now.getTime();
        await this.checkOiOrder(state, client, open);
      }
    }

    if (open && o.resolved && state.positions.length === 0 && !state.completeReason) {
      state.completeReason = o.doneReason ?? `🏁 OI short build-up done for today. Strategy completed.`;
    }
  }

  /** Nothing more to send today; `msg` (if any) says why. The day completes once no position is open (from 09:15). */
  private resolveOi(state: EngineState, msg: string | null) {
    const o = state.oi!;
    o.resolved = true;
    state.enteringSymbol = null;
    if (msg) {
      this.log(state, msg);
      o.doneReason = `🏁 Nothing more to trade today. Strategy completed.`;
    }
  }

  private async loadOiPicksFor(state: EngineState, now: Date) {
    const o = state.oi!;
    if (now.getTime() - o.triedAt < 30_000) return;
    o.triedAt = now.getTime();
    try {
      const r = await loadOiPicks(getIstDateStr(now));
      o.signalDay = r.signalDay;
      o.picks = r.picks.filter((p) => !state.tradedSymbols.has(p.symbol));
      if (o.picks.length === 0) {
        this.resolveOi(state, `🏁 No futures short build-up on ${r.signalDay} (a stock down >= 3% with futures OI up 5–80%). Nothing to trade today.`);
        return;
      }
      const top = o.picks.slice(0, 5).map((p, i) => `${i + 1}. ${p.symbol} ${(p.priceChg * 100).toFixed(1)}%, futures OI +${(p.oiChg * 100).toFixed(1)}%, close ₹${p.close}`);
      this.log(state, `📑 Short build-up on ${r.signalDay} (NSE F&O bhavcopy), highest OI rise first: ${top.join(' | ')}${o.picks.length > 5 ? ` (+${o.picks.length - 5} more)` : ''}`);
    } catch (e: any) {
      this.log(state, `⚠ Could not read NSE's end-of-day files (${e?.message || e}) — retrying in 30s.`);
    }
  }

  /** The top pick's SELL LIMIT for the auction (a later pick only when an earlier one cannot be sized or is held elsewhere). */
  private async placeOiOrder(state: EngineState, client: any, now: Date) {
    const o = state.oi!;
    const cfg = state.config;
    if (now.getTime() - o.lastCheck < OI_ORDER_CHECK_MS) return;
    o.lastCheck = now.getTime();

    if (!state.isPaperTrade) {
      const tradesToday = await countTodaysTradesForEntry({ prisma: this.prisma, factory: this.factory, strategyId: state.strategyId, brokerAccountId: state.brokerAccountId, isPaper: false });
      if (tradesToday === null) {
        this.log(state, `⛔ Could not verify today's trade count (Zerodha and DB unreadable) — retrying before sending the order.`);
        return;
      }
      if (tradesToday >= cfg.maxPositions) {
        state.tradesToday = Math.max(state.tradesToday, tradesToday);
        this.resolveOi(state, `⛔ Daily trade limit reached: ${tradesToday}/${cfg.maxPositions} trades already taken today.`);
        return;
      }
    }
    // Sized on the free Zerodha funds (paper: the same funds when logged in, else ₹15,000).
    const cash = await this.liveCash(client);
    if (cash === null && !state.isPaperTrade) {
      this.log(state, `⚠ Could not read the Zerodha margin — retrying rather than sizing blind.`);
      return;
    }
    const slotCapital = cash ?? PAPER_FALLBACK_FUNDS;
    // Zerodha's intraday leverage for every pick, in one call (each stock is asked only once a day).
    await this.checkMargins(state, client, o.picks!.filter((p) => !state.tradedSymbols.has(p.symbol)).map((p) => ({ symbol: p.symbol, side: 'SHORT' as Side, price: p.close, tick: 0.05 })));

    const surv = await this.surveillanceFor(state, 5_000);

    for (const pick of o.picks!) {
      if (state.tradedSymbols.has(pick.symbol)) continue;
      const listed = surv?.bySymbol.get(pick.symbol);
      if (listed) {
        this.log(state, `🚫 ${pick.symbol} not traded — on NSE's surveillance list (${listed}).`);
        continue;
      }
      const m = state.margins.get(pick.symbol);
      if (m?.kind === 'BLOCKED') {
        this.log(state, `⏭ ${pick.symbol} skipped: Zerodha does not allow it intraday (${m.reason}).`);
        continue;
      }
      const lev = m?.kind === 'OK' ? m.leverage : cfg.leverage;
      const levText = leverageText(lev, m?.kind === 'OK' ? 'ZERODHA' : 'FALLBACK');
      let tick = 0.05;
      try { tick = Number(await client.getTickSize(pick.symbol, 'NSE')) || 0.05; } catch { /* default tick */ }
      const limit = roundTo(pick.close * (1 - OI_LIMIT_BELOW_CLOSE), tick, 'up');
      // Sized on yesterday's close; the stop is re-based on the real auction fill.
      const { riskRs } = effectiveRiskRs(cfg, cash ?? PAPER_FALLBACK_FUNDS);
      const qtyByRisk = Math.floor(riskRs / ((pick.close * cfg.stopPct) / 100));
      const qtyByCap = qtyByCapital(slotCapital, lev, pick.close);
      const qty = Math.min(qtyByRisk, qtyByCap);
      if (qty < 1) {
        this.log(state, `⏭ ${pick.symbol} skipped: 1 share needs ₹${(pick.close / lev).toFixed(0)} margin at ${levText} or risks ₹${((pick.close * cfg.stopPct) / 100).toFixed(2)} (capital ₹${slotCapital.toFixed(0)}, max loss ₹${riskRs}).`);
        continue;
      }
      let orderId: string;
      if (state.isPaperTrade) {
        orderId = `PAPER_${Math.random().toString(36).substring(2, 10).toUpperCase()}`;
      } else {
        const holder = symbolHeldByOther(state.strategyId, state.brokerAccountId, pick.symbol);
        if (holder) {
          this.log(state, `⏭ ${pick.symbol}: "${holder}" already has a position in this stock on the same Zerodha account — skipping.`);
          continue;
        }
        state.enteringSymbol = normalizeSymbol(pick.symbol);
        try {
          orderId = await this.placeOrder(state, { symbol: pick.symbol, exchange: 'NSE', product: 'MIS', qty, side: 'SELL', orderType: 'LIMIT', price: limit, intent: 'ENTRY' });
        } catch (e: any) {
          if (isDefiniteRefusal(e)) {
            this.resolveOi(state, `❌ Pre-open order for ${pick.symbol} was not accepted: ${e?.message || e}. No trade today.`);
            return;
          }
          // No clear refusal: the order may be live at Zerodha, so it is looked for before anything else is done.
          o.symbol = pick.symbol;
          o.pick = pick;
          o.limit = limit;
          o.qty = qty;
          o.tick = tick;
          state.tradedSymbols.add(pick.symbol);
          this.markEntryUncertain(state, { symbol: pick.symbol, side: 'SHORT', qty, orderId: null, replyLost: true, candidate: null }, `🚨 The pre-open order for ${pick.symbol} returned an error (${e?.message || e}) but may still be live. Reading Zerodha's order book before doing anything else.`);
          return;
        }
      }
      o.orderId = orderId;
      o.symbol = pick.symbol;
      o.pick = pick;
      o.limit = limit;
      o.qty = qty;
      o.tick = tick;
      o.lastCheck = Date.now();
      state.tradedSymbols.add(pick.symbol);
      this.log(state, `📨 ${state.isPaperTrade ? '[PAPER] ' : ''}Pre-open order sent: SELL ${qty} ${pick.symbol} LIMIT ₹${limit.toFixed(2)} (MIS, ${OI_LIMIT_BELOW_CLOSE * 100}% under yesterday's close ₹${pick.close}) — the auction fills it at the 09:15 opening price if the stock opens at or above the limit (risk allows ${qtyByRisk}, capital allows ${qtyByCap} at ${levText}) | Order ${orderId}`);
      return;
    }
    this.resolveOi(state, `⏭ None of yesterday's short build-up stocks could be traded (see above). No trade today.`);
  }

  /** Live: the order after the auction match; at 09:15 an unfilled order is cancelled (opened under the limit). */
  private async checkOiOrder(state: EngineState, client: any, final: boolean) {
    const o = state.oi!;
    const kite = client['kite'] || client;
    const sym = o.symbol!;
    const id = o.orderId!;
    let ord = await this.readOrder(kite, id);
    if (ord && ord.status === 'COMPLETE' && ord.filledQty > 0 && ord.avgPrice > 0) {
      this.log(state, `✅ Pre-open order ${id} filled in the auction: ${ord.filledQty} @ ₹${ord.avgPrice.toFixed(2)}`);
      await this.openOiPosition(state, client, ord.filledQty, ord.avgPrice, id);
      return;
    }
    if (ord && (ord.status === 'REJECTED' || ord.status === 'CANCELLED')) {
      if (ord.filledQty > 0 && ord.avgPrice > 0) {
        this.log(state, `✅ Pre-open order ${id} ${ord.status} after a part fill: ${ord.filledQty} @ ₹${ord.avgPrice.toFixed(2)}`);
        await this.openOiPosition(state, client, ord.filledQty, ord.avgPrice, id);
        return;
      }
      this.resolveOi(state, `❌ Zerodha ${ord.status === 'REJECTED' ? 'rejected' : 'cancelled'} the pre-open order ${id} for ${sym}${ord.message ? `: ${ord.message}` : ''}. No trade today.`);
      return;
    }
    if (!final) return; // still waiting for the auction match

    // 09:15 and not (fully) filled: the stock opened under the limit. A resting limit must not fill later in the day.
    ord = (await this.cancelOrderUntilFinal(client, id)) ?? ord;
    if (ord && ord.filledQty > 0 && ord.avgPrice > 0) {
      const remainderOpen = !isFinalOrder(ord);
      this.log(state, `✅ Pre-open order ${id}: ${ord.filledQty}/${o.qty} filled @ ₹${ord.avgPrice.toFixed(2)}${remainderOpen ? '; the rest could not be cancelled yet' : ', the rest cancelled'}.`);
      await this.openOiPosition(state, client, ord.filledQty, ord.avgPrice, id, remainderOpen);
      return;
    }
    if (ord && !isFinalOrder(ord)) {
      // A resting limit that could not be cancelled can still fill: stay on it (retried on the next check).
      this.alert(state, `🚨 Pre-open order ${id} for ${sym} could not be cancelled and may still fill. Retrying; check Kite.`);
      return;
    }
    if (!ord) {
      // Order book unreadable: the position book decides whether we are in.
      const pos = await getLiveBrokerPosition(kite, sym, this.logger, { exchange: 'NSE', product: 'MIS' });
      const avg = Number(pos.rawPosition?.average_price) || Number(pos.rawPosition?.sell_price) || 0;
      if (-pos.netQty > 0 && avg > 0) {
        this.log(state, `✅ Pre-open order ${id} confirmed from positions: ${-pos.netQty} qty @ ₹${avg.toFixed(2)}`);
        await this.openOiPosition(state, client, -pos.netQty, avg, id, true);
        return;
      }
      this.resolveOi(state, `🚨 Pre-open order ${id} for ${sym} could not be read from Zerodha and no position is open — check Kite. No trade today.`);
      return;
    }
    this.resolveOi(state, `⏭ ${sym} opened under the ₹${o.limit.toFixed(2)} limit (a gap down of more than ${OI_LIMIT_BELOW_CLOSE * 100}%): no auction fill, order cancelled. No trade today (backtest rule).`);
  }

  /** Paper: fills at the day's opening price when it is at or above the limit (what the auction would have done). */
  private async fillPaperOi(state: EngineState, client: any, now: Date) {
    const o = state.oi!;
    const sym = o.symbol!;
    if (getIstHhmm(now) === MARKET_OPEN_HHMM && now.getTime() % 60_000 < 3000) return; // let the open print settle
    let openPx = 0;
    try {
      const kite = client['kite'] || client;
      const q = await kite.getQuote([`NSE:${sym}`]);
      openPx = Number(q?.[`NSE:${sym}`]?.ohlc?.open) || 0;
    } catch { /* retried on the next check */ }
    if (!(openPx > 0)) {
      if (getIstHhmm(now) >= MARKET_OPEN_HHMM + 2) this.resolveOi(state, `⚠ [PAPER] No opening price for ${sym} — no paper trade today.`);
      return;
    }
    if (openPx < o.limit) {
      this.resolveOi(state, `⏭ [PAPER] ${sym} opened at ₹${openPx.toFixed(2)}, under the ₹${o.limit.toFixed(2)} limit — no auction fill. No trade today (backtest rule).`);
      return;
    }
    await this.openOiPosition(state, client, o.qty, openPx, o.orderId!);
  }

  private async openOiPosition(state: EngineState, client: any, qty: number, price: number, orderId: string, remainderOpen = false) {
    const o = state.oi!;
    const cfg = state.config;
    const sym = o.symbol!;
    if (!(o.tick > 0)) {
      try { o.tick = Number(await client.getTickSize(sym, 'NSE')) || 0.05; } catch { o.tick = 0.05; }
    }
    const stopDist = (price * cfg.stopPct) / 100;
    const sl = roundTo(price + stopDist, o.tick, 'up');
    // Target rounded toward the entry, so it is never further than targetR x the stop.
    const target = cfg.targetR > 0 ? roundTo(price - cfg.targetR * stopDist, o.tick, 'up') : null;
    state.tradedSymbols.add(sym);
    state.tradesToday++;
    state.sideTrades.SHORT++;
    const p: OpenPosition = {
      symbol: sym, side: 'SHORT', entryPrice: price, qty, sl, target, stopDist, beDone: true, lastBeAttempt: 0, lockedR: null, bestR: 0, tick: o.tick, rvol: null,
      slOrderId: null, openedAt: Date.now(), ltp: price, ltpAt: 0, slBreachAt: null, retryExit: null, lastExitAttempt: 0, lastOrdersCheck: 0, lastBrokerPosCheck: 0,
      candles: null, trendCheckedThrough: 0, trendFetchAt: 0,
      pendingEntry: remainderOpen ? { orderId, filledQty: qty, lastCheck: 0, cancelAfter: 0 } : null,
    };
    state.positions.push(p);
    this.resolveOi(state, null);
    this.log(state, `📋 Placed Trade: NSE:${sym} — SHORT Entry: ₹${price.toFixed(2)} | Qty: ${qty} | SL: ₹${sl.toFixed(2)} (risk ₹${((sl - price) * qty).toFixed(2)}) | Target ₹${target !== null ? target.toFixed(2) : '—'} | else 15:05 | Pre-open auction fill (limit ₹${o.limit.toFixed(2)}) | Trade ${state.tradesToday}/${cfg.maxPositions} | Order ${orderId}`);
    logSignal('ENTRY', state.strategyId, { engine: 'STOCKS_IN_PLAY', setup: 'OI', symbol: sym, side: 'SHORT', level: o.limit, entry: price, sl, target, qty, oiChg: o.pick?.oiChg, priceChg: o.pick?.priceChg, signalDay: o.signalDay, isPaper: state.isPaperTrade });
    try { await this.tickerService.subscribeSymbol(state.brokerAccountId, sym); } catch { /* REST prices cover it */ }
    if (state.isPaperTrade) {
      await this.recordPaperOrder(state, sym, 'SELL', qty, price, orderId, 'MARKET', 'COMPLETE');
      await this.recordPaperOrder(state, sym, 'BUY', qty, sl, `${orderId}_SL`, 'SL', 'OPEN', sl);
      p.slOrderId = `${orderId}_SL`;
    } else if (getIstHhmm(new Date()) >= MARKET_OPEN_HHMM) {
      await this.armStopLoss(state, p);
      if (!p.slOrderId) {
        this.alert(state, `🚨 Broker SL could not be placed for ${sym}. Flattening the position now.`);
        await this.exitPosition(state, client, p, 'NO_PROTECTION', price);
      }
    } else {
      this.log(state, `🛡 The broker SL goes in at 09:15 (the exchange takes no stop orders in the pre-open session).`);
    }
  }

  /**
   * After a restart: an OI order already sent today is followed up, never sent twice. A still-pending pre-open order
   * counts as today's trade in recoverTodaysTrades, so it is un-counted here: otherwise the start would complete the
   * strategy and the order would fill at ~09:08 with nobody watching it.
   */
  private async recoverOiOrder(state: EngineState) {
    const o = state.oi!;
    const done = () => {
      o.resolved = true;
      o.doneReason = `🏁 Today's OI short is done. Strategy completed.`;
    };
    if (state.positions.length > 0) return done(); // filled and re-adopted (the SL is armed from 09:15)
    if (state.isPaperTrade) {
      if (state.tradesToday > 0) done(); // a paper order is only saved once filled
      return;
    }
    const sent: any = await this.prisma.order.findFirst({
      where: { ...strategyOrderWhere(state.strategyId), createdAt: { gte: istDayStart() }, isPaperTrade: false, side: 'SELL' },
      orderBy: { createdAt: 'asc' },
      select: { symbol: true, brokerOrderId: true, price: true, qty: true },
    }).catch(() => null);
    if (!sent?.brokerOrderId) {
      if (state.tradesToday > 0) done();
      return;
    }
    const client = await this.getClient(state);
    const ord = client ? await this.readOrder(client['kite'] || client, sent.brokerOrderId) : null;
    if (ord && ['COMPLETE', 'REJECTED', 'CANCELLED'].includes(ord.status)) return done(); // traded (and closed) or refused today
    state.tradesToday = 0; // pending: counted again when it fills
    o.orderId = sent.brokerOrderId;
    o.symbol = sent.symbol;
    o.limit = Number(sent.price) || 0;
    o.qty = Number(sent.qty) || 0;
    o.tick = 0;
    o.picks = [];
    state.enteringSymbol = normalizeSymbol(sent.symbol);
    this.log(state, `🔁 Following up today's pre-open order ${sent.brokerOrderId} for ${sent.symbol} (SELL ${o.qty} LIMIT ₹${o.limit}).`);
  }

  // ── Prices ─────────────────────────────────────────────────────────────────

  /** REST fallback for prices older than 4s (open positions and live candidates). */
  private async refreshPrices(state: EngineState, client: any, now: Date) {
    const t = now.getTime();
    const stale: { symbol: string; set: (px: number) => void }[] = [];
    for (const p of state.positions) if (t - p.ltpAt > 4000) stale.push({ symbol: p.symbol, set: (px) => { p.ltp = px; p.ltpAt = Date.now(); this.trackBest(p, px); } });
    for (const c of state.candidates || []) if (!c.done && t - c.ltpAt > 4000) stale.push({ symbol: c.symbol, set: (px) => notePrice(c, px) });
    if (state.orbWatch?.active && !state.orbWatch.done) {
      for (const c of state.orbWatch.candidates) if (!c.done && t - c.ltpAt > 4000) stale.push({ symbol: c.symbol, set: (px) => notePrice(c, px) });
    }
    if (stale.length === 0) return;
    try {
      const ltps: Record<string, number> = await client.getLTP(stale.map((s) => `NSE:${s.symbol}`));
      for (const s of stale) { const px = ltps[`NSE:${s.symbol}`]; if (px && px > 0) s.set(px); }
    } catch (e: any) {
      this.logger.warn(`[${state.strategyId}] LTP refresh failed: ${e?.message || e}`);
    }
  }

  // ── Entries ────────────────────────────────────────────────────────────────

  private getEntryCutoffPassed(state: EngineState, now: Date): boolean {
    const [h, m] = state.config.entryCutoffTime.split(':').map(Number);
    return getIstHhmm(now) >= Math.min(h * 60 + m, SQUARE_OFF_HHMM);
  }

  /** Current session VWAP for a symbol (prefers Kite quote average_price, falling back to 1m candle VWAP). */
  private async currentVwap(state: EngineState, client: any, symbol: string, now: Date): Promise<number | null> {
    try {
      const kite = client['kite'] || client;
      if (kite?.getQuote) {
        const q = await kite.getQuote([`NSE:${symbol}`]);
        const avg = Number(q?.[`NSE:${symbol}`]?.average_price);
        if (avg > 0) return avg;
      }
    } catch { /* fallback to 1m VWAP below */ }
    const dayOpenMs = new Date(`${getIstDateStr(now)}T09:15:00.000+05:30`).getTime();
    return this.vwapFromMinutes(state, client, symbol, dayOpenMs, now.getTime());
  }

  private async checkEntries(state: EngineState, client: any, now: Date) {
    if (state.stopping || !state.candidates) return;
    const live = state.candidates.filter((c) => !c.done);
    if (this.getEntryCutoffPassed(state, now)) {
      if (!state.loggedCutoff) {
        state.loggedCutoff = true;
        for (const c of live) c.done = true;
        this.log(state, `⏱ Entry cutoff ${state.config.entryCutoffTime} reached — no new trades today.`);
        if (state.positions.length === 0) state.completeReason = `🏁 Entry window closed with no open position. Strategy completed.`;
      }
      return;
    }
    if (state.tradesToday >= state.config.maxPositions) {
      for (const c of live) c.done = true;
      if (state.positions.length === 0) state.completeReason = `⛔ Max ${state.config.maxPositions} trades done for today. Strategy completed.`;
      return;
    }
    if (live.length === 0) {
      if (state.positions.length === 0) state.completeReason = `🏁 Every stock in play has been traded or dropped. Strategy completed.`;
      return;
    }
    for (const c of live) {
      if (c.ltp === null || now.getTime() - c.ltpAt > 10_000) continue;
      const broke = c.side === 'SHORT' ? c.ltp <= c.level : c.ltp >= c.level;
      if (!broke) continue;
      if (state.config.setup === 'ORB' && state.config.requireVwap) {
        if (now.getTime() - (c.lastVwapCheck ?? 0) < 5000) continue;
        c.lastVwapCheck = now.getTime();
        const vwap = await this.currentVwap(state, client, c.symbol, now);
        if (vwap !== null && (c.side === 'SHORT' ? c.ltp >= vwap : c.ltp <= vwap)) {
          if (!c.vwapWaitLogged) {
            c.vwapWaitLogged = true;
            this.log(state, `⏳ ${c.symbol} broke ₹${c.level.toFixed(2)} (₹${c.ltp.toFixed(2)}) but is not ${c.side === 'SHORT' ? 'below' : 'above'} VWAP ₹${vwap.toFixed(2)} — waiting.`);
          }
          continue;
        }
      }
      await this.enterTrade(state, client, c, now);
      if (state.tradesToday >= state.config.maxPositions) return;
    }
  }

  private async enterTrade(state: EngineState, client: any, c: Candidate, now: Date, opts: { reentry?: boolean; run?: boolean } = {}) {
    const cfg = state.config;
    const fade = cfg.setup === 'FADE';
    // A fade re-entry may go past the daily cap by the re-entries allowed (never a new stock past it).
    const reentry = fade && opts.reentry === true && state.reentriesToday < cfg.fadeReentries;
    if (opts.reentry && !reentry) return;
    // The run-up add-on has its own slot on top of the fade's: the fade's cap and re-entries are left to the fade.
    const run = fade && opts.run === true && cfg.runShort;
    if (opts.run && (!run || (state.runTradesToday ?? 0) >= RUN_MAX_TRADES)) return;
    // Hard cap on the day's trades at the broker: the add-on may use the fade's trades, its re-entries and its own one;
    // a fade entry may use the fade's trades plus any add-on trade already opened.
    const tradeCap = run
      ? cfg.maxPositions + cfg.fadeReentries + RUN_MAX_TRADES
      : cfg.maxPositions + (state.runBooked ?? 0) + (reentry ? state.reentriesToday + 1 : 0);
    // An earlier entry may be live at the broker: nothing new goes in until that is known.
    if (state.uncertainEntry) {
      if (!state.uncertainEntry.loggedBlock) {
        state.uncertainEntry.loggedBlock = true;
        this.log(state, `⛔ ${c.symbol} not entered: the outcome of the earlier entry in ${state.uncertainEntry.symbol} is not known yet. No new entries until it is.`);
      }
      return;
    }
    const keepAliveOnTempSkip = fade && c.side === 'SHORT' && !reentry && !run && !c.rangeFallback;
    if (!keepAliveOnTempSkip) c.done = true;
    if (c.ltp === null || !(c.ltp > 0)) {
      this.log(state, `⏭ ${c.symbol}: no current price available — not entering blind.`);
      return;
    }
    const ltp = c.ltp;
    const sign = c.side === 'LONG' ? 1 : -1;
    const trend = cfg.setup === 'TREND';
    // TREND: from the price to the day low/high (at least TREND_MIN_STOP_PCT), re-based on the real fill below.
    const trendStopDist = (px: number) => trendStopDistance(c, px);
    // ORB: a fixed ₹ distance from the ATR. FADE: ATR-scaled or fixed % of the price (re-based on the real fill below).
    const dayOpenMs = new Date(`${getIstDateStr(now)}T09:15:00.000+05:30`).getTime();
    const oiLive = cfg.setup === 'OI_LIVE';
    const orbAtrPct = (cfg.setup === 'ORB' || oiLive) && cfg.stopAtrMult > 0;
    const baseStopPct = fade || orbAtrPct ? fadeStopPct(cfg, state.baselines?.get(c.symbol), c.first) : cfg.stopPct;
    // FADE wick stop: past the day's high/low when that is beyond the base stop but within wickStopMaxPct. It then is the stop distance (1R) for the size, the room check and the exits.
    const wick = fade && !c.rangeFallback ? wickStop(c, ltp, baseStopPct, cfg.wickStopMaxPct, dayOpenMs) : null;
    c.wickSl = wick ? wick.sl : null;
    const stopDist = wick ? wick.dist : fade || oiLive || orbAtrPct ? (ltp * baseStopPct) / 100 : trend ? trendStopDist(ltp) : c.stopDist;
    // Zerodha refuses a stop order outside the day's price band; checked on the SL-limit price, a little beyond the trigger. The % stop is used then.
    if (wick) {
      const lim = wick.sl * (c.side === 'SHORT' ? 1.005 : 0.995);
      if ((c.side === 'SHORT' && (c.upperCircuit ?? 0) > 0 && lim >= c.upperCircuit!) || (c.side === 'LONG' && (c.lowerCircuit ?? 0) > 0 && lim <= c.lowerCircuit!)) {
        c.done = true;
        this.log(state, `⏭ ${c.symbol} skipped: the stop past the day's ${c.side === 'SHORT' ? 'high' : 'low'} ₹${wick.sl.toFixed(2)} is at or past the ${c.side === 'SHORT' ? 'upper' : 'lower'} circuit ₹${(c.side === 'SHORT' ? c.upperCircuit : c.lowerCircuit)!.toFixed(2)} (Zerodha would refuse the stop order).`);
        return;
      }
      this.log(state, `📐 ${c.symbol} stop ₹${wick.sl.toFixed(2)}: just past the day's ${c.side === 'SHORT' ? 'high' : 'low'} ₹${wick.extreme.toFixed(2)} (${wick.pct.toFixed(2)}% from ₹${ltp.toFixed(2)}, instead of ${baseStopPct.toFixed(2)}%).`);
    } else if (fade && cfg.wickStopMaxPct > 0) {
      const far = wickStop(c, ltp, 0, 100, dayOpenMs);
      this.log(state, `📐 ${c.symbol} stop stays at ${baseStopPct.toFixed(2)}%: the day's ${c.side === 'SHORT' ? 'high' : 'low'} ₹${far ? far.extreme.toFixed(2) : '—'} is ${far ? `${far.pct.toFixed(2)}% away` : 'unknown'} (${far && far.pct > cfg.wickStopMaxPct ? `more than ${cfg.wickStopMaxPct}%` : 'inside the % stop'}).`);
    }

    // ORB and the FADE long enter on a level break and must not chase it; the FADE short and TREND enter at market on the candle close by design.
    const chase = (ltp - c.level) * sign;
    if ((cfg.setup === 'ORB' || (fade && c.side === 'LONG')) && chase > MAX_CHASE_OF_STOP * stopDist) {
      this.log(state, `⏭ ${c.symbol} broke ₹${c.level.toFixed(2)} but is already at ₹${ltp.toFixed(2)} (more than ${MAX_CHASE_OF_STOP} of the stop distance past it). Not chasing.`);
      return;
    }

    // FADE: no room to yesterday's low (short) / high (long). The stock is dropped; a later signal on another stock may still trade.
    if (fade && !c.rangeFallback && cfg.skipNearPdlR > 0) {
      const yday = prevDayHighLow(c.candles, new Date(`${getIstDateStr(now)}T09:15:00.000+05:30`).getTime());
      const lvl = yday ? (c.side === 'SHORT' ? yday.l : yday.h) : null;
      const roomR = lvl !== null && stopDist > 0 ? (sign * (lvl - ltp)) / stopDist : null;
      if (lvl !== null && roomR !== null && roomR > 0 && roomR < cfg.skipNearPdlR) {
        c.done = true;
        this.log(state, `⏭ ${c.symbol} skipped: yesterday's ${c.side === 'SHORT' ? 'low' : 'high'} ₹${lvl.toFixed(2)} is only ${roomR.toFixed(2)}R ${c.side === 'SHORT' ? 'below' : 'above'} ₹${ltp.toFixed(2)} (needs at least ${cfg.skipNearPdlR}R of room).`);
        return;
      }
    }

    // Hard daily cap: re-count today's trades from Zerodha's order book (paper: saved orders) before every entry.
    // The bid/ask quote runs in parallel with the book/margin checks; FADE also gates on spread and sets a marketable LIMIT collar.
    const quoteAtEntry = !state.isPaperTrade ? this.readBidAsk(client, c.symbol) : null;
    const [tradesToday, liveCashNow, margin] = await Promise.all([
      countTodaysTradesForEntry({ prisma: this.prisma, factory: this.factory, strategyId: state.strategyId, brokerAccountId: state.brokerAccountId, isPaper: state.isPaperTrade }),
      this.liveCash(client),
      this.marginFor(state, c.symbol),
    ]);
    if (tradesToday === null) {
      this.log(state, `⛔ Could not verify today's trade count (Zerodha and DB unreadable) — skipping ${c.symbol} to stay within the ${tradeCap}-trade limit.`);
      if (!reentry) c.done = false; // try again on the next price
      return;
    }
    if (tradesToday >= tradeCap) {
      c.done = true;
      state.tradesToday = Math.max(state.tradesToday, tradesToday);
      this.log(state, `⛔ Daily trade limit reached: ${tradesToday}/${tradeCap} trades${reentry ? ' (re-entries included)' : ''} already taken today. Skipping ${c.symbol}.`);
      return;
    }

    const entrySide: 'BUY' | 'SELL' = c.side === 'LONG' ? 'BUY' : 'SELL';
    const resolvedQuote = fade && !state.isPaperTrade && quoteAtEntry
      ? await Promise.race([quoteAtEntry, sleep(ENTRY_QUOTE_TIMEOUT_MS).then(() => null)])
      : null;
    const collar = fade && !state.isPaperTrade ? fadeLimitEntry(resolvedQuote, entrySide, c.tick) : null;
    if (collar?.tooWide) {
      this.log(state, `⏭ ${c.symbol} skipped: bid-ask spread ${collar.spreadPct.toFixed(3)}% (bid ₹${resolvedQuote!.bid.toFixed(2)}, ask ₹${resolvedQuote!.ask.toFixed(2)}) > ${collar.maxSpreadPct.toFixed(2)}% cap — protecting against slippage.`);
      logSignal('SETUP', state.strategyId, { engine: 'STOCKS_IN_PLAY', setup: cfg.setup, event: 'SKIP_WIDE_SPREAD', symbol: c.symbol, side: c.side, bid: resolvedQuote!.bid, ask: resolvedQuote!.ask, spreadPct: collar.spreadPct, isPaper: state.isPaperTrade });
      return;
    }

    // Capital per position slot, from the free Zerodha funds read just now. Live: the funds (already net of open
    // positions) split over the slots still free. Paper: the same funds when logged in (else ₹15,000), split evenly,
    // since paper positions do not use real margin.
    let slotCapital: number;
    if (state.isPaperTrade) {
      slotCapital = (liveCashNow ?? PAPER_FALLBACK_FUNDS) / cfg.maxPositions;
    } else {
      if (liveCashNow === null) {
        this.log(state, `⚠ Could not read the Zerodha margin — skipping ${c.symbol} rather than sizing blind.`);
        return;
      }
      slotCapital = liveCashNow / Math.max(1, cfg.maxPositions - state.positions.length);
    }
    if (margin?.kind === 'BLOCKED') {
      c.done = true;
      this.log(state, `⏭ ${c.symbol} skipped: Zerodha does not allow it intraday (${margin.reason}).`);
      return;
    }
    // Zerodha's leverage for this stock, else the strategy's fallback leverage.
    const lev = margin?.kind === 'OK' ? margin.leverage : cfg.leverage;
    const levText = leverageText(lev, margin?.kind === 'OK' ? 'ZERODHA' : 'FALLBACK');
    const totalFunds = state.isPaperTrade ? (liveCashNow ?? PAPER_FALLBACK_FUNDS) : liveCashNow;
    const { riskRs, dynamic } = effectiveRiskRs(cfg, totalFunds);
    const qtyByCap = qtyByCapital(slotCapital, lev, ltp);
    const qtyByRisk = Math.floor(riskRs / stopDist);
    const qty = Math.min(qtyByCap, qtyByRisk);
    const riskNote = dynamic ? ` [risk ₹${riskRs} = ${cfg.riskPct}%]` : '';
    if (qty < 1) {
      c.done = true;
      this.log(state, `⏭ ${c.symbol} skipped: 1 share needs ₹${(ltp / lev).toFixed(0)} margin at ${levText} or risks ₹${stopDist.toFixed(2)} (capital per slot ₹${slotCapital.toFixed(0)}, max loss ₹${riskRs}).`);
      return;
    }
    this.log(state, (trend
      ? `🚀 ${c.symbol} 15/40 EMA crossover at ₹${ltp.toFixed(2)} — ${c.side === 'SHORT' ? 'shorting' : 'buying'} ${qty} (risk allows ${qtyByRisk}, capital allows ${qtyByCap} at ${levText}).`
      : oiLive
        ? `🚀 ${c.symbol} OI ${c.side === 'SHORT' ? 'short' : 'long'} build-up at ₹${ltp.toFixed(2)} — ${c.side === 'SHORT' ? 'shorting' : 'buying'} ${qty} (risk allows ${qtyByRisk}, capital allows ${qtyByCap} at ${levText}).`
        : run
          ? `🚀 ${c.symbol} run-up short at ₹${ltp.toFixed(2)} (add-on trade) — shorting ${qty} (risk allows ${qtyByRisk}, capital allows ${qtyByCap} at ${levText}).`
          : reentry
            ? `🔁 ${c.symbol} re-entry ${state.reentriesToday + 1}/${cfg.fadeReentries} at ₹${ltp.toFixed(2)} — ${c.side === 'SHORT' ? 'shorting' : 'buying'} ${qty} (risk allows ${qtyByRisk}, capital allows ${qtyByCap} at ${levText}).`
            : c.rangeFallback
              ? `📉 ${c.symbol} tight 5D breakdown (< ₹${c.level.toFixed(2)}, vol ${c.rvol.toFixed(1)}x) at ₹${ltp.toFixed(2)} — shorting ${qty} (risk allows ${qtyByRisk}, capital allows ${qtyByCap} at ${levText}).`
              : fade
              ? c.side === 'SHORT'
                ? `🚀 ${c.symbol} fade signal at ₹${ltp.toFixed(2)} — shorting ${qty} (risk allows ${qtyByRisk}, capital allows ${qtyByCap} at ${levText}).`
                : `🚀 ${c.symbol} broke its first-candle high ₹${c.level} at ₹${ltp.toFixed(2)} after the oversold turn-up — buying ${qty} (risk allows ${qtyByRisk}, capital allows ${qtyByCap} at ${levText}).`
              : `🚀 ${c.symbol} broke ₹${c.level.toFixed(2)} at ₹${ltp.toFixed(2)} — ${c.side === 'SHORT' ? 'shorting' : 'buying'} ${qty} (risk allows ${qtyByRisk}, capital allows ${qtyByCap} at ${levText}).`) + riskNote);

    let fill: EntryFill | null;
    if (state.isPaperTrade) {
      if (reentry) state.reentriesToday++;
      if (run) this.noteRunSent(state, c.symbol);
      fill = { qty, price: ltp, orderId: `PAPER_${Math.random().toString(36).substring(2, 10).toUpperCase()}` };
      await this.recordPaperOrder(state, c.symbol, entrySide, qty, ltp, fill.orderId, 'MARKET', 'COMPLETE');
    } else {
      // Checked and claimed with no await in between, so two engines entering on the same 5m close cannot both pass.
      const holder = symbolHeldByOther(state.strategyId, state.brokerAccountId, c.symbol);
      if (holder) {
        c.done = true;
        this.log(state, `⏭ ${c.symbol}: "${holder}" already has a position in this stock on the same Zerodha account — skipping (the broker would net the two positions and break both strategies' exit checks).`);
        return;
      }
      // Counted when sent: an order whose outcome is unknown still uses its re-entry (or the add-on's trade).
      if (reentry) state.reentriesToday++;
      if (run) this.noteRunSent(state, c.symbol);
      state.enteringSymbol = normalizeSymbol(c.symbol);
      try {
        fill = await this.placeLiveEntry(state, client, c, entrySide, qty, ltp, collar?.limitPrice, stopDist);
      } finally {
        state.enteringSymbol = null;
      }
      if (!fill) return;
    }
    await this.afterEntryFill(state, client, c, fill, now, resolvedQuote ? Promise.resolve(resolvedQuote) : quoteAtEntry);
  }

  /** Books a confirmed entry fill: the position, its stop and target, and (live) the exchange stop order. */
  private async afterEntryFill(state: EngineState, client: any, c: Candidate, fill: EntryFill, now: Date, quoteAtEntry: Promise<{ bid: number; ask: number } | null> | null) {
    const cfg = state.config;
    const fade = cfg.setup === 'FADE';
    const trend = cfg.setup === 'TREND';
    const sign = c.side === 'LONG' ? 1 : -1;
    const entrySide: 'BUY' | 'SELL' = c.side === 'LONG' ? 'BUY' : 'SELL';
    const ltp = c.ltp ?? fill.price;
    c.done = true;
    state.tradedSymbols.add(c.symbol);

    // FADE wick stop: the price chosen when the order was sized stays the stop (the quantity was sized to it); 1R is its distance from the real fill.
    const wickSl = fade && c.wickSl != null && (fill.price - c.wickSl) * sign > 0 ? c.wickSl : null;
    const oiLive = cfg.setup === 'OI_LIVE';
    const orbAtrPct = (cfg.setup === 'ORB' || oiLive) && cfg.stopAtrMult > 0;
    const baseStopPct = fade || orbAtrPct ? fadeStopPct(cfg, state.baselines?.get(c.symbol), c.first) : cfg.stopPct;
    const fillStopDist = wickSl !== null ? Math.abs(fill.price - wickSl) : fade || oiLive || orbAtrPct ? (fill.price * baseStopPct) / 100 : trend ? trendStopDistance(c, fill.price) : c.stopDist;
    const sl = wickSl !== null ? wickSl : roundTo(fill.price - sign * fillStopDist, c.tick, c.side === 'LONG' ? 'down' : 'up');
    // Target rounded toward the entry, so it is never further than targetR x the stop.
    const target = (fade || oiLive || cfg.setup === 'ORB') && cfg.targetR > 0 ? roundTo(fill.price + sign * cfg.targetR * fillStopDist, c.tick, c.side === 'LONG' ? 'down' : 'up') : null;
    state.tradesToday++;
    state.sideTrades[c.side]++;
    if (c.run) state.runBooked = (state.runBooked ?? 0) + 1;
    const p: OpenPosition = {
      symbol: c.symbol, side: c.side, entryPrice: fill.price, qty: fill.qty, sl, target, stopDist: fillStopDist, beDone: this.lockSteps(cfg).length === 0, lastBeAttempt: 0, lockedR: null, bestR: 0, tick: c.tick, rvol: c.rvol,
      slOrderId: null, openedAt: now.getTime(), ltp: ltp, ltpAt: Date.now(), slBreachAt: null, retryExit: null, lastExitAttempt: 0, lastOrdersCheck: 0, lastBrokerPosCheck: 0,
      candles: trend ? c.candles : null, trendCheckedThrough: 0, trendFetchAt: 0,
      pendingEntry: fill.remainderOpen ? { orderId: fill.orderId, filledQty: fill.qty, lastCheck: 0, cancelAfter: fill.cancelAfter ?? 0 } : null,
      ...(c.run ? { run: true } : {}),
      ...(c.orbFallback ? { orbFallback: true } : {}),
      ...(c.rangeFallback ? { rangeFallback: true } : {}),
    };
    state.positions.push(p);
    const shownLocks = cfg.targetR === 0 && cfg.profitLock ? this.lockSteps(cfg).filter(([at]) => at <= 3.5) : this.lockSteps(cfg);
    const trailSuffix = cfg.targetR === 0 && cfg.profitLock ? ' | +1R trail each +1R' : '';
    const exitPlan = fade || target !== null || shownLocks.length > 0
      ? `Target ₹${target !== null ? target.toFixed(2) : '—'}${shownLocks.map(([at, lk]) => ` | at ₹${(fill.price + sign * at * fillStopDist).toFixed(2)} SL → ${lk === 0 ? 'entry' : `+${lk}R ₹${(fill.price + sign * lk * fillStopDist).toFixed(2)}`}`).join('')}${trailSuffix} | else 15:05`
      : trend
        ? `Exit on the 5m close where the 15-EMA crosses back ${c.side === 'LONG' ? 'below' : 'above'} the 40-EMA, at the SL or 15:05`
        : 'Exit at the SL or 15:05';
    // FADE: support/resistance zones ahead of the trade, for the log only (no effect on the exits). Built from the
    // 5m history already in memory, so no extra Kite call delays the stop order below.
    let srText = '';
    let srZones: { sessions: number; ahead: { lo: number; hi: number; touches: number; sources: string[]; distR: number }[] } | undefined;
    if (fade) {
      try {
        const set = buildSrZones(c.candles, new Date(`${getIstDateStr(now)}T09:15:00.000+05:30`).getTime());
        const maxR = cfg.targetR > 0 ? cfg.targetR : 3;
        srText = ` | ${describeZonesAhead(set, c.side, fill.price, fillStopDist, maxR)}`;
        srZones = { sessions: set.sessions, ahead: zonesAhead(set, c.side, fill.price, fillStopDist, maxR).map((a) => ({ lo: a.zone.lo, hi: a.zone.hi, touches: a.zone.touches, sources: a.zone.sources, distR: Number(a.distR.toFixed(3)) })) };
      } catch {
        srText = '';
      }
    }
    this.log(state, `📋 Placed Trade: NSE:${c.symbol} — ${c.side} Entry: ₹${fill.price.toFixed(2)} | Qty: ${fill.qty} | SL: ₹${sl.toFixed(2)} (risk ₹${(Math.abs(fill.price - sl) * fill.qty).toFixed(2)}${fade ? `, ${((Math.abs(fill.price - sl) / fill.price) * 100).toFixed(2)}%${wickSl === null && cfg.stopAtrMult > 0 ? ' ATR/R1' : ''}` : ''}) | ${exitPlan} | ${c.run ? `Run-up add-on trade (${RUN_MAX_TRADES} extra a day)` : `Trade ${this.fadeTrades(state)}/${cfg.maxPositions}${this.fadeTrades(state) > cfg.maxPositions ? ` (re-entry ${state.reentriesToday}/${cfg.fadeReentries})` : ''}`} | Order ${fill.orderId}${srText}`);
    logSignal('ENTRY', state.strategyId, { engine: 'STOCKS_IN_PLAY', setup: cfg.setup, symbol: c.symbol, side: c.side, level: c.level, entry: fill.price, sl, target, qty: fill.qty, rvol: c.rvol, ...(fade ? { stopMode: wickSl !== null ? 'WICK' : cfg.stopAtrMult > 0 ? 'ATR_PCT' : 'PERCENT', stopPctOfFill: Number(((Math.abs(fill.price - sl) / fill.price) * 100).toFixed(3)) } : {}), ...(srZones ? { srZones } : {}), isPaper: state.isPaperTrade });

    if (state.isPaperTrade) {
      await this.recordPaperOrder(state, c.symbol, entrySide === 'BUY' ? 'SELL' : 'BUY', p.qty, sl, `${fill.orderId}_SL`, 'SL', 'OPEN', sl);
      p.slOrderId = `${fill.orderId}_SL`;
    } else {
      // The reply was lost, so the gateway never saved this order; without a row a restart could not re-adopt the position.
      if (fill.replyLost && fill.orderId !== 'UNKNOWN') {
        await this.orderGateway.recordEngineOrder({ userId: state.userId, accountId: state.brokerAccountId, strategyId: state.strategyId, executionId: state.executionId, symbol: c.symbol, exchange: 'NSE', side: entrySide, orderType: fill.orderType ?? 'MARKET', product: 'MIS', qty: fill.qty, price: fill.limitPrice ?? fill.price, brokerOrderId: fill.orderId, status: 'COMPLETE', isPaper: false }).catch(() => undefined);
      }
      await this.armStopLoss(state, p);
      if (!p.slOrderId) {
        this.alert(state, `🚨 Broker SL could not be placed for ${p.symbol}. Flattening the position now.`);
        await this.exitPosition(state, client, p, 'NO_PROTECTION', p.ltp ?? fill.price);
      }
    }
    if (quoteAtEntry) await this.logEntryQuality(state, c, ltp, fill, quoteAtEntry);
  }

  /** Best bid and offer from a quote. Never throws; null when the quote or either side is missing. */
  private async readBidAsk(client: any, symbol: string): Promise<{ bid: number; ask: number } | null> {
    try {
      const kite = client['kite'] || client;
      const key = `NSE:${symbol}`;
      const q = await kite.getQuote([key]);
      const bid = Number(q?.[key]?.depth?.buy?.[0]?.price) || 0;
      const ask = Number(q?.[key]?.depth?.sell?.[0]?.price) || 0;
      return bid > 0 && ask > 0 ? { bid, ask } : null;
    } catch {
      return null;
    }
  }

  /** Records what the entry cost against the price at the order and the bid/ask, to separate spread from price movement. Runs after the stop is placed. */
  private async logEntryQuality(state: EngineState, c: Candidate, ltp: number, fill: { qty: number; price: number; orderId: string }, quote: Promise<{ bid: number; ask: number } | null>) {
    try {
      const q = await Promise.race([quote, sleep(3000).then(() => null)]);
      const sign = c.side === 'LONG' ? 1 : -1;
      // Positive = a worse price than expected, for either side.
      const costPct = ((fill.price - ltp) * sign * 100) / ltp;
      const touch = q ? (c.side === 'LONG' ? q.ask : q.bid) : null;
      const spreadPct = q ? ((q.ask - q.bid) * 200) / (q.ask + q.bid) : null;
      const vsTouchPct = touch ? ((fill.price - touch) * sign * 100) / touch : null;
      this.log(state, `🔎 ${c.symbol} entry cost: price at the order ₹${ltp.toFixed(2)}, fill ₹${fill.price.toFixed(2)}, ${costPct.toFixed(3)}% (₹${(costPct * ltp * fill.qty / 100).toFixed(2)})${q ? ` | bid ₹${q.bid.toFixed(2)}, ask ₹${q.ask.toFixed(2)}, spread ${spreadPct!.toFixed(3)}%, fill vs ${c.side === 'LONG' ? 'ask' : 'bid'} ${vsTouchPct!.toFixed(3)}%` : ' | bid/ask unavailable'}`);
      logSignal('SETUP', state.strategyId, { engine: 'STOCKS_IN_PLAY', setup: state.config.setup, event: 'ENTRY_QUOTE', symbol: c.symbol, side: c.side, ltpAtOrder: ltp, fill: fill.price, qty: fill.qty, orderId: fill.orderId, bid: q?.bid ?? null, ask: q?.ask ?? null, costPct, spreadPct, vsTouchPct, isPaper: state.isPaperTrade });
    } catch { /* recording must not disturb trading */ }
  }

  /** Entry order through the gateway (LIMIT collar when bid/ask is available, with one bounded MARKET fallback on timeout), then real fill. */
  private async placeLiveEntry(state: EngineState, client: any, c: Candidate, side: 'BUY' | 'SELL', qty: number, ltp: number, limitPrice?: number, stopDist = 0): Promise<EntryFill | null> {
    const first = await this.submitLiveEntryOnce(state, client, c, side, qty, ltp, limitPrice);
    if (first.fill || !first.limitTimedOut) return first.fill;

    // Marketable LIMIT cancelled with 0 filled (price ran ahead of the collar): allow one MARKET retry if still within MAX_LIMIT_CANCEL_CHASE_R.
    const freshPx = await this.readFreshEntryPrice(client, c);
    if (!(freshPx > 0)) {
      this.log(state, `⏭ ${c.symbol} LIMIT cancelled unfilled and fresh LTP is unavailable — skipping MARKET fallback.`);
      return null;
    }
    const sign = c.side === 'LONG' ? 1 : -1;
    const effStopDist = stopDist > 0 ? stopDist : (ltp * 1.5) / 100;
    const chase = (freshPx - ltp) * sign;
    const chaseR = effStopDist > 0 ? chase / effStopDist : Infinity;
    if (chaseR > MAX_LIMIT_CANCEL_CHASE_R) {
      this.log(state, `⏭ ${c.symbol} LIMIT missed and price moved to ₹${freshPx.toFixed(2)} (${chaseR.toFixed(2)}R past ₹${ltp.toFixed(2)}, > ${MAX_LIMIT_CANCEL_CHASE_R}R cap) — skipping MARKET fallback.`);
      return null;
    }
    this.log(state, `🔁 ${c.symbol} LIMIT ₹${limitPrice!.toFixed(2)} missed unfilled — retrying once at MARKET (LTP ₹${freshPx.toFixed(2)}, ${chaseR.toFixed(2)}R move).`);
    const retry = await this.submitLiveEntryOnce(state, client, c, side, qty, freshPx, undefined);
    return retry.fill;
  }

  private async readFreshEntryPrice(client: any, c: Candidate): Promise<number> {
    try {
      const key = `NSE:${c.symbol}`;
      const ltps = await Promise.race([client.getLTP([key]), sleep(ENTRY_QUOTE_TIMEOUT_MS).then(() => null)]);
      const px = Number(ltps?.[key]);
      if (px > 0) return px;
    } catch { /* fall through to fresh tick LTP */ }
    return c.ltp && c.ltp > 0 && Date.now() - c.ltpAt <= 10_000 ? c.ltp : 0;
  }

  private async submitLiveEntryOnce(state: EngineState, client: any, c: Candidate, side: 'BUY' | 'SELL', qty: number, ltp: number, limitPrice?: number): Promise<{ fill: EntryFill | null; limitTimedOut: boolean }> {
    const symbol = c.symbol;
    const kite = client['kite'] || client;
    const useLimit = typeof limitPrice === 'number' && limitPrice > 0;
    const orderType: 'LIMIT' | 'MARKET' = useLimit ? 'LIMIT' : 'MARKET';
    const orderParams: OrderParams = useLimit
      ? { symbol, exchange: 'NSE', product: 'MIS', qty, side, orderType: 'LIMIT', price: limitPrice, intent: 'ENTRY' }
      : { symbol, exchange: 'NSE', product: 'MIS', qty, side, orderType: 'MARKET', intent: 'ENTRY' };
    const fillWaitMs = useLimit ? LIMIT_ENTRY_FILL_WAIT_MS : ENTRY_FILL_WAIT_MS;
    let orderId: string;
    let replyLost = false;
    const t0 = Date.now();
    try {
      orderId = await this.placeOrder(state, orderParams, ltp);
    } catch (e: any) {
      this.log(state, `❌ Entry order for ${symbol} failed: ${e?.message || e}`);
      if (isDefiniteRefusal(e)) return { fill: null, limitTimedOut: false };
      // A timeout or a dropped connection does not mean the order failed: it may be live with no stop and nobody watching.
      const found = await this.findLostEntry(state, kite, symbol, side);
      if (!found) {
        this.markEntryUncertain(state, { symbol, side: c.side, qty, orderId: null, replyLost: true, candidate: c }, `🚨 The entry order for ${symbol} returned an error and Zerodha's order book does not show it yet, but it may still be live. Blocking new entries and watching for it.`);
        return { fill: null, limitTimedOut: false };
      }
      orderId = found;
      replyLost = true;
      this.alert(state, `🚨 The reply to the entry order for ${symbol} was lost, but the order is at Zerodha (${orderId}). Taking it over and protecting it.`);
    }
    const sentMs = Date.now() - t0;

    // Returns at the first fill, so even a part-filled position gets its stop at once; the rest is followed by managePosition.
    const placedAt = Date.now();
    let order = await this.awaitFirstFill(client, orderId, fillWaitMs);
    const seenMs = Date.now() - t0;
    const viaPush = !!order && order === this.pushedOrder(orderId);
    logSignal('SETUP', state.strategyId, { engine: 'STOCKS_IN_PLAY', setup: state.config.setup, event: 'ENTRY_TIMING', symbol, orderId, orderType, limitPrice: useLimit ? limitPrice : null, sentMs, seenMs, viaPush, replyLost, isPaper: state.isPaperTrade });
    const timedOutOpen = !!(order && order.filledQty === 0 && !isFinalOrder(order));
    if (timedOutOpen) {
      this.log(state, `⏳ Entry ${orderId} (${orderType}${useLimit ? ` ₹${limitPrice!.toFixed(2)}` : ''}) still ${order!.status} with nothing filled — cancelling it.`);
      order = (await this.cancelOrderUntilFinal(client, orderId)) ?? order;
    }
    if (order && order.filledQty > 0 && order.avgPrice > 0) {
      const remainderOpen = !isFinalOrder(order);
      this.log(state, `✅ Entry ${orderId} (${orderType}${useLimit ? ` ₹${limitPrice!.toFixed(2)}` : ''}) filled ${order.filledQty}/${qty} @ ₹${order.avgPrice.toFixed(2)} (${order.status}) | order accepted in ${sentMs} ms, fill seen after ${seenMs} ms${viaPush ? ' (websocket)' : ''}${remainderOpen ? ' | the rest is still working and is followed up' : ''}`);
      return { fill: { qty: order.filledQty, price: order.avgPrice, orderId, orderType, limitPrice: useLimit ? limitPrice : undefined, remainderOpen, cancelAfter: placedAt + fillWaitMs, replyLost }, limitTimedOut: false };
    }
    if (order && (order.status === 'REJECTED' || order.status === 'CANCELLED')) {
      this.log(state, `❌ Entry ${orderId} ${order.status}${order.message ? `: ${order.message}` : ''}. Not counted as a trade.`);
      return { fill: null, limitTimedOut: useLimit && timedOutOpen && order.status === 'CANCELLED' };
    }
    // Order book silent: the position book decides whether we are in.
    const pos = await getLiveBrokerPosition(kite, symbol, this.logger, { exchange: 'NSE', product: 'MIS' });
    const avg = Number(pos.rawPosition?.average_price) || Number(side === 'BUY' ? pos.rawPosition?.buy_price : pos.rawPosition?.sell_price) || 0;
    const held = side === 'BUY' ? pos.netQty : -pos.netQty;
    if (held > 0 && avg > 0) {
      this.log(state, `✅ Entry ${orderId} confirmed from positions: ${held} qty @ ₹${avg.toFixed(2)}`);
      return { fill: { qty: held, price: avg, orderId, orderType, limitPrice: useLimit ? limitPrice : undefined, remainderOpen: !(order && isFinalOrder(order)), cancelAfter: placedAt + fillWaitMs, replyLost }, limitTimedOut: false };
    }
    this.markEntryUncertain(state, { symbol, side: c.side, qty, orderId, replyLost, candidate: c }, `🚨 Entry ${orderId} for ${symbol} could not be confirmed (order ${order?.status ?? 'not found'}, position ${pos.netQty}). Blocking new entries and watching it.`);
    return { fill: null, limitTimedOut: false };
  }

  /** Looks for this strategy's entry order in Zerodha's book after a lost reply. Null when it is not there (or the book is unreadable). */
  private async findLostEntry(state: EngineState, kite: any, symbol: string, side: 'BUY' | 'SELL'): Promise<string | null> {
    for (let i = 0; i < LOST_REPLY_POLLS; i++) {
      await sleep(1000);
      const book = await this.readOrderBook(kite);
      const hit = book ? this.taggedEntry(state, book, symbol, side) : null;
      if (hit) return hit.order_id;
    }
    return null;
  }

  /** The newest order in the book carrying this strategy's entry tag for the stock and side. */
  private taggedEntry(state: EngineState, book: any[], symbol: string, side: 'BUY' | 'SELL'): any | null {
    const tag = buildOrderTag(state.strategyId, 'ENTRY');
    const hits = book.filter((o) => o.tag === tag && o.tradingsymbol === symbol && o.transaction_type === side);
    return hits.length > 0 ? hits[hits.length - 1] : null;
  }

  private markEntryUncertain(state: EngineState, u: Pick<UncertainEntry, 'symbol' | 'side' | 'qty' | 'orderId' | 'replyLost' | 'candidate'>, msg: string) {
    state.uncertainEntry = { ...u, since: Date.now(), lastCheck: Date.now(), loggedBlock: false };
    this.alert(state, msg);
  }

  /**
   * Settles an entry of unknown outcome from Zerodha's books: a fill becomes a normal position with its stop, a final
   * unfilled order is dropped, a working order with no fill is cancelled. Unreadable books change nothing (still blocked).
   */
  private async reconcileUncertainEntry(state: EngineState, client: any, force = false) {
    const u = state.uncertainEntry;
    if (!u) return;
    const nowMs = Date.now();
    if (!force && nowMs - u.lastCheck < UNCERTAIN_CHECK_MS) return;
    u.lastCheck = nowMs;
    const kite = client['kite'] || client;
    const orderSide: 'BUY' | 'SELL' = u.side === 'LONG' ? 'BUY' : 'SELL';

    const book = await this.readOrderBook(kite);
    if (!book) return;
    const raw = u.orderId ? book.find((x: any) => x.order_id === u.orderId) : this.taggedEntry(state, book, u.symbol, orderSide);
    if (raw) {
      u.orderId = raw.order_id;
      const o = toOrderSnap(raw);
      if (!u.candidate) return this.settleUncertainOi(state, u, o);
      if (o.filledQty > 0 && o.avgPrice > 0) {
        state.uncertainEntry = null;
        this.alert(state, `🚨 Entry ${u.orderId} for ${u.symbol} found filled (${o.filledQty} @ ₹${o.avgPrice.toFixed(2)}). Taking it over and placing the stop.`);
        await this.afterEntryFill(state, client, u.candidate, { qty: o.filledQty, price: o.avgPrice, orderId: u.orderId!, remainderOpen: !isFinalOrder(o), replyLost: u.replyLost }, new Date(), null);
        return;
      }
      if (isFinalOrder(o)) {
        state.uncertainEntry = null;
        this.log(state, `ℹ Entry ${u.orderId} for ${u.symbol} ended ${o.status} with no fill. Not a trade; new entries are allowed again.`);
        return;
      }
      await client.cancelOrder(u.orderId).catch(() => undefined); // working with no fill: it must not fill later unattended
      return;
    }

    const pos = await getLiveBrokerPosition(kite, u.symbol, this.logger, { exchange: 'NSE', product: 'MIS' });
    if (pos.isOpen && pos.netQty === 0) return; // position book unreadable
    const held = u.side === 'LONG' ? pos.netQty : -pos.netQty;
    const avg = Number(pos.rawPosition?.average_price) || 0;
    if (held > 0 && avg > 0) {
      state.uncertainEntry = null;
      const orderId = u.orderId ?? 'UNKNOWN';
      this.alert(state, `🚨 Zerodha shows ${held} ${u.symbol} open for the unconfirmed entry. Taking it over and placing the stop.`);
      if (u.candidate) await this.afterEntryFill(state, client, u.candidate, { qty: held, price: avg, orderId, remainderOpen: false, replyLost: u.replyLost && !!u.orderId }, new Date(), null);
      else await this.openOiPosition(state, client, held, avg, orderId);
      return;
    }
    if (nowMs - u.since < UNCERTAIN_NOT_FOUND_MS) return;
    state.uncertainEntry = null;
    if (u.candidate) this.alert(state, `ℹ The entry in ${u.symbol} never appeared at Zerodha and no position is open. Not a trade; new entries are allowed again.`);
    else this.resolveOi(state, `ℹ The pre-open order for ${u.symbol} never appeared at Zerodha and no position is open. No trade today.`);
  }

  /** OI: the lost pre-open order was found, so the normal OI flow follows it from here. */
  private settleUncertainOi(state: EngineState, u: UncertainEntry, o: OrderSnap) {
    const oi = state.oi!;
    state.uncertainEntry = null;
    if (isFinalOrder(o) && !(o.filledQty > 0)) {
      this.resolveOi(state, `❌ Pre-open order ${u.orderId} for ${u.symbol} ended ${o.status}${o.message ? `: ${o.message}` : ''}. No trade today.`);
      return;
    }
    oi.orderId = u.orderId;
    oi.lastCheck = 0;
    this.alert(state, `🚨 The reply to the pre-open order for ${u.symbol} was lost, but the order is at Zerodha (${u.orderId}). Following it as usual.`);
    void this.orderGateway.recordEngineOrder({ userId: state.userId, accountId: state.brokerAccountId, strategyId: state.strategyId, executionId: state.executionId, symbol: u.symbol, exchange: 'NSE', side: 'SELL', orderType: 'LIMIT', product: 'MIS', qty: u.qty, price: oi.limit, brokerOrderId: u.orderId, status: 'OPEN', isPaper: false }).catch(() => undefined);
  }

  /** Cancels an order and waits for a final state, retrying a refused cancel. Returns the last state seen. */
  private async cancelOrderUntilFinal(client: any, orderId: string, attempts = 3): Promise<OrderSnap | null> {
    let last: OrderSnap | null = null;
    for (let i = 0; i < attempts; i++) {
      await client.cancelOrder(orderId).catch(() => undefined);
      last = (await this.awaitOrder(client, orderId, 700)) ?? last;
      if (last && isFinalOrder(last)) return last;
    }
    return last;
  }

  /**
   * Entry order whose remainder could not be cancelled: keeps cancelling it, adds any later fill to the position and
   * extends the stop to match. The stop price never moves. Clears `pendingEntry` once the order is final.
   */
  private async followOpenEntry(state: EngineState, client: any, kite: any, p: OpenPosition, nowMs: number, cancelNow = false) {
    const e = p.pendingEntry;
    if (!e) return;
    e.lastCheck = nowMs;
    let o = await this.readOrder(kite, e.orderId);
    if (!o) return;
    if (!isFinalOrder(o) && (cancelNow || nowMs >= e.cancelAfter)) {
      await client.cancelOrder(e.orderId).catch(() => undefined);
      o = (await this.readOrder(kite, e.orderId)) ?? o;
      if (!isFinalOrder(o)) this.alertOnce(state, p, 'remainder', `🚨 The unfilled part of entry ${e.orderId} (${p.symbol}) could not be cancelled. It may still fill; the engine keeps cancelling it and will extend the stop to any later fill.`);
    }
    if (o.filledQty > e.filledQty && o.avgPrice > 0) {
      const added = o.filledQty - e.filledQty;
      e.filledQty = o.filledQty;
      p.qty += added;
      p.entryPrice = o.avgPrice;
      this.log(state, `➕ ${added} more ${p.symbol} filled on entry ${e.orderId}. Position now ${p.qty} @ ₹${o.avgPrice.toFixed(2)}; extending the stop to match.`);
      await this.resizeStop(state, client, p);
    }
    if (isFinalOrder(o)) {
      p.pendingEntry = null;
      this.log(state, `ℹ Entry ${e.orderId} (${p.symbol}) is now ${o.status}: ${p.qty} held.`);
    }
  }

  /** Makes the stop order's quantity match the position. The old order stays in force if this fails (retried by managePosition). */
  private async resizeStop(state: EngineState, client: any, p: OpenPosition) {
    p.lastStopResize = Date.now();
    if (state.isPaperTrade) return;
    if (!p.slOrderId) {
      await this.armStopLoss(state, p);
      p.stopQtyDirty = !p.slOrderId;
      if (p.stopQtyDirty) p.stopResizeFails = (p.stopResizeFails ?? 0) + 1;
      return;
    }
    const trigger = roundTo(p.sl, p.tick, p.side === 'LONG' ? 'down' : 'up');
    try {
      await client.modifyOrder(p.slOrderId, { quantity: p.qty, triggerPrice: trigger, price: this.slLimit(p, trigger) });
      p.stopQtyDirty = false;
      p.stopResizeFails = 0;
      this.log(state, `🛡 Broker SL ${p.slOrderId} (${p.symbol}) now covers ${p.qty}.`);
    } catch (e: any) {
      p.stopQtyDirty = true;
      p.stopResizeFails = (p.stopResizeFails ?? 0) + 1;
      this.alertOnce(state, p, 'resize', `🚨 Could not change the stop quantity for ${p.symbol} to ${p.qty} (${e?.message || e}). Retrying.`);
    }
  }

  /**
   * The stop order is rejected or cancelled at the broker while the position may be open. Replaces it, or exits at market
   * when the price is already through the stop or replacements keep failing. Returns true when this check is finished.
   */
  private async handleLostStop(state: EngineState, client: any, kite: any, p: OpenPosition, o: OrderSnap): Promise<boolean> {
    const match = { exchange: 'NSE', product: 'MIS' };
    const pos = await getLiveBrokerPosition(kite, p.symbol, this.logger, match);
    if (pos.isOpen && pos.netQty === 0) return false; // position book unreadable: the engine keeps watching the stop level
    if (!pos.isOpen) {
      p.slOrderId = null;
      p.lastBrokerPosCheck = 0; // flat: the position check that follows books the exit
      return false;
    }
    const held = p.side === 'LONG' ? pos.netQty : -pos.netQty;
    if (held > 0) p.qty = held;
    const lost = p.slOrderId;
    p.slOrderId = null;
    p.stopReplacements = (p.stopReplacements ?? 0) + 1;
    this.alert(state, `🚨 Broker SL ${lost} for ${p.symbol} is ${o.status}${o.message ? ` (${o.message})` : ''}: the position has no stop at the exchange.`);
    const px = p.ltp;
    const through = px !== null && (p.side === 'LONG' ? px <= p.sl : px >= p.sl);
    if (!through && p.stopReplacements <= MAX_STOP_REPLACEMENTS) await this.armStopLoss(state, p);
    if (p.slOrderId) {
      this.alert(state, `🛡 New broker SL ${p.slOrderId} placed for ${p.symbol}.`);
    } else {
      this.alert(state, `🚨 No stop could be kept on ${p.symbol}. Flattening the position now.`);
      await this.exitPosition(state, client, p, 'NO_PROTECTION', px ?? p.entryPrice);
    }
    return true;
  }

  /**
   * Cancels the stop order and confirms it is really gone. FILLED: it executed, so that fill is the exit. UNCONFIRMED:
   * it may still be working, and no exit may be sent next to it (both would fill and reverse the position).
   */
  private async cancelStopConfirmed(client: any, kite: any, orderId: string): Promise<{ result: 'GONE' | 'FILLED' | 'UNCONFIRMED'; order: OrderSnap | null }> {
    let last: OrderSnap | null = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt > 0) await sleep(300);
      await client.cancelOrder(orderId).catch(() => undefined);
      const book = await this.readOrderBook(kite);
      if (!book) continue;
      const raw = book.find((x: any) => x.order_id === orderId);
      if (!raw) return { result: 'GONE', order: null }; // the book is readable and has no such order: nothing is working
      last = toOrderSnap(raw);
      if (last.status === 'COMPLETE' && last.filledQty > 0) return { result: 'FILLED', order: last };
      if (last.status === 'CANCELLED' || last.status === 'REJECTED') return { result: 'GONE', order: last };
    }
    return { result: 'UNCONFIRMED', order: last };
  }

  /**
   * Compares the broker's quantity with the engine's once the entry has settled. Less at the broker (part closed outside
   * the engine): the position and stop shrink, so the stop cannot over-fill into a reversal. More, or the opposite side:
   * alert only, since those shares did not come from this strategy's entry.
   */
  private async reconcileBrokerQty(state: EngineState, client: any, kite: any, p: OpenPosition, netQty: number, now: Date) {
    const held = p.side === 'LONG' ? netQty : -netQty;
    if (held === p.qty) {
      p.qtyMismatch = null;
      return;
    }
    if (now.getTime() - p.openedAt < QTY_CHECK_SETTLE_MS) return;
    if (p.qtyMismatch !== netQty) {
      p.qtyMismatch = netQty;
      p.lastBrokerPosCheck = now.getTime() - (15_000 - QTY_RECHECK_MS);
      return;
    }
    if (held > p.qty) {
      this.alertOnce(state, p, 'extra', `🚨 Zerodha holds ${held} ${p.symbol} but this strategy manages ${p.qty}. The extra ${held - p.qty} have no stop from this strategy; check Kite.`);
      return;
    }
    if (held < 0) {
      this.alertOnce(state, p, 'reversed', `🚨 Zerodha shows ${p.symbol} on the OPPOSITE side (net ${netQty}) of this ${p.side} position. Check Kite now.`);
      return;
    }
    // A part-filled stop explains the difference and already covers only what is left; the full quantity is booked when it completes.
    const stop = p.slOrderId ? await this.readOrder(kite, p.slOrderId) : null;
    if (stop && stop.filledQty > 0) return;
    this.alert(state, `🚨 Zerodha holds ${held} ${p.symbol}, less than the ${p.qty} managed here. Reducing the position and its stop to ${held}.`);
    p.qty = held;
    p.qtyMismatch = null;
    await this.resizeStop(state, client, p);
  }

  /**
   * Asks Zerodha once for the intraday (MIS) margin of every stock in `items` (POST /margins/orders, nothing is
   * placed) and keeps the leverage per stock for the day. A batch refused as a whole is asked again stock by stock,
   * so one stock Zerodha won't allow intraday does not hide the others. Session/network failures leave the stocks
   * UNKNOWN: they are then sized at the fallback leverage.
   */
  private async checkMargins(state: EngineState, client: any, items: { symbol: string; side: Side; price: number; tick: number }[]): Promise<void> {
    const todo = items.filter((i) => i.price > 0 && !state.margins.has(i.symbol));
    if (todo.length === 0) return;
    const reqs = todo.map((i) => marginRequest(i.symbol, i.side === 'LONG' ? 'BUY' : 'SELL', i.price, i.tick));
    if (!client?.getOrderMargins) {
      for (const r of reqs) state.margins.set(r.symbol, { kind: 'UNKNOWN', reason: 'this broker has no margin check' });
    } else {
      const ask = (rs: MarginRequest[]) => client.getOrderMargins(rs.map((r) => ({ symbol: r.symbol, exchange: 'NSE', side: r.side, product: 'MIS', orderType: 'LIMIT', qty: r.qty, price: r.price })));
      const whole = isTransientMarginError;
      let batchErr: any = null;
      try {
        const rows = await ask(reqs);
        reqs.forEach((r, k) => state.margins.set(r.symbol, marginInfoFromRow(r, rows[k])));
      } catch (e: any) {
        batchErr = e;
      }
      if (batchErr && whole(batchErr)) {
        for (const r of reqs) state.margins.set(r.symbol, { kind: 'UNKNOWN', reason: String(batchErr?.message || batchErr) });
      } else if (batchErr) {
        const failed: { r: MarginRequest; e: any }[] = [];
        await Promise.all(reqs.map(async (r) => {
          try {
            const [row] = await ask([r]);
            state.margins.set(r.symbol, marginInfoFromRow(r, row));
          } catch (e: any) {
            failed.push({ r, e });
          }
        }));
        // Same request format for every stock: if Zerodha answered for another one, a rejection is about this stock.
        const otherAnswered = reqs.some((r) => state.margins.has(r.symbol)); // only answered stocks are stored at this point
        for (const { r, e } of failed) {
          const reason = `${e?.name || 'Error'}: ${e?.message || e}`;
          state.margins.set(r.symbol, classifyMarginError(e, otherAnswered) === 'BLOCKED' ? { kind: 'BLOCKED', reason } : { kind: 'UNKNOWN', reason });
        }
      }
      if (batchErr) this.log(state, `⚠ Zerodha refused the margin check for the ${reqs.length} stock(s) together (${batchErr?.message || batchErr})${whole(batchErr) ? '' : ' — asked stock by stock'}.`);
    }
    const fallback = `${state.config.leverage}x`;
    const parts = reqs.map((r) => {
      const m = state.margins.get(r.symbol)!;
      return m.kind === 'OK' ? `${r.symbol} ${m.leverage}x` : m.kind === 'BLOCKED' ? `${r.symbol} NOT TRADED (${m.reason.startsWith('Zerodha gives no intraday leverage') ? '1x' : 'refused intraday'})` : `${r.symbol} unknown (${m.reason}; ${fallback} fallback)`;
    });
    this.log(state, `🧮 Zerodha intraday leverage: ${parts.join(', ')}`);
    for (const r of reqs) {
      const m = state.margins.get(r.symbol)!;
      logSignal('SETUP', state.strategyId, {
        engine: 'STOCKS_IN_PLAY', setup: state.config.setup, event: 'MARGIN', symbol: r.symbol, side: r.side, qty: r.qty, price: r.price, kind: m.kind,
        ...(m.kind === 'OK' ? { leverage: m.leverage, zerodhaLeverage: m.zerodhaLeverage, marginRs: m.marginRs, notionalRs: m.notionalRs } : { reason: m.reason }),
        isPaper: state.isPaperTrade,
      });
    }
  }

  /**
   * Today's NSE ASM/GSM list, waiting at most `waitMs` for the load. Logged once: the list size when it loads, or a
   * warning when NSE cannot be read (trading then goes on; Zerodha's 1x answer still skips the strictest stocks).
   */
  private async surveillanceFor(state: EngineState, waitMs: number): Promise<SurveillanceList | null> {
    const day = getIstDateStr(new Date());
    if (state.surveillance?.day === day) return state.surveillance;
    const list = await Promise.race([getSurveillanceList(day), sleep(waitMs).then(() => undefined)]);
    if (list) {
      state.surveillance = list;
      this.log(state, `🛡 NSE surveillance list for ${day}: ${list.asm} ASM + ${list.gsm} GSM stocks — none of them is traded.`);
      state.survLogged = false;
      return list;
    }
    if (list === null && !state.survLogged) {
      state.survLogged = true;
      this.log(state, `⚠ NSE's ASM/GSM list could not be read (${lastSurveillanceError() || 'no answer'}) — retrying; until then stocks with no Zerodha intraday leverage (1x) are still skipped.`);
    }
    return null;
  }

  /** Drops the candidates Zerodha does not allow intraday, so their signals never send an order. */
  private dropBlockedCandidates(state: EngineState) {
    for (const c of state.candidates ?? []) {
      const m = state.margins.get(c.symbol);
      if (c.done || m?.kind !== 'BLOCKED') continue;
      c.done = true;
      this.log(state, `⏭ ${c.symbol} dropped: Zerodha does not allow it intraday (${m.reason}).`);
    }
  }

  /** The stock's margin answer; waits up to MARGIN_WAIT_MS for a check still in flight. null = not asked or not back yet. */
  private async marginFor(state: EngineState, symbol: string): Promise<MarginInfo | null> {
    if (!state.margins.has(symbol) && state.marginCheck) await Promise.race([state.marginCheck, sleep(MARGIN_WAIT_MS)]);
    return state.margins.get(symbol) ?? null;
  }

  private async liveCash(client: any): Promise<number | null> {
    try {
      const kite = client['kite'] || client;
      const m = await (kite.getMargins ? kite.getMargins() : client.getMargins());
      const cash = m?.equity?.available?.live_balance ?? m?.equity?.available?.cash ?? m?.equity?.net ?? m?.available?.live_balance ?? m?.available?.cash ?? m?.net;
      return cash !== undefined && cash !== null ? Number(cash) : null;
    } catch {
      return null;
    }
  }

  // ── Position management ────────────────────────────────────────────────────

  private async managePositions(state: EngineState, client: any, now: Date) {
    // An OI position filled in the pre-open auction waits for 09:15: no orders can execute before then.
    if (getIstHhmm(now) < MARKET_OPEN_HHMM) return;
    for (const p of [...state.positions]) {
      if (!state.positions.includes(p)) continue;
      await this.managePosition(state, client, p, now);
    }
    if (state.positions.length > 0 && now.getTime() - state.lastPnlLog >= 30_000) {
      state.lastPnlLog = now.getTime();
      const parts = state.positions.map((p) => {
        const px = p.ltp ?? p.entryPrice;
        const open = (px - p.entryPrice) * p.qty * (p.side === 'LONG' ? 1 : -1);
        return `${p.side} ${p.symbol} ₹${px.toFixed(2)} (entry ₹${p.entryPrice.toFixed(2)}, SL ₹${p.sl.toFixed(2)}) ${open >= 0 ? '+' : ''}₹${open.toFixed(2)}`;
      });
      this.log(state, `📊 [LIVE P&L] ${parts.join(' | ')}`);
    }
  }

  private async managePosition(state: EngineState, client: any, p: OpenPosition, now: Date) {
    const kite = client ? client['kite'] || client : null;
    const exitSide: 'BUY' | 'SELL' = p.side === 'LONG' ? 'SELL' : 'BUY';
    const match = { exchange: 'NSE', product: 'MIS' };

    if (!state.isPaperTrade && kite) {
      if (p.pendingEntry && now.getTime() - p.pendingEntry.lastCheck >= ENTRY_FOLLOW_MS) await this.followOpenEntry(state, client, kite, p, now.getTime());
      if (p.stopQtyDirty && now.getTime() - (p.lastStopResize ?? 0) >= ENTRY_FOLLOW_MS) {
        await this.resizeStop(state, client, p);
        if (p.stopQtyDirty && (p.stopResizeFails ?? 0) >= MAX_STOP_RESIZE_FAILS) {
          this.alert(state, `🚨 The stop on ${p.symbol} cannot be matched to the ${p.qty} held. Flattening the position now.`);
          await this.exitPosition(state, client, p, 'NO_PROTECTION', p.ltp ?? p.entryPrice);
          return;
        }
      }
      if (p.slOrderId && now.getTime() - p.lastOrdersCheck >= 2500) {
        p.lastOrdersCheck = now.getTime();
        const o = await this.readOrder(kite, p.slOrderId);
        if (o && o.status === 'COMPLETE' && o.filledQty > 0) {
          this.log(state, `🛑 Broker SL order ${p.slOrderId} (${p.symbol}) filled ${o.filledQty} @ ₹${o.avgPrice.toFixed(2)}`);
          if (p.pendingEntry) this.alert(state, `🚨 The stop on ${p.symbol} filled while the rest of entry ${p.pendingEntry.orderId} was still open. Check Kite for a leftover order or position.`);
          this.closePosition(state, p, o.avgPrice || p.sl, 'BROKER_SL', p.slOrderId);
          return;
        }
        // Accepted orders can still be rejected by the exchange (e.g. the trigger was already crossed).
        if (o && (o.status === 'REJECTED' || o.status === 'CANCELLED') && await this.handleLostStop(state, client, kite, p, o)) return;
      }
      if (now.getTime() - p.lastBrokerPosCheck >= 15_000) {
        p.lastBrokerPosCheck = now.getTime();
        const pos = await getLiveBrokerPosition(kite, p.symbol, this.logger, match);
        if (pos.isOpen && pos.netQty !== 0 && !p.pendingEntry) await this.reconcileBrokerQty(state, client, kite, p, pos.netQty, now);
        if (!pos.isOpen) {
          // A manual exit in Kite leaves the SL order working; if it later triggered it would open a new position.
          if (p.slOrderId) {
            const cancelled = await this.cancelStopConfirmed(client, kite, p.slOrderId);
            if (cancelled.result === 'UNCONFIRMED') {
              this.alertOnce(state, p, 'flat-sl', `🚨 ${p.symbol} is flat at Zerodha but its stop ${p.slOrderId} could not be cancelled and could open a new position. Retrying; check Kite.`);
              p.lastBrokerPosCheck = now.getTime() - (15_000 - QTY_RECHECK_MS);
              return;
            }
          }
          const exit = await getCompletedBrokerExitDetails(kite, p.symbol, p.slOrderId, null, exitSide, this.logger, match);
          const px = exit.found && exit.exitPrice > 0 ? exit.exitPrice : (p.ltp ?? p.entryPrice);
          this.log(state, `ℹ [AUTO-SYNC] ${p.symbol} is flat at the broker (closed outside the engine) — exit ₹${px.toFixed(2)}${exit.found ? ` (order ${exit.orderId})` : ' (last price; exit order not found)'}.`);
          this.closePosition(state, p, px, 'BROKER_SYNC', exit.orderId);
          return;
        }
      }
    }

    const price = p.ltp;
    if (p.retryExit && now.getTime() - p.lastExitAttempt >= 3000) {
      this.log(state, `🔁 Retrying the unconfirmed exit of ${p.symbol}.`);
      await this.exitPosition(state, client, p, p.retryExit, price ?? p.entryPrice);
      return;
    }
    // An exit is already waiting for its retry: every price tick must not start another round of broker calls.
    if (p.retryExit) return;
    if (getIstHhmm(now) >= SQUARE_OFF_HHMM) {
      this.log(state, `⏰ 15:05 square-off — exiting ${p.side} ${p.symbol}.`);
      await this.exitPosition(state, client, p, 'SQUARE_OFF', price ?? p.entryPrice);
      return;
    }
    if (price === null) return;

    // FADE target: watched here (not a resting order, so a filled target can never race the broker SL).
    if (p.target !== null && (p.side === 'LONG' ? price >= p.target : price <= p.target)) {
      this.log(state, `🎯 Target hit: ${p.symbol} ₹${price.toFixed(2)} vs target ₹${p.target.toFixed(2)} — exiting at market.`);
      await this.exitPosition(state, client, p, 'TARGET', price);
      return;
    }
    // Stop ladder (FADE): breakeven, then profit locks, from the best price seen so far (every tick, see trackBest).
    this.trackBest(p, price);
    if (!p.beDone && now.getTime() - p.lastBeAttempt >= BREAKEVEN_RETRY_MS) {
      const due = this.lockSteps(state.config).filter(([at, lk]) => p.bestR >= at && lk > (p.lockedR ?? -1) + 1e-9);
      if (due.length > 0) {
        const step = due[due.length - 1];
        const lockPx = this.lockPrice(p, step[1]);
        if (p.side === 'LONG' ? price <= lockPx : price >= lockPx) {
          // Already reversed through the level to lock (a fast spike between checks): take it now at market.
          this.log(state, `🔒 ${p.symbol} reached +${step[0]}R but is back at ₹${price.toFixed(2)}, through the +${step[1]}R lock ₹${lockPx.toFixed(2)} — exiting at market.`);
          await this.exitPosition(state, client, p, 'SL', price);
          return;
        }
        await this.moveStopToLock(state, client, p, step, now);
      }
    }

    const beyondSl = p.side === 'LONG' ? price <= p.sl : price >= p.sl;
    if (beyondSl) {
      if (state.isPaperTrade) {
        this.log(state, `🛑 Stop loss hit: ${p.symbol} ₹${price.toFixed(2)} vs SL ₹${p.sl.toFixed(2)}`);
        await this.exitPosition(state, client, p, 'SL', price);
        return;
      }
      // Live: the exchange SL should fill; if it has not within the grace period (gap through the limit), exit at market.
      if (p.slBreachAt === null) {
        p.slBreachAt = now.getTime();
      } else if (now.getTime() - p.slBreachAt >= SL_BREACH_GRACE_MS) {
        this.log(state, `🛑 ${p.symbol} ₹${price.toFixed(2)} is beyond the SL ₹${p.sl.toFixed(2)} and the broker SL has not filled — exiting at market.`);
        await this.exitPosition(state, client, p, 'SL', price);
        return;
      }
    } else {
      p.slBreachAt = null;
    }
  }

  // ── Broker stop-loss ───────────────────────────────────────────────────────

  /** SL-limit price a little beyond the trigger so a fast move still fills. */
  private slLimit(p: OpenPosition, trigger: number): number {
    const buf = Math.max(p.tick * 4, trigger * 0.005);
    return p.side === 'LONG' ? roundTo(trigger - buf, p.tick, 'down') : roundTo(trigger + buf, p.tick, 'up');
  }

  private async armStopLoss(state: EngineState, p: OpenPosition) {
    const trigger = roundTo(p.sl, p.tick, p.side === 'LONG' ? 'down' : 'up');
    const price = this.slLimit(p, trigger);
    const side: 'BUY' | 'SELL' = p.side === 'LONG' ? 'SELL' : 'BUY';
    for (let attempt = 1; attempt <= 2 && !p.slOrderId; attempt++) {
      try {
        p.slOrderId = await this.placeOrder(state, { symbol: p.symbol, exchange: 'NSE', product: 'MIS', qty: p.qty, side, orderType: 'SL', triggerPrice: trigger, price, intent: 'PROTECTIVE' });
        this.log(state, `🛡 Broker SL armed for ${p.symbol} (${p.slOrderId}): ${side} ${p.qty}, trigger ₹${trigger.toFixed(2)}, limit ₹${price.toFixed(2)}`);
      } catch (e: any) {
        this.log(state, `⚠ Broker SL placement for ${p.symbol} failed (attempt ${attempt}/2): ${e?.message || e}`);
      }
    }
  }

  /** Raises the best profit seen (in R) from one price. Called on every tick and every price refresh. */
  private trackBest(p: OpenPosition, price: number) {
    if (p.stopDist > 0 && price > 0) p.bestR = Math.max(p.bestR, ((price - p.entryPrice) * (p.side === 'LONG' ? 1 : -1)) / p.stopDist);
  }

  /** FADE stop ladder as [profit reached in R, profit locked in R]: breakeven, profit-lock steps, and infinite +1R trail when targetR === 0. */
  private lockSteps(cfg: ResolvedConfig): [number, number][] {
    if (cfg.setup !== 'FADE' && cfg.setup !== 'ORB' && cfg.setup !== 'OI_LIVE') return [];
    const steps: [number, number][] = [];
    if (cfg.breakevenAtR > 0) steps.push([cfg.breakevenAtR, cfg.breakevenLockR]);
    if (cfg.profitLock) {
      steps.push(...FADE_PROFIT_LOCK_STEPS);
      if (cfg.targetR === 0 || cfg.targetR > 3.2) steps.push(FADE_EXTENDED_LOCK_STEP);
      if (cfg.targetR === 0) {
        for (let at = 3.5; at <= FADE_TRAIL_MAX_AT_R; at += 1) steps.push([at, Number((at - FADE_TRAIL_ROOM_R).toFixed(2))]);
      }
    }
    return steps.sort((a, b) => a[0] - b[0]);
  }

  /** Stop price that locks `lockR` x the stop distance of profit (0 = the entry), rounded toward the entry. */
  private lockPrice(p: OpenPosition, lockR: number): number {
    return p.side === 'LONG'
      ? roundTo(p.entryPrice + lockR * p.stopDist, p.tick, 'down')
      : roundTo(p.entryPrice - lockR * p.stopDist, p.tick, 'up');
  }

  /** The R currently locked by a stop price (null = still behind the entry, i.e. the original stop). */
  private lockedROf(p: OpenPosition, sl: number): number | null {
    const locked = ((p.side === 'LONG' ? sl - p.entryPrice : p.entryPrice - sl) / p.stopDist);
    return locked >= -1e-6 ? Math.max(0, locked) : null;
  }

  /**
   * Moves the stop (and the broker SL order) to lock `step[1]` R once the trade reached `step[0]` R.
   * On failure the previous stop stays on the exchange and it is retried after BREAKEVEN_RETRY_MS.
   */
  private async moveStopToLock(state: EngineState, client: any, p: OpenPosition, step: [number, number], now: Date) {
    const [atR, lockR] = step;
    const allDone = (r: number) => this.lockSteps(state.config).every(([, lk]) => lk <= r + 1e-9);
    const newSl = this.lockPrice(p, lockR);
    if (p.side === 'LONG' ? newSl <= p.sl : newSl >= p.sl) {
      p.lastBeAttempt = 0;
      p.lockedR = Math.max(p.lockedR ?? 0, lockR);
      p.beDone = allDone(p.lockedR);
      return;
    }
    const tag = lockR === 0 ? '🔒 [BREAKEVEN]' : '🔒 [PROFIT LOCK]';
    const what = lockR === 0
      ? `stop moved to the entry ₹${newSl.toFixed(2)}`
      : `stop moved to ₹${newSl.toFixed(2)}, locking +${lockR}R (≈ ₹${(Math.abs(p.entryPrice - newSl) * p.qty).toFixed(0)})`;
    const reached = `+${atR}R (₹${(atR * p.stopDist * p.qty).toFixed(0)})`;

    if (state.isPaperTrade) {
      p.sl = newSl;
      p.lockedR = lockR;
      p.beDone = allDone(lockR);
      p.lastBeAttempt = 0;
      if (p.slOrderId) {
        this.prisma.order.updateMany({ where: { brokerOrderId: p.slOrderId, isPaperTrade: true, status: 'OPEN' }, data: { triggerPrice: newSl, price: newSl } }).catch(() => undefined);
      }
      this.log(state, `${tag} ${p.symbol} reached ${reached} — ${what}.`);
      return;
    }
    if (!p.slOrderId || !client?.modifyOrder) {
      p.lastBeAttempt = now.getTime();
      this.log(state, `⚠ ${tag} ${p.symbol}: no broker SL order to move right now — keeping ₹${p.sl.toFixed(2)}, retrying shortly.`);
      return;
    }
    const limit = this.slLimit(p, newSl);
    try {
      await client.modifyOrder(p.slOrderId, { triggerPrice: newSl, price: limit });
      p.sl = newSl;
      p.lockedR = lockR;
      p.beDone = allDone(lockR);
      // Only throttle failed broker edits; a succeeded step lets the next profit-lock trigger immediately on fast spikes.
      p.lastBeAttempt = 0;
      this.log(state, `${tag} ${p.symbol} reached ${reached} — broker SL ${p.slOrderId} ${what.replace('stop moved', 'moved')} (limit ₹${limit.toFixed(2)}).`);
    } catch (e: any) {
      p.lastBeAttempt = now.getTime();
      this.log(state, `⚠ ${tag} Could not move the broker SL for ${p.symbol} (${e?.message || e}). It stays at ₹${p.sl.toFixed(2)}; retrying in ${BREAKEVEN_RETRY_MS / 1000}s.`);
    }
  }

  // ── Exits ──────────────────────────────────────────────────────────────────

  /** Closes the open quantity at market and books the trade on the real fill (paper: at `refPrice`). */
  private async exitPosition(state: EngineState, client: any, p: OpenPosition, reason: ExitReason, refPrice: number) {
    if (!state.positions.includes(p)) return;
    p.lastExitAttempt = Date.now();
    const exitSide: 'BUY' | 'SELL' = p.side === 'LONG' ? 'SELL' : 'BUY';
    const match = { exchange: 'NSE', product: 'MIS' };

    if (state.isPaperTrade) {
      const id = `PAPER_EXIT_${Math.random().toString(36).substring(2, 10).toUpperCase()}`;
      await this.recordPaperOrder(state, p.symbol, exitSide, p.qty, refPrice, id, 'MARKET', 'COMPLETE');
      this.closePosition(state, p, refPrice, reason, id);
      return;
    }
    if (!client) {
      this.log(state, `🚨 No broker session — cannot exit ${p.symbol}. The broker SL stays active.`);
      return;
    }
    const kite = client['kite'] || client;

    // The rest of the entry must be dead first, or it could fill after the exit and reopen the position.
    if (p.pendingEntry) {
      await this.followOpenEntry(state, client, kite, p, Date.now(), true);
      if (p.pendingEntry) {
        p.retryExit = reason;
        this.alertOnce(state, p, 'exit-entry', `🚨 Exit of ${p.symbol} is waiting: the rest of entry ${p.pendingEntry.orderId} could not be cancelled. The stop stays active; retrying.`);
        return;
      }
    }

    // Cancel the protective order first; if it filled meanwhile, that fill is the exit.
    if (p.slOrderId) {
      const cancelled = await this.cancelStopConfirmed(client, kite, p.slOrderId);
      if (cancelled.result === 'FILLED') {
        const sl = cancelled.order!;
        this.log(state, `🛑 Broker SL ${p.slOrderId} (${p.symbol}) had already filled @ ₹${sl.avgPrice.toFixed(2)}`);
        this.closePosition(state, p, sl.avgPrice || p.sl, 'BROKER_SL', p.slOrderId);
        return;
      }
      if (cancelled.result === 'UNCONFIRMED') {
        // Sending the exit next to a live stop could fill both and reverse the position. The stop keeps protecting it meanwhile.
        p.retryExit = reason;
        this.alertOnce(state, p, 'exit-sl', `🚨 Exit of ${p.symbol} is waiting: its stop ${p.slOrderId} could not be confirmed cancelled, so no exit order was sent. The stop stays active; retrying.`);
        return;
      }
    }

    // Never send more than the broker holds; a lagging position book gets a few retries before "flat" is believed.
    let safety = await isSafeToExit(kite, p.symbol, exitSide, this.logger, match);
    for (let attempt = 0; attempt < 3 && !safety.safe; attempt++) {
      await sleep(700);
      safety = await isSafeToExit(kite, p.symbol, exitSide, this.logger, match);
    }
    if (safety.unknown) {
      p.retryExit = reason;
      p.slOrderId = null;
      this.log(state, `⚠ Zerodha positions for ${p.symbol} could not be read — exit not sent. Re-arming the SL and retrying.`);
      await this.armStopLoss(state, p);
      return;
    }
    if (!safety.safe) {
      const exit = await getCompletedBrokerExitDetails(kite, p.symbol, p.slOrderId, null, exitSide, this.logger, match);
      const px = exit.found && exit.exitPrice > 0 ? exit.exitPrice : refPrice;
      this.log(state, `ℹ [AUTO-SYNC] ${p.symbol} is already flat at the broker (qty ${safety.brokerQty}). No order sent.`);
      this.closePosition(state, p, px, 'BROKER_SYNC', exit.orderId);
      return;
    }

    const exitQty = Math.min(p.qty, Math.abs(safety.brokerQty));
    let orderId: string | null = null;
    try {
      orderId = await this.placeOrder(state, { symbol: p.symbol, exchange: 'NSE', product: 'MIS', qty: exitQty, side: exitSide, orderType: 'MARKET', intent: 'EXIT' });
    } catch (e: any) {
      this.alertOnce(state, p, 'exit-failed', `❌ Exit order for ${p.symbol} failed: ${e?.message || e}. Re-arming the SL and retrying.`);
      p.retryExit = reason;
      p.slOrderId = null;
      await this.armStopLoss(state, p);
      return;
    }
    const o = await this.awaitOrder(client, orderId, 5000);

    await sleep(500);
    const after = await getLiveBrokerPosition(kite, p.symbol, this.logger, match);
    // isOpen with netQty 0 means the position book could not be read; then only a COMPLETE exit order counts as flat.
    const unreadable = after.isOpen && after.netQty === 0;
    const held = Math.abs(after.netQty);
    const remaining = held > 0 ? held : p.qty - (o?.filledQty ?? 0);
    if (remaining > 0 && (held > 0 || (unreadable && o?.status !== 'COMPLETE'))) {
      p.qty = remaining;
      p.slOrderId = null;
      p.retryExit = reason;
      this.alertOnce(state, p, 'not-flat', `🚨 ${p.symbol} not confirmed flat after the exit order (${o?.status ?? 'status unknown'}, broker qty ${unreadable ? 'unreadable' : after.netQty}). Re-arming the SL for ${remaining} qty and retrying.`);
      await this.armStopLoss(state, p);
      return;
    }

    const px = o && o.avgPrice > 0 ? o.avgPrice : refPrice;
    if (!o || !(o.avgPrice > 0)) this.log(state, `⚠ Exit fill price not confirmed for ${orderId ?? p.symbol}; using ₹${refPrice.toFixed(2)}. The order book holds the real price.`);
    this.closePosition(state, p, px, reason, orderId);
  }

  /** Books the trade's result and removes the position. No orders are placed here. */
  private closePosition(state: EngineState, p: OpenPosition, exitPrice: number, reason: ExitReason, orderId: string | null) {
    if (!state.positions.includes(p)) return;
    const pnl = (exitPrice - p.entryPrice) * p.qty * (p.side === 'LONG' ? 1 : -1);
    state.realizedTodayRs += pnl;
    if (pnl > 0) state.winsToday++;
    else if (pnl < 0) state.lossesToday++;

    if (state.isPaperTrade && p.slOrderId) {
      this.prisma.order.updateMany({ where: { brokerOrderId: p.slOrderId, isPaperTrade: true, status: 'OPEN' }, data: { status: 'CANCELLED' } }).catch(() => undefined);
    }
    const label: Record<ExitReason, string> = {
      SL: 'Stop Loss Hit', TARGET: 'Target hit', TREND: '15/40 EMA crossback', SQUARE_OFF: '15:05 square-off', MANUAL: 'Manual square-off', BROKER_SL: 'Broker SL filled',
      BROKER_SYNC: 'Closed outside the engine', NO_PROTECTION: 'Exited (no broker SL)',
    };
    this.log(state, `🏁 ${label[reason]} — ${p.symbol} exit at ₹${exitPrice.toFixed(2)} (${p.side} entry ₹${p.entryPrice.toFixed(2)}) | Realized P&L: ₹${pnl.toFixed(2)} | Today: ₹${state.realizedTodayRs.toFixed(2)} (${state.winsToday}W/${state.lossesToday}L, ${state.tradesToday}/${state.config.maxPositions} trades) [${orderId ?? 'n/a'}]`);
    logSignal('EXIT', state.strategyId, { engine: 'STOCKS_IN_PLAY', setup: state.config.setup, symbol: p.symbol, side: p.side, reason, entry: p.entryPrice, exit: exitPrice, qty: p.qty, pnl, rvol: p.rvol, heldMs: Date.now() - p.openedAt, isPaper: state.isPaperTrade });

    state.positions = state.positions.filter((x) => x !== p);
    this.armFadeReentry(state, p, reason, pnl);
    emitStrategyUpdate(state.strategyId, state.logs, () => this.snapshot(state));
  }

  /** FADE: after a full stop-out (the original stop, at a loss) watch the same stock for a re-entry, if any are left today. */
  private armFadeReentry(state: EngineState, p: OpenPosition, reason: ExitReason, pnl: number) {
    const cfg = state.config;
    if (cfg.setup !== 'FADE' || !(cfg.fadeReentries > 0) || state.stopping || p.run || p.rangeFallback || p.orbFallback) return;
    if ((reason !== 'SL' && reason !== 'BROKER_SL') || p.lockedR !== null || !(pnl < 0)) return;
    const now = new Date();
    if (getIstHhmm(now) >= FADE_REENTRY_LAST_CLOSE_HHMM) return;
    if (state.reentriesToday >= cfg.fadeReentries) {
      this.log(state, `ℹ ${p.symbol}: no re-entry — the ${cfg.fadeReentries} re-entr${cfg.fadeReentries === 1 ? 'y' : 'ies'} for today are used.`);
      return;
    }
    state.reentry = { symbol: p.symbol, side: p.side, stopAtMs: now.getTime(), checkedClose: 0 };
    this.log(state, `👀 ${p.symbol} re-entry watch (${state.reentriesToday + 1}/${cfg.fadeReentries}): ${p.side === 'SHORT' ? 'short again on the first 5m close back below' : 'buy again on the first 5m close back above'} VWAP, until the 11:30 close.`);
  }

  // ── Orders and records ─────────────────────────────────────────────────────

  /** Zerodha's order book; null when it cannot be read (never to be taken as "no orders"). */
  private async readOrderBook(kite: any): Promise<any[] | null> {
    try {
      const orders: any[] = await kite.getOrders();
      return Array.isArray(orders) ? orders : null;
    } catch {
      return null;
    }
  }

  private async readOrder(kite: any, orderId: string): Promise<OrderSnap | null> {
    const orders = await this.readOrderBook(kite);
    const o = orders?.find((x: any) => x.order_id === orderId);
    return o ? toOrderSnap(o) : null;
  }

  /**
   * Waits until `done` holds for the order, or `maxMs` passes; returns the last state seen. A websocket postback that
   * satisfies `done` ends the wait at once; otherwise the order book is read after 200 ms, then every 400 ms.
   */
  private async waitOrder(client: any, orderId: string, maxMs: number, done: (o: OrderSnap) => boolean): Promise<OrderSnap | null> {
    const kite = client['kite'] || client;
    const deadline = Date.now() + maxMs;
    const pushedDone = () => {
      const pushed = this.pushedOrder(orderId);
      // A COMPLETE postback without a price is left to the order book.
      return pushed && done(pushed) && !(pushed.filledQty > 0 && !(pushed.avgPrice > 0)) ? pushed : null;
    };
    let last: OrderSnap | null = null;
    let wait = 200;
    do {
      const early = pushedDone();
      if (early) return early;
      await this.waitForOrderEvent(orderId, Math.max(0, Math.min(wait, deadline - Date.now())));
      wait = 400;
      const pushed = pushedDone();
      if (pushed) return pushed;
      last = (await this.readOrder(kite, orderId)) ?? last;
      if (last && done(last)) return last;
    } while (Date.now() < deadline);
    return pushedDone() ?? last;
  }

  /** Polls until the order is final or `maxMs` passes; returns the last state seen. */
  private awaitOrder(client: any, orderId: string, maxMs: number): Promise<OrderSnap | null> {
    return this.waitOrder(client, orderId, maxMs, isFinalOrder);
  }

  /** Polls until anything has filled, the order is final, or `maxMs` passes; returns the last state seen. */
  private awaitFirstFill(client: any, orderId: string, maxMs: number): Promise<OrderSnap | null> {
    return this.waitOrder(client, orderId, maxMs, (o) => isFinalOrder(o) || (o.filledQty > 0 && o.avgPrice > 0));
  }

  private async recordPaperOrder(state: EngineState, symbol: string, side: 'BUY' | 'SELL', qty: number, price: number, orderId: string, orderType: 'MARKET' | 'SL', status: 'OPEN' | 'COMPLETE', triggerPrice?: number) {
    await this.orderGateway.recordEngineOrder({
      userId: state.userId,
      accountId: state.brokerAccountId,
      strategyId: state.strategyId,
      executionId: state.executionId,
      symbol,
      exchange: 'NSE',
      side,
      orderType,
      product: 'MIS',
      qty,
      price,
      triggerPrice: triggerPrice ?? null,
      brokerOrderId: orderId,
      status,
      isPaper: true,
    });
  }

  // ── Logging ────────────────────────────────────────────────────────────────

  private log(state: EngineState, msg: string) {
    const ts = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
    pushEngineLog(state.logs, `[${ts}] ${msg}`);
    this.logger.log(`[${state.executionId}] ${msg}`);
  }

  /** Logs a problem that needs the user, and (live) sends it to the optional webhook. */
  private alert(state: EngineState, msg: string) {
    this.log(state, msg);
    if (!state.isPaperTrade) void sendAlert(`Stocks-in-Play: ${msg}`);
  }

  /** `alert`, once per position and problem, for checks that retry every few seconds. */
  private alertOnce(state: EngineState, p: OpenPosition, key: string, msg: string) {
    if (!p.alerted) p.alerted = new Set();
    if (p.alerted.has(key)) return;
    p.alerted.add(key);
    this.alert(state, msg);
  }

  /** `alert`, once per engine problem until it clears (see `clearAlertKey`). */
  private alertKey(state: EngineState, key: string, msg: string) {
    if (state.alertedKeys.has(key)) return;
    state.alertedKeys.add(key);
    this.alert(state, msg);
  }

  /** The problem behind `alertKey` is over: say so once, and allow a fresh alert if it comes back. */
  private clearAlertKey(state: EngineState, key: string, msg: string) {
    if (!state.alertedKeys.delete(key)) return;
    this.alert(state, msg);
  }

  private tickSucceeded(state: EngineState) {
    state.tickErrors = 0;
    this.clearAlertKey(state, 'tick-errors', `✅ The engine is running normally again.`);
    this.clearAlertKey(state, 'stuck', `✅ The engine is running normally again.`);
    // Open positions must keep getting prices, or the target, the lock and the 15:05 square-off are blind.
    const now = Date.now();
    const hhmm = getIstHhmm(new Date(now));
    if (hhmm < MARKET_OPEN_HHMM || hhmm >= SQUARE_OFF_HHMM) return;
    for (const p of state.positions) {
      if (now - p.openedAt < NO_PRICE_ALERT_MS) continue;
      if (now - p.ltpAt > NO_PRICE_ALERT_MS) {
        this.alertOnce(state, p, 'no-price', `🚨 No price for ${p.symbol} for over ${NO_PRICE_ALERT_MS / 1000} s (websocket and REST). Its broker stop is still at Zerodha; the target and the stop moves cannot run until prices return.`);
      } else if (p.alerted?.delete('no-price')) {
        this.alert(state, `✅ Prices for ${p.symbol} are back.`);
      }
    }
  }

  private tickFailed(state: EngineState, err: any) {
    state.tickErrors++;
    if (state.tickErrors >= TICK_ERROR_ALERT_COUNT) {
      this.alertKey(state, 'tick-errors', `🚨 The engine has failed ${state.tickErrors} times in a row (last: ${err?.message || err}). Open positions keep their broker stop; check the console.`);
    }
  }

  private async persistLogs(state: EngineState, force = false) {
    try {
      await persistExecutionLogs(this.prisma, state.executionId, state.logs, force);
      emitStrategyUpdate(state.strategyId, state.logs, () => this.snapshot(state));
    } catch { /* logging must not disturb trading */ }
  }
}
