import type { StrategyFormState } from "./types";
import { getLotSize } from "./types";


/** Turns the wizard's string-typed form into the JSON config object the engines and the API expect. */
export function buildStrategyConfig(form: StrategyFormState): Record<string, any> {
  const lotSize = form.lotSize || getLotSize(form.symbol, form.lotSize);
  const qty = Number(form.lots || 1) * lotSize;

  let config: any;
  if (form.type === "STOCKS_IN_PLAY") {
    const fade = form.sipSetup === "FADE";
    const trend = form.sipSetup === "TREND";
    const oi = form.sipSetup === "OI";
    const oiLive = form.sipSetup === "OI_LIVE";
    // "0" is a real choice (no target / no breakeven); only a blank field takes the backtested default.
    const orZero = (v: string, d: number) => (v === "" || !(Number(v) >= 0) ? d : Number(v));
    config = {
      symbol: "AUTO",
      exchange: "NSE",
      instrumentType: "STOCK",
      product: "MIS",
      setup: fade ? "FADE" : trend ? "TREND" : oi ? "OI" : oiLive ? "OI_LIVE" : "ORB",
      ...(trend && {
        watchCount: Number(form.sipWatchCount || 1),
        withGapOnly: form.sipWithGapOnly !== false,
      }),
      ...(fade && {
        stopPct: Number(form.sipStopPct || 1.2),
        stopAtrMult: orZero(form.sipStopAtrMult, 0),
        stopMinPct: Number(form.sipStopMinPct || 1.0),
        stopMaxPct: Number(form.sipStopMaxPct || 2.5),
        maxGapPct: orZero(form.sipMaxGapPct, 8),
        targetR: orZero(form.sipTargetR, 3.5),
        breakevenAtR: orZero(form.sipBreakevenAtR, 1),
        breakevenLockR: orZero(form.sipBreakevenLockR, 0.2),
        skipNearPdlR: orZero(form.sipSkipNearPdlR, 0),
        fadeReentries: orZero(form.sipFadeReentries, 0),
        wickStopMaxPct: orZero(form.sipWickStopMaxPct, 0),
        minAtrPct: orZero(form.sipMinAtrPct, 1.8),
        profitLock: form.sipProfitLock !== false,
        fadeLongs: form.sipFadeLongs === true,
        runShort: form.sipRunShort === true,
        orbFallback: form.sipRangeFallback !== true,
        rangeFallback: form.sipRangeFallback === true,
      }),
      // OI: 1 trade a day (the top pick), short only, fixed % stop and R target.
      ...(oi && {
        stopPct: Number(form.sipStopPct || 1),
        targetR: orZero(form.sipTargetR, 3),
      }),
      // OI_LIVE: 1 trade a day, both sides unless longs are switched off, % stop (or ATR%), VWAP/pace/ATR confluence gates.
      ...(oiLive && {
        stopPct: Number(form.sipStopPct || 1.8),
        stopAtrMult: orZero(form.sipStopAtrMult, 0),
        stopMinPct: Number(form.sipStopMinPct || 1.0),
        stopMaxPct: Number(form.sipStopMaxPct || 2.5),
        targetR: orZero(form.sipTargetR, 0),
        breakevenAtR: orZero(form.sipBreakevenAtR, 0),
        breakevenLockR: orZero(form.sipBreakevenLockR, 0.2),
        profitLock: form.sipProfitLock === true,
        requireVwap: form.sipRequireVwap !== false,
        minAtrPct: orZero(form.sipMinAtrPct, 2),
      }),
      // ORB: optional Radar Confluence filters (VWAP side, min ATR%, OI priority, ATR% SL, targetR & profit lock).
      ...(!fade && !trend && !oi && !oiLive && {
        requireVwap: form.sipRequireVwap === true,
        minAtrPct: orZero(form.sipMinAtrPct, 0),
        oiBoost: form.sipOiBoost === true,
        stopAtrMult: orZero(form.sipStopAtrMult, 0),
        stopMinPct: Number(form.sipStopMinPct || 1.0),
        stopMaxPct: Number(form.sipStopMaxPct || 2.5),
        targetR: orZero(form.sipTargetR, 0),
        breakevenAtR: orZero(form.sipBreakevenAtR, 0),
        breakevenLockR: orZero(form.sipBreakevenLockR, 0.2),
        profitLock: form.sipProfitLock === true,
      }),
      stopLossRs: Number(form.stopLossRs),
      riskPct: orZero(form.sipRiskPct, 0),
      maxRiskRs: orZero(form.sipMaxRiskRs, 0),
      maxPositions: oi || oiLive ? 1 : Number(form.maxTradesPerDay || (fade || trend ? 1 : 2)),
      maxTradesPerDay: oi || oiLive ? 1 : Number(form.maxTradesPerDay || (fade || trend ? 1 : 2)),
      minRvol: Number(form.sipMinRvol || 10),
      stopAtrFraction: Number(form.sipStopAtr || 0.2),
      minAvgValueCr: Number(form.sipMinAvgValueCr || (fade || trend ? 10 : 25)),
      minPrice: 50,
      allowShorts: true,
      allowLongs: trend || (!fade && !oi && form.sipAllowLongs === true),
      leverage: Number(form.sipLeverage || 4),
      entryCutoffTime: form.sipEntryCutoffTime || "15:00",
      squareOffTime: form.squareOffTime || "15:05",
    };
  } else if (form.type === "BREAKOUT_15MIN") {
    config = {
      symbol: form.symbol.trim(),
      exchange: form.exchange,
      instrumentType: form.instrumentType,
      qty,
      lots: Number(form.lots),
      product: form.product,
      stopLossRs: Number(form.stopLossRs),
      targetRs: Number(form.targetRs),
      exitExactAtTarget: !!form.exitExactAtTarget,
      maxTradesPerDay: Number(form.maxTradesPerDay),
      enableDynamicAtr: form.b15EnableDynamicAtr,
      riskRewardRatio: Number(form.b15RiskRewardRatio),
      enableFakeoutReversal: form.b15EnableFakeoutReversal,
      enableVwapFilter: form.b15EnableVwapFilter,
      enableBreakevenTrail: form.b15EnableBreakevenTrail,
      moneyness: form.b15Moneyness,
      useStructuralCandleSl: form.b15UseStructuralCandleSl,
      maxOpeningRangePts: Number(form.b15MaxOpeningRangePts || 300),
      primeWindowEndTime: form.b15PrimeWindowEndTime || "15:00",
      entryCutoffTime: form.b15PrimeWindowEndTime || "15:00",
      squareOffTime: form.squareOffTime || "15:05",
      enableRsiFilter: form.b15EnableRsiFilter,
      breakevenTriggerR: Number(form.b15BreakevenTriggerR || 1.2),
      enableTrapReversal: form.b15EnableTrapReversal,
      enableRetestConfirmation: form.b15EnableRetestConfirmation,
      enableCprFilter: form.b15EnableCprFilter,
      cprNarrowThresholdPct: Number(form.b15CprNarrowThresholdPct || 0.18),
      trapSlBufferPts: Number(form.b15TrapSlBufferPts || 10),
      entryTimeframe: form.b15EntryTimeframe || "5min",
      enableEmaVwapTrailing: form.b15EnableEmaVwapTrailing,
      trailingEmaPeriod: Number(form.b15TrailingEmaPeriod || 15),
      trailingVwapSource: form.b15TrailingVwapSource || "both",
      maxLossesPerDay: Number(form.b15MaxLossesPerDay || 1),
      enableMiddayChopFilter: form.b15EnableMiddayChopFilter,
      middayDeadZoneStart: form.b15MiddayDeadZoneStart || "12:00",
      middayDeadZoneEnd: form.b15MiddayDeadZoneEnd || "13:00",
      enablePartialBooking: form.b15EnablePartialBooking,
      partialBookingPct: Number(form.b15PartialBookingPct || 50),
      partialBookingR: Number(form.b15PartialBookingR || 1.8),
      enableCprSupportResistance: form.b15EnableCprSupportResistance,
      stagnationMinutes: Number(form.b15StagnationMinutes ?? 45),
      ...((form.instrumentType === 'INDEX' || form.instrumentType === 'OPTION') && {
        minPremium: Number(form.minPremium),
        maxPremium: Number(form.maxPremium),
      }),
    };
  } else if (form.type === "NIFTY_OPTIONS_SCALPER") {
    const isSensex = form.symbol.toUpperCase().includes("SENSEX");
    config = {
      symbol: isSensex ? "SENSEX" : "NIFTY 50",
      exchange: isSensex ? "BSE" : "NSE",
      instrumentType: "INDEX",
      qty,
      lots: Number(form.lots || 1),
      product: form.product,
      stopLossRs: Number(form.stopLossRs || (isSensex ? 1500 : 1200)),
      targetRs: Number(form.targetRs || (isSensex ? 2250 : 1800)),
      maxTradesPerDay: Number(form.maxTradesPerDay || 1),
      maxLossesPerDay: Number(form.b15MaxLossesPerDay || 1),
      moneyness: form.b15Moneyness === "ATM" ? "ATM" : "ITM",
      minPremium: Number(form.minPremium || 80),
      maxPremium: Number(form.maxPremium || (isSensex ? 1200 : 400)),
      allowExpiryDay: form.scalperAllowExpiryDay === true,
      enableTrendPullback: form.scalperEnableTrendPullback !== false,
      enableArmedXover: form.scalperEnableArmedXover === true,
      enableTrapReclaim: form.scalperEnableTrapReclaim === true,
      enableChainFilter: form.scalperEnableChainFilter !== false,
      enableDepthGate: form.scalperEnableDepthGate !== false,
      enableSrTargetGate: form.scalperEnableSrTargetGate !== false,
      exitMode: form.scalperExitMode === "SCALP" ? "SCALP" : "RUNNER",
      enableDynamicSl: form.scalperEnableDynamicSl !== false,
      riskRewardRatio: 1.5,
      maxSpreadPts: Number(form.scalperMaxSpreadPts || (isSensex ? 1.75 : 0.5)),
      adxThreshold: Number(form.scalperAdxThreshold || 22),
      stagnationMinutes: Number(form.scalperStagnationMin ?? 20),
      enableBreakevenTrail: form.b15EnableBreakevenTrail !== false,
      enableMiddayChopFilter: form.scalperEnableMiddayChop === true,
      middayDeadZoneStart: form.b15MiddayDeadZoneStart || "12:15",
      middayDeadZoneEnd: form.b15MiddayDeadZoneEnd || "13:15",
      startTime: form.scalperStartTime || "09:45",
      entryCutoffTime: form.scalperEntryCutoffTime || "13:45",
      squareOffTime: form.squareOffTime || "15:05",
    };
  } else if (form.type === "STOCK_IRON_CONDOR") {
    config = {
      symbol: "AUTO",
      exchange: "NFO",
      instrumentType: "OPTION",
      product: "NRML",
      maxCapital: Number(form.icMaxCapital || 100_000),
      maxPositions: Number(form.icMaxPositions || 2),
      scaleLots: form.icScaleLots === true,
      maxLots: Number(form.icMaxLots || 4),
      bookProfitPerLot: Number(form.icBookProfitPerLot || 3000),
      otmPct: Number(form.icOtmPct || 4),
      wingPct: Number(form.icWingPct || 5),
      minWingRs: Number(form.icMinWingRs || 1.5),
      minCreditRs: Number(form.icMinCreditRs || 1500),
      maxMarginPerTrade: Number(form.icMaxMarginPerTrade || 65_000),
      minAvgValueCr: Number(form.icMinAvgValueCr || 250),
      maxAtrPct: Number(form.icMaxAtrPct || 2.4),
      rsiLo: Number(form.icRsiLo || 40),
      rsiHi: Number(form.icRsiHi || 60),
      maxHv: Number(form.icMaxHv ?? 0.3),
      minDte: Number(form.icMinDte || 8),
      maxDte: Number(form.icMaxDte || 32),
      exitDte: Number(form.icExitDte || 5),
      maxHoldDays: Number(form.icMaxHoldDays || 10),
      cooldownDays: Number(form.icCooldownDays ?? 2),
      preEvBlockDays: Number(form.icPreEvBlockDays ?? 10),
      preEvExitDays: Number(form.icPreEvExitDays ?? 1),
      maxSpreadPct: Number(form.icMaxSpreadPct || 5),
      monthlyLossLimitRs: Number(form.icMonthlyLossLimitRs ?? 5000),
      entryStartTime: form.icEntryStartTime || "09:30",
      entryCutoffTime: form.icEntryCutoffTime || "15:15",
    };
  } else {
    // EMA-VWAP Crossover trades stocks only ; the switch still applies to legacy types.
    const optionMode = form.type !== "EMA_VWAP_CROSSOVER" && form.isOptionBuyingOnly;
    config = {
      symbol: form.symbol.trim(),
      exchange: form.exchange,
      instrumentType: form.instrumentType,
      emaPeriod: Number(form.emaPeriod),
      vwapSource: form.vwapSource || 'close',
      // 1m entries are equity-only; the engine keeps 5m for option mode either way.
      entryTimeframe: !optionMode && form.entryTimeframe === "1min" ? "1min" : "5min",
      ...(form.type === "EMA_VWAP_CROSSOVER" && {
        scanDepth: Number(form.scanDepth || 20),
        maxArmedSetups: Number(form.maxArmedSetups || 1),
        stagnationMinutes: Number(form.stagnationMinutes || 0),
        maxStopPct: Number(form.maxStopPct || 1.2),
        minDayMovePct: Number(form.minDayMovePct ?? 1.5),
        entryCutoffTime: form.entryCutoffTime || "09:45",
        minAvgValueCr: Number(form.minAvgValueCr ?? 10),
        minStockPrice: Number(form.minStockPrice ?? 50),
        profitLock: form.profitLock !== false,
        slowTrail: form.slowTrail !== false,
      }),
      isOptionBuyingOnly: optionMode,
      qty,
      lots: Number(form.lots),
      product: form.product,
      stopLossRs: Number(form.stopLossRs),
      targetRs: Number(form.targetRs),
      exitExactAtTarget: !!form.exitExactAtTarget,
      maxTradesPerDay: Number(form.maxTradesPerDay),
      enableProfitFloor: form.enableProfitFloor,
      // Only the stock picker lets the user pick; the legacy types sharing its engine always ran FULL.
      targetMode: form.type === "EMA_VWAP_CROSSOVER" ? form.targetMode || "EMA" : "FULL",
      // Volume confirmation (dynamic, per stock). Strictness maps to the z-score tested in the 2-year backtest.
      enableRvolVolumeFilter: form.volumeFilter !== false,
      enableDynamicVolume: true,
      minVolumeZ: form.volumeStrictness === "STRICT" ? 2 : form.volumeStrictness === "RELAXED" ? 1 : 1.5,
      minRvolFloor: 1.5,
      profitFloorBufferRs: Number(form.profitFloorBufferRs || 100),
      squareOffTime: form.squareOffTime || "15:05",
      ...(optionMode && {
        minPremium: Number(form.minPremium),
        maxPremium: Number(form.maxPremium),
      }),
    };
  }

  return config;
}
