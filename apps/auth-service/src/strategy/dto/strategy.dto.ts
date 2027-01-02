import { IsString, IsEnum, IsOptional, IsBoolean } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export enum StrategyTypeEnum {
  BREAKOUT_15MIN = 'BREAKOUT_15MIN',
  EMA_VWAP_CROSSOVER = 'EMA_VWAP_CROSSOVER',
  STOCKS_IN_PLAY = 'STOCKS_IN_PLAY',
  EMA_RSI_OPTIONS = 'EMA_RSI_OPTIONS',
  DAILY_SCALPER = 'DAILY_SCALPER',
  STOCK_IRON_CONDOR = 'STOCK_IRON_CONDOR',
  NIFTY_OPTIONS_SCALPER = 'NIFTY_OPTIONS_SCALPER',
}

// ─── Breakout 15-Min Config ────────────────────────────────────────────────────
export interface Breakout15MinConfig {
  symbol: string;
  exchange: string;
  instrumentType: 'INDEX' | 'STOCK' | 'OPTION';
  qty: number;
  product: 'MIS' | 'NRML';
  stopLossRs: number;
  targetRs: number;
  exitExactAtTarget?: boolean;      // Exit immediately at exact target profit (e.g. ₹500) and stop loss (e.g. ₹500) without trailing
  maxTradesPerDay: number;
  minPremium?: number;
  maxPremium?: number;

  // Dynamic & High-Accuracy Volatility Upgrades
  enableDynamicAtr?: boolean;       // Enable live ATR(14) scaling (default: true)
  atrPeriod?: number;              // ATR calculation period (default: 14)
  atrBufferMultiplier?: number;    // Breakout buffer threshold = ATR * multiplier (default: 0.15)
  atrSlMultiplier?: number;        // Stop loss distance = ATR * multiplier (default: 1.0)
  riskRewardRatio?: number;        // Dynamic Risk:Reward target (default: 2.0)
  enableVwapFilter?: boolean;      // Confirm breakout direction with VWAP & 9/21 EMA (default: true)
  enableVolumeFilter?: boolean;    // Require volume confirmation (default: true)
  minRvol?: number;                // Relative volume threshold (default: 1.2)
  enableFakeoutReversal?: boolean; // Capitalize on failed breakouts / liquidity traps (default: true)
  enableBreakevenTrail?: boolean;  // Trail SL to cost upon reaching +0.7R profit (default: true)
  breakevenTriggerR?: number;      // R-multiple to trigger breakeven (default: 0.7)
  enableTrailingSl?: boolean;      // Dynamic candle-by-candle trailing (default: true)
  moneyness?: 'ATM' | 'ITM';       // Option strike moneyness (default: 'ITM')

  // Enterprise Dynamic Sizing, Server SL & Uncapped Trailing Upgrades
  maxCapital?: number;             // Dynamic capital allocation in INR (default: account margin or 15,000)
  lots?: number;                   // Lots for index options (default: 1)
  enableServerSl?: boolean;        // Arm server-side Stop Loss directly on Zerodha exchange (default: true)
  enableUncappedMomentum?: boolean;// Ride momentum runners past Target 1 milestone with dynamic trailing (default: true)
  enableMarketTrendFilter?: boolean;// Align stock breakouts with broader NIFTY 50 trend (default: true)
  enableDailyPnLLock?: boolean;    // Lock trading for the day upon achieving target or max loss (default: true)

  // Institutional Edge & Stop-Loss Elimination Upgrades
  useStructuralCandleSl?: boolean;  // Set SL to breakout candle extreme (45-80 pts) instead of wide 15m range (default: true)
  maxOpeningRangePts?: number;      // Skip days where 15m opening range is overstretched (>300 Bank Nifty, >120 Nifty) (default: 300)
  primeWindowEndTime?: string;      // Restrict breakout entries to morning momentum window (default: '11:30')
  enableRsiFilter?: boolean;        // Momentum trend alignment: RSI(14) > 55 for Long, < 45 for Short (default: true)

  // Dual-Edge Institutional Upgrade: Breakout Retest + Liquidity Sweep Trap Engine
  enableTrapReversal?: boolean;       // Capitalize on failed breakouts / liquidity sweep traps (Turtle Soup / 2B) (default: true)
  enableRetestConfirmation?: boolean; // Require retest bounce or follow-through before entering trend breakout (default: true)
  enableCprFilter?: boolean;          // Central Pivot Range (CPR) trend/range candidate filter (default: true)
  cprNarrowThresholdPct?: number;     // Narrow CPR threshold % for trend day eligibility (default: 0.18)
  trapSlBufferPts?: number;           // Stop loss buffer points beyond sweep extreme (default: 10)

  // Institutional Timeframe & EMA/VWAP Trailing Upgrades
  entryTimeframe?: '1min' | '3min' | '5min';   // Lower timeframe for trap/breakout entries (default: '3min')
  enableEmaVwapTrailing?: boolean;            // Ride trend dynamically along EMA & VWAP (default: true)
  trailingEmaPeriod?: number;                 // Trailing EMA period, e.g. 9 or 15 (default: 9)
  trailingVwapSource?: 'both' | 'ema' | 'vwap'; // Trailing support baseline (default: 'both')

  // Systematic Profitability & Capital Preservation Pillars
  maxLossesPerDay?: number;                   // '1 Loss & Done' shield: Halt on 1 SL hit to prevent chop drawdowns (default: 1)
  enableMiddayChopFilter?: boolean;          // Skip new entries during 11:45-13:00 European transition chop (default: true)
  middayDeadZoneStart?: string;              // Dead zone start time IST (default: '11:45')
  middayDeadZoneEnd?: string;                // Dead zone end time IST (default: '13:00')
  enablePartialBooking?: boolean;            // The Banker & The Runner: Book 50% at 1.8R, trail remainder on EMA/VWAP (default: true)
  partialBookingPct?: number;                // Percentage of position to book (default: 50)
  partialBookingR?: number;                  // R-multiple trigger for partial booking (default: 1.8)
  enableCprSupportResistance?: boolean;      // Live Zerodha CPR Support/Resistance hurdle & regime gate (default: true)
  enableParabolicVwapLock?: boolean;         // Lock profits using VWAP when trade goes parabolic (>2.5% gain or +2R) (default: true)
  enableTwoCandleEmaConfirmation?: boolean;  // Require 2nd candle confirmation before exiting on EMA to prevent shakeouts (default: true)
  enableTrendReEntry?: boolean;              // Allow 1 trend continuation re-entry if price reclaims EMA with volume (default: true)
  allowExpiryDay?: boolean;                  // Trade 0-DTE same-day expiring options (default: false -> rolls to next expiry)
  adxThreshold?: number;                     // Min ADX(14) for trend ORB entries (default: 22)
  adxMaxTrap?: number;                       // Max ADX(14) for trap reversal entries (default: 25)
  maxOrAtrRatio?: number;                    // Max 15m Opening Range / Daily ATR14 ratio (default: 0.55)
  stagnationMinutes?: number;                // Exit flat option trades stuck near entry after N min (default: 0 = off)
  entryCutoffTime?: string;                  // Stop taking new entries after this IST time (HH:MM)
  squareOffTime?: string;                    // Mandatory intraday square-off IST time (default '15:05', max '15:15')
}

export interface EmaVwapCrossoverConfig {
  symbol: string;
  exchange: string;
  emaPeriod: number;
  vwapSource?: 'close' | 'hlc3';
  entryTimeframe?: '1min' | '5min'; // Candles used to FIND entries (default '5min'). 1min is equity-only and starts at 09:16; the stop-loss and the 15-EMA trend exit always use 5m structure.
  isOptionBuyingOnly: boolean;
  qty: number;
  lots: number;
  product: 'MIS' | 'NRML';
  maxTradesPerDay: number;
  stopLossRs: number;
  targetRs: number;
  exitExactAtTarget?: boolean;      // Exit immediately at exact target profit (e.g. ₹500) and stop loss (e.g. ₹500) without trailing
  minPremium?: number;
  maxPremium?: number;
  enableProfitFloor?: boolean;
  profitFloorBufferRs?: number;
  enableOpenLowHighTrigger?: boolean; // Enable Open = Low (Buy) & Open = High (Sell) Opening Drive (default: true)
  enableMarketTrendFilter?: boolean;  // Optional: block trades against NIFTY 50 direction (default: OFF — stocks often move independently)
  enableRvolVolumeFilter?: boolean;   // Volume confirmation on every setup's signal candle (time-of-day RVOL) (default: true)
  enableDynamicVolume?: boolean;      // Judge volume against each stock's OWN same-time history (10 sessions) instead of one flat multiple (default: true)
  minVolumeZ?: number;                // Dynamic gate: min z-score of the signal candle's volume vs own history (default: 1.5)
  minRvolFloor?: number;              // Dynamic gate: also require at least this multiple of the stock's own average (default: 1.5)
  minRvol?: number;                   // Fallback flat multiple vs. other days' same-time-slot volume, when a stock has no 10-session history yet (default: 2.5)
  trailingRvolFloor?: number;         // Last-resort flat multiple vs. today's own preceding candles, used only when no cross-day baseline exists at all (default: 1.3, kept low because the baseline is already inflated by the same trend it's checking)
  targetMode?: 'FULL' | 'PARTIAL' | 'QUICK' | 'EMA'; // Exit target (default FULL): FULL = one volatility target, no trailing | PARTIAL = book part at the volatility target, rest rides the 15-EMA candle-close exit | QUICK = book part at a small ~0.5R target, rest rides | EMA = no target, the whole position rides the 15-EMA candle-close exit. Ignored when exitExactAtTarget (₹ target) is on.
  targetAtrMultiple?: number;         // FULL/PARTIAL first target = this x the stock's daily ATR% (default 0.5)
  quickTargetR?: number;              // QUICK first target in R multiples of the structural stop (default 0.5)
  partialBookFraction?: number;       // PARTIAL/QUICK: fraction of the position sold at the first target (default 0.5)
  stagnationMinutes?: number;         // Close a trade still within 0.25% of entry after this many minutes (default 35, 0 = off)
  maxStopPct?: number;                // Widest structural stop-loss, % of entry (default 2.2). Tighter = bigger qty for the same ₹ risk
  profitLock?: boolean;               // EMA target mode: at +1.5R move the stop to +0.5R, at +3R to +2R (default true)
  minDayMovePct?: number;             // Skip entries less than this % past the previous close in the trade's direction (default 1.5, 0 = off)
  slowTrail?: boolean;                // EMA target mode: once +1.5R, exit on a 5m close across the 40-EMA instead of the 15-EMA (default true)
  partialMoveSlToBreakeven?: boolean; // PARTIAL/QUICK: move the runner's stop to break-even after booking (default true)
  enableTickTrailExit?: boolean;      // Intra-candle EMA/VWAP trailing exits (default: OFF). OFF = exit only on a 5m candle CLOSE across the 15-EMA + structural SL
  enableDailyPnLLock?: boolean;       // One-and-Done rule: lock day on hitting profit target or max loss (default: true)
  enableParabolicVwapLock?: boolean;  // Lock profits using VWAP when trade goes parabolic (>2.5% gain or +2R) (default: true)
  enableTwoCandleEmaConfirmation?: boolean; // Require 2nd candle confirmation before exiting on EMA to prevent shakeouts (default: true)
  enableEmaCandleExit?: boolean;      // Exit immediately when a confirmed 5m candle closes against trend across 15-EMA (default: true)
  enableTrendReEntry?: boolean;       // Allow 1 trend continuation re-entry if price reclaims EMA with volume (default: true)
  minStockPrice?: number;             // Minimum stock price floor for auto scanner (default: ₹50 for Stock Picker, ₹30 legacy)
  minAvgValueCr?: number;             // Minimum 10-session average daily traded value in ₹ Cr (default: 10 for Stock Picker, 0 = off)
  scanDepth?: number;                 // Auto mode: top-ranked stocks checked for a setup on every scan; the best-scoring setup is traded (default: 20, max 25)
  maxArmedSetups?: number;            // Auto mode: setups watched at once (tracked one included); the first to trigger is entered, ties by score (default 1 = only the tracked one, max 5)
  enableHybridTrailing?: boolean;     // Hybrid mode: In Exact Target mode, trail SL to 15-EMA & VWAP with 0.30% noise buffer once Break-Even is locked (default: true)
  entryCutoffTime?: string;           // Optional user-set entry cutoff, IST (default: '09:45' for Stock Picker; capped before squareOffTime)
  squareOffTime?: string;             // Optional user-set intraday square-off IST time (default: '15:05', max '15:15')
  disabledSetupTypes?: string[];      // Setup types to skip (default: ['TREND_BREAKOUT'] — negative expectancy in backtest)
}

export interface StocksInPlayConfig {
  setup?: 'ORB' | 'FADE' | 'TREND' | 'OI' | 'OI_LIVE'; // ORB = break of the first candle (default); FADE = short the overbought rollover of a gap-up stock in play, 09:20-09:45; TREND = first 15/40 EMA crossover of the top-RVOL stock(s), with the gap; OI = short yesterday's top futures-OI short build-up in the 09:00-09:07 pre-open auction (stopPct default 1, targetR 3, 1 trade/day); OI_LIVE = live OI board 09:21-11:00, first F&O stock with price >= 1% against yesterday and futures OI >= 5% up (short or long build-up), stopPct default 1.8, no target, 1 trade/day
  watchCount?: number;                 // TREND: stocks watched from 09:20, highest first-candle RVOL first (default 1, max 10)
  withGapOnly?: boolean;               // TREND: never short a gap-up stock or buy a gap-down one (default true)
  stopPct?: number;                    // FADE: stop distance as % of the fill (default 1.2; fallback when stopAtrMult is 0)
  stopAtrMult?: number;                // FADE: volatility-scaled SL% = clamp(stopAtrMult * (ATR / prevClose * 100), stopMinPct, stopMaxPct) (0 = fixed stopPct; recommended 0.4)
  stopMinPct?: number;                 // FADE: minimum ATR-scaled stop distance % (default 1.0)
  stopMaxPct?: number;                 // FADE: maximum ATR-scaled stop distance % (default 2.5)
  maxGapPct?: number;                  // FADE: skip candidates whose opening gap |open/prevClose - 1| * 100 exceeds this % (0 = off; default 8)
  targetR?: number;                    // FADE: target at this multiple of the stop (default 3.5; 0 = no target, exit at the stop or 15:05)
  breakevenAtR?: number;               // FADE: stop moved to the entry at this multiple of the stop in profit (default 1; 0 = off)
  breakevenLockR?: number;             // FADE: profit that first stop move locks in R (default 0.2; 0 = the entry)
  wickStopMaxPct?: number;            // FADE: when the day's high (short) / low (long) is beyond the stopPct stop but within this % of the price, the stop goes just past it and the quantity shrinks (0 = off, max 6)
  fadeReentries?: number;             // FADE: after a full stop-out, enter the same stock again on a 5m close back below VWAP (long: above) until 11:30, up to this many times a day (0 = off, max 2)
  skipNearPdlR?: number;               // FADE: skip a signal when yesterday's low (short) / high (long) is less than this many R ahead (default 0 = off)
  profitLock?: boolean;                // FADE: lock +0.4R at +1.5R, +0.7R at +1.8R, +1.4R at +2.5R, +2.1R at +3.2R (default true)
  fadeLongs?: boolean;                 // FADE: also buy gap-down stocks (>=12x RVOL) on an oversold turn-up + first-candle-high break above VWAP (default true; maxPositions = trades a day over both sides)
  pickerFallback?: boolean;           // FADE: master fallback opt-out (setting false disables orbFallback/rangeFallback and legacy EMA-VWAP fallback; default true)
  orbFallback?: boolean;              // FADE: when Fade finishes with 0 trades (at 09:20 or after candidates expire), short red 1st-5m-candle ORB breakdowns (RVOL >= 10, ATR >= 1.5%) until 11:45 IST (default true)
  rangeFallback?: boolean;            // FADE: legacy tight 5-day range breakdown fallback until 13:00 (default false; setting true overrides orbFallback)
  runShort?: boolean;                 // FADE: run-up short add-on — any liquid stock up >= 4% from its open on >= 2x usual volume, shorted on the same overbought rollover (5m closes 09:30-10:15); 1 extra trade a day (default false)
  stopLossRs: number;                  // Max loss per trade (₹): fallback/fixed loss cap when riskPct is 0
  riskPct?: number;                    // Dynamic risk % of free Zerodha funds (0 = off, use fixed stopLossRs; e.g. 2 = 2% of equity)
  maxRiskRs?: number;                  // Optional hard rupee cap when riskPct > 0 (0 = no upper cap)
  maxPositions?: number;               // positions open together and trades per day (default 2, max 5)
  minRvol?: number;                    // first 5m candle volume vs its 10-session average (default 10)
  stopAtrFraction?: number;            // stop distance as a fraction of the 14-day ATR (default 0.2)
  minAvgValueCr?: number;              // min average daily traded value over 14 sessions, ₹ crore (default 25)
  minPrice?: number;                   // min stock price (default ₹50)
  allowShorts?: boolean;               // trade red first candles short (default true)
  allowLongs?: boolean;                // trade green first candles long (default false: no edge in the backtest)
  requireVwap?: boolean;               // ORB / OI_LIVE: require price on VWAP side at entry (short < VWAP, long > VWAP)
  minAtrPct?: number;                  // ORB / OI_LIVE: minimum 14-day ATR% (default 2.0 for OI_LIVE when VWAP gate on, 0 for ORB)
  oiBoost?: boolean;                   // ORB: prioritize candidates confirmed by live Futures OI buildup
  leverage?: number;                   // intraday leverage used for sizing (default 4, max 5)
  // Capital is not configurable: sized on the free Zerodha funds at each entry (paper: the same, else ₹15,000).
  entryCutoffTime?: string;            // no new entries from this IST time (default '15:00')
  squareOffTime?: string;              // intraday square-off IST time (default '15:05', max '15:15')
}

export interface OptionScalperConfig {
  symbol: string;                      // 'NIFTY 50' | 'SENSEX'
  exchange: string;                    // 'NSE' | 'BSE'
  instrumentType?: 'INDEX' | 'OPTION';
  product: 'MIS' | 'NRML';
  lots: number;                        // Contract lots (default 1)
  qty?: number;
  stopLossRs: number;                  // Max risk per trade in ₹ (default 650 NIFTY / 700 SENSEX)
  targetRs: number;                    // Profit target in ₹ (default 975 NIFTY / 1050 SENSEX)
  maxTradesPerDay: number;             // Ultra-selective default: 1 (0 trades on weak/choppy days is normal)
  maxLossesPerDay?: number;            // Default: 1
  moneyness?: 'ITM' | 'ATM';           // Option strike moneyness (default 'ITM')
  minPremium?: number;                 // Min option premium ₹ (default 80)
  maxPremium?: number;                 // Max option premium ₹ (default 400)
  allowExpiryDay?: boolean;            // Trade same-day expiring contracts (default false -> rolls to next expiry)
  enableTrendPullback?: boolean;       // 5m Futures ADX + EMA15/50 + VWAP pullback (default true)
  enableArmedXover?: boolean;        // Optional 6-bar coiled EMA15×VWAP breakout (default false -> PB + Direct Xover)
  enableTrapReclaim?: boolean;         // 1m Futures ORH/ORL/PDH/PDL liquidity sweep & reclaim (default false)
  enableChainFilter?: boolean;         // Live Kite ATM±2 Option Chain ΔOI + wall + straddle check (default true)
  enableDepthGate?: boolean;           // Live Kite 5-level bid/ask spread + top-3 depth + imb5 gate (default true)
  enableSrTargetGate?: boolean;        // Market S/R (PDH/PDL/ORH/ORL + OI Wall) room check & target/trail tightening (default true)
  exitMode?: 'RUNNER' | 'SCALP';       // RUNNER (default): uncapped until 5m EMA15 close or Market S/R target; SCALP: fixed R target + 1m peak trail
  enableDynamicSl?: boolean;           // Scale option SL by 0.65×Futures ATR14_5m and skip if > stopLossRs budget (default true)
  riskRewardRatio?: number;            // Target R-multiple when enableDynamicSl is on (default 1.5)
  maxSpreadPts?: number;               // Override spread limit in option pts (default 0.50 NIFTY / 1.75 SENSEX)
  adxThreshold?: number;               // Min 5m ADX(14) for trend pullback (default 22)
  minRvol?: number;                    // Min futures signal-bar volume multiple (default 1.25)
  enableBreakevenTrail?: boolean;      // Move SL to cost+ at +0.6R, lock +0.4R at +1.0R and trail (default true)
  stagnationMinutes?: number;          // Exit flat option trades after N min to avoid theta decay (default 12, 0 = off)
  enableMiddayChopFilter?: boolean;    // Skip new entries during 12:15-13:15 IST chop (default true)
  middayDeadZoneStart?: string;        // Default '12:15'
  middayDeadZoneEnd?: string;          // Default '13:15'
  startTime?: string;                  // Entry window start IST (default '09:45')
  entryCutoffTime?: string;            // Entry window end IST (default '13:45')
  squareOffTime?: string;              // Intraday square-off IST time (default '15:05', max '15:15')
}

export interface StockIronCondorConfig {
  symbol?: string;                     // 'AUTO' (top-2 blue chips)
  exchange?: string;                   // 'NFO'
  instrumentType?: 'OPTION';
  product: 'NRML';                     // Positional NRML (exempt from 15:05 MIS flattener)
  maxCapital: number;                  // Starting/base capital budget in ₹ (default 100000)
  maxPositions: number;                // Concurrent stock condors (default 2)
  scaleLots?: boolean;                 // Compound lots on top-2 as equity grows (default true)
  maxLots?: number;                    // Upper cap per condor (default 4)
  bookProfitPerLot: number;            // Quick profit booking per lot in ₹ (default 2500 -> A1)
  otmPct?: number;                     // Short strike OTM % (default 4.0)
  wingPct?: number;                    // Protective wing further OTM % (default 5.0)
  minWingRs?: number;                  // Minimum wing option price ₹ (default 1.5)
  minCreditRs?: number;                // Minimum net credit per lot ₹ (default 1500)
  maxMarginPerTrade?: number;          // Max 1-lot condor margin cap ₹ (default 65000)
  minAvgValueCr?: number;              // Min 20d average turnover ₹ Cr (default 250)
  maxAtrPct?: number;                  // Max ATR14 / Close % (default 2.4)
  rsiLo?: number;                      // Min daily RSI(14) (default 40)
  rsiHi?: number;                      // Max daily RSI(14) (default 60)
  maxHv?: number;                      // Optional max HV20 cap (0 = off, e.g. 0.30)
  minDte?: number;                     // Min DTE to enter (default 8)
  maxDte?: number;                     // Max DTE to enter (default 32)
  exitDte?: number;                    // Physical-settlement cutoff DTE (default 5)
  maxHoldDays?: number;                // Max calendar hold days (default 10)
  cooldownDays?: number;               // Days before re-entering same symbol after close (default 2)
  preEvBlockDays?: number;             // Block new entries within N days of NSE event (default 10)
  preEvExitDays?: number;              // Exit open condor within N days of NSE event (default 1)
  maxSpreadPct?: number;               // Max bid-ask spread % per leg (default 4.0)
  monthlyLossLimitRs?: number;         // Pause new condors for the month at -₹X (0 = off)
  entryStartTime?: string;             // Scan/entry window start IST (default '09:30')
  entryCutoffTime?: string;            // Scan/entry window end IST (default '15:15')
}


export class CreateStrategyDto {
  @ApiProperty({ example: 'Nifty 15-Min Breakout' })
  @IsString()
  name: string;

  @ApiProperty({ enum: StrategyTypeEnum })
  @IsEnum(StrategyTypeEnum)
  type: StrategyTypeEnum;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  brokerAccountId?: string;

  @ApiProperty({ description: 'JSON-serialised strategy config' })
  @IsString()
  config: string;

  @ApiPropertyOptional({ default: true })
  @IsBoolean()
  @IsOptional()
  isPaperTrade?: boolean;
}

export class UpdateStrategyDto {
  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  name?: string;

  @ApiPropertyOptional({ enum: StrategyTypeEnum })
  @IsEnum(StrategyTypeEnum)
  @IsOptional()
  type?: StrategyTypeEnum;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  config?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  brokerAccountId?: string;

  @ApiPropertyOptional()
  @IsBoolean()
  @IsOptional()
  isActive?: boolean;

  @ApiPropertyOptional()
  @IsBoolean()
  @IsOptional()
  isPaperTrade?: boolean;
}
