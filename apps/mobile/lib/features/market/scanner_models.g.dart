// GENERATED CODE - DO NOT MODIFY BY HAND

part of 'scanner_models.dart';

// **************************************************************************
// JsonSerializableGenerator
// **************************************************************************

_ScreenerData _$ScreenerDataFromJson(Map<String, dynamic> json) =>
    _ScreenerData(
      stocks:
          (json['stocks'] as List<dynamic>?)
              ?.map((e) => ScreenerStock.fromJson(e as Map<String, dynamic>))
              .toList() ??
          const [],
      timestamp: json['timestamp'] as String?,
    );

Map<String, dynamic> _$ScreenerDataToJson(_ScreenerData instance) =>
    <String, dynamic>{
      'stocks': instance.stocks,
      'timestamp': instance.timestamp,
    };

_ScreenerStock _$ScreenerStockFromJson(Map<String, dynamic> json) =>
    _ScreenerStock(
      symbol: json['symbol'] as String,
      exchange: json['exchange'] as String? ?? 'NSE',
      ltp: (json['ltp'] as num?)?.toDouble() ?? 0,
      changePct: (json['changePct'] as num?)?.toDouble() ?? 0,
      open: (json['open'] as num?)?.toDouble() ?? 0,
      close: (json['close'] as num?)?.toDouble() ?? 0,
      volume: (json['volume'] as num?)?.toDouble() ?? 0,
      signal: json['signal'] as String? ?? 'NEUTRAL',
      suggestedAction: json['suggestedAction'] as String? ?? 'WATCH',
      suggestedSL: (json['suggestedSL'] as num?)?.toDouble() ?? 0,
      suggestedTarget: (json['suggestedTarget1'] as num?)?.toDouble() ?? 0,
      suggestedTarget2: (json['suggestedTarget2'] as num?)?.toDouble() ?? 0,
      lotSize: (json['lotSize'] as num?)?.toInt() ?? 1,
    );

Map<String, dynamic> _$ScreenerStockToJson(_ScreenerStock instance) =>
    <String, dynamic>{
      'symbol': instance.symbol,
      'exchange': instance.exchange,
      'ltp': instance.ltp,
      'changePct': instance.changePct,
      'open': instance.open,
      'close': instance.close,
      'volume': instance.volume,
      'signal': instance.signal,
      'suggestedAction': instance.suggestedAction,
      'suggestedSL': instance.suggestedSL,
      'suggestedTarget1': instance.suggestedTarget,
      'suggestedTarget2': instance.suggestedTarget2,
      'lotSize': instance.lotSize,
    };

_MoveAlertsData _$MoveAlertsDataFromJson(Map<String, dynamic> json) =>
    _MoveAlertsData(
      day: json['day'] as String?,
      status: json['status'] as String?,
      updatedAt: json['updatedAt'] as String?,
      alerts:
          (json['alerts'] as List<dynamic>?)
              ?.map((e) => MoveAlert.fromJson(e as Map<String, dynamic>))
              .toList() ??
          const [],
    );

Map<String, dynamic> _$MoveAlertsDataToJson(_MoveAlertsData instance) =>
    <String, dynamic>{
      'day': instance.day,
      'status': instance.status,
      'updatedAt': instance.updatedAt,
      'alerts': instance.alerts,
    };

_MoveAlert _$MoveAlertFromJson(Map<String, dynamic> json) => _MoveAlert(
  id: json['id'] as String,
  symbol: json['symbol'] as String,
  type: json['type'] as String,
  hhmm: json['hhmm'] as String? ?? '',
  text: json['text'] as String? ?? '',
  level: (json['level'] as num?)?.toDouble() ?? 0,
  ltp: (json['ltp'] as num?)?.toDouble() ?? 0,
  changePct: (json['changePct'] as num?)?.toDouble() ?? 0,
  volPace: (json['volPace'] as num?)?.toDouble() ?? 0,
  stopRef: (json['stopRef'] as num?)?.toDouble() ?? 0,
);

Map<String, dynamic> _$MoveAlertToJson(_MoveAlert instance) =>
    <String, dynamic>{
      'id': instance.id,
      'symbol': instance.symbol,
      'type': instance.type,
      'hhmm': instance.hhmm,
      'text': instance.text,
      'level': instance.level,
      'ltp': instance.ltp,
      'changePct': instance.changePct,
      'volPace': instance.volPace,
      'stopRef': instance.stopRef,
    };

_SwingScan _$SwingScanFromJson(Map<String, dynamic> json) => _SwingScan(
  id: json['id'] as String?,
  scannedAt: json['scannedAt'] as String?,
  isScanning: json['isScanning'] as bool? ?? false,
  totalScanned: (json['totalScanned'] as num?)?.toInt() ?? 0,
  totalResults: (json['totalResults'] as num?)?.toInt() ?? 0,
  page: (json['page'] as num?)?.toInt() ?? 1,
  totalPages: (json['totalPages'] as num?)?.toInt() ?? 1,
  results:
      (json['results'] as List<dynamic>?)
          ?.map((e) => SwingResult.fromJson(e as Map<String, dynamic>))
          .toList() ??
      const [],
);

Map<String, dynamic> _$SwingScanToJson(_SwingScan instance) =>
    <String, dynamic>{
      'id': instance.id,
      'scannedAt': instance.scannedAt,
      'isScanning': instance.isScanning,
      'totalScanned': instance.totalScanned,
      'totalResults': instance.totalResults,
      'page': instance.page,
      'totalPages': instance.totalPages,
      'results': instance.results,
    };

_SwingResult _$SwingResultFromJson(Map<String, dynamic> json) => _SwingResult(
  symbol: json['symbol'] as String,
  exchange: json['exchange'] as String? ?? 'NSE',
  pattern: json['pattern'] as String,
  score: (json['score'] as num?)?.toDouble() ?? 0,
  confidence: json['confidence'] as String? ?? '',
  currentPrice: (json['currentPrice'] as num?)?.toDouble() ?? 0,
  entryPrice: (json['entryPrice'] as num?)?.toDouble() ?? 0,
  stopLoss: (json['stopLoss'] as num?)?.toDouble() ?? 0,
  target1: (json['target1'] as num?)?.toDouble() ?? 0,
  target2: (json['target2'] as num?)?.toDouble() ?? 0,
  riskReward: (json['riskReward'] as num?)?.toDouble() ?? 0,
  riskPct: (json['riskPct'] as num?)?.toDouble() ?? 0,
  direction: json['direction'] as String?,
  notes:
      (json['notes'] as List<dynamic>?)?.map((e) => e as String).toList() ??
      const [],
);

Map<String, dynamic> _$SwingResultToJson(_SwingResult instance) =>
    <String, dynamic>{
      'symbol': instance.symbol,
      'exchange': instance.exchange,
      'pattern': instance.pattern,
      'score': instance.score,
      'confidence': instance.confidence,
      'currentPrice': instance.currentPrice,
      'entryPrice': instance.entryPrice,
      'stopLoss': instance.stopLoss,
      'target1': instance.target1,
      'target2': instance.target2,
      'riskReward': instance.riskReward,
      'riskPct': instance.riskPct,
      'direction': instance.direction,
      'notes': instance.notes,
    };

_SwingChart _$SwingChartFromJson(Map<String, dynamic> json) => _SwingChart(
  symbol: json['symbol'] as String,
  asOf: json['asOf'] as String? ?? '',
  rsRating: (json['rsRating'] as num?)?.toInt(),
  bases:
      (json['bases'] as List<dynamic>?)
          ?.map((e) => SwingChartBase.fromJson(e as Map<String, dynamic>))
          .toList() ??
      const [],
  bars: SwingChartBars.fromJson(json['bars'] as Map<String, dynamic>),
);

Map<String, dynamic> _$SwingChartToJson(_SwingChart instance) =>
    <String, dynamic>{
      'symbol': instance.symbol,
      'asOf': instance.asOf,
      'rsRating': instance.rsRating,
      'bases': instance.bases,
      'bars': instance.bars,
    };

_SwingChartBars _$SwingChartBarsFromJson(Map<String, dynamic> json) =>
    _SwingChartBars(
      t:
          (json['t'] as List<dynamic>?)
              ?.map((e) => (e as num).toInt())
              .toList() ??
          const [],
      o:
          (json['o'] as List<dynamic>?)
              ?.map((e) => (e as num).toDouble())
              .toList() ??
          const [],
      h:
          (json['h'] as List<dynamic>?)
              ?.map((e) => (e as num).toDouble())
              .toList() ??
          const [],
      l:
          (json['l'] as List<dynamic>?)
              ?.map((e) => (e as num).toDouble())
              .toList() ??
          const [],
      c:
          (json['c'] as List<dynamic>?)
              ?.map((e) => (e as num).toDouble())
              .toList() ??
          const [],
      v:
          (json['v'] as List<dynamic>?)
              ?.map((e) => (e as num).toDouble())
              .toList() ??
          const [],
    );

Map<String, dynamic> _$SwingChartBarsToJson(_SwingChartBars instance) =>
    <String, dynamic>{
      't': instance.t,
      'o': instance.o,
      'h': instance.h,
      'l': instance.l,
      'c': instance.c,
      'v': instance.v,
    };

_SwingChartBase _$SwingChartBaseFromJson(Map<String, dynamic> json) =>
    _SwingChartBase(
      pattern: json['pattern'] as String,
      direction: json['direction'] as String? ?? 'LONG',
      from: (json['from'] as num).toInt(),
      high: (json['high'] as num).toDouble(),
      low: (json['low'] as num).toDouble(),
    );

Map<String, dynamic> _$SwingChartBaseToJson(_SwingChartBase instance) =>
    <String, dynamic>{
      'pattern': instance.pattern,
      'direction': instance.direction,
      'from': instance.from,
      'high': instance.high,
      'low': instance.low,
    };

_OiBoard _$OiBoardFromJson(Map<String, dynamic> json) => _OiBoard(
  day: json['day'] as String? ?? '',
  status: json['status'] as String? ?? '',
  updatedAt: json['updatedAt'] as String? ?? '',
  base: json['base'] as String?,
  prevOiDay: json['prevOiDay'] as String?,
  stale: json['stale'] as bool? ?? false,
  expiryDay: json['expiryDay'] as bool? ?? false,
  minutesRecorded: (json['minutesRecorded'] as num?)?.toInt() ?? 0,
  rows:
      (json['rows'] as List<dynamic>?)
          ?.map((e) => OiRow.fromJson(e as Map<String, dynamic>))
          .toList() ??
      const [],
);

Map<String, dynamic> _$OiBoardToJson(_OiBoard instance) => <String, dynamic>{
  'day': instance.day,
  'status': instance.status,
  'updatedAt': instance.updatedAt,
  'base': instance.base,
  'prevOiDay': instance.prevOiDay,
  'stale': instance.stale,
  'expiryDay': instance.expiryDay,
  'minutesRecorded': instance.minutesRecorded,
  'rows': instance.rows,
};

_OiRow _$OiRowFromJson(Map<String, dynamic> json) => _OiRow(
  symbol: json['symbol'] as String,
  future: json['future'] as String? ?? '',
  nearExpiry: json['nearExpiry'] as String? ?? '',
  lotSize: (json['lotSize'] as num?)?.toInt() ?? 1,
  ltp: (json['ltp'] as num?)?.toDouble() ?? 0,
  prevClose: (json['prevClose'] as num?)?.toDouble() ?? 0,
  changePct: (json['changePct'] as num?)?.toDouble() ?? 0,
  futLtp: (json['futLtp'] as num?)?.toDouble() ?? 0,
  dayHigh: (json['dayHigh'] as num?)?.toDouble() ?? 0,
  dayLow: (json['dayLow'] as num?)?.toDouble() ?? 0,
  vwap: (json['vwap'] as num?)?.toDouble() ?? 0,
  volume: (json['volume'] as num?)?.toDouble() ?? 0,
  oi: (json['oi'] as num?)?.toDouble() ?? 0,
  baseOi: (json['baseOi'] as num?)?.toDouble() ?? 0,
  oiChg: (json['oiChg'] as num?)?.toDouble() ?? 0,
  oiChgPct: (json['oiChgPct'] as num?)?.toDouble(),
  buildup: json['buildup'] as String? ?? 'NEUTRAL',
  priceChg15mPct: (json['priceChg15mPct'] as num?)?.toDouble(),
  oiChg15mPct: (json['oiChg15mPct'] as num?)?.toDouble(),
  buildup15m: json['buildup15m'] as String? ?? 'NEUTRAL',
  expiryToday: json['expiryToday'] as bool? ?? false,
);

Map<String, dynamic> _$OiRowToJson(_OiRow instance) => <String, dynamic>{
  'symbol': instance.symbol,
  'future': instance.future,
  'nearExpiry': instance.nearExpiry,
  'lotSize': instance.lotSize,
  'ltp': instance.ltp,
  'prevClose': instance.prevClose,
  'changePct': instance.changePct,
  'futLtp': instance.futLtp,
  'dayHigh': instance.dayHigh,
  'dayLow': instance.dayLow,
  'vwap': instance.vwap,
  'volume': instance.volume,
  'oi': instance.oi,
  'baseOi': instance.baseOi,
  'oiChg': instance.oiChg,
  'oiChgPct': instance.oiChgPct,
  'buildup': instance.buildup,
  'priceChg15mPct': instance.priceChg15mPct,
  'oiChg15mPct': instance.oiChg15mPct,
  'buildup15m': instance.buildup15m,
  'expiryToday': instance.expiryToday,
};

_ObBoard _$ObBoardFromJson(Map<String, dynamic> json) => _ObBoard(
  day: json['day'] as String? ?? '',
  status: json['status'] as String? ?? '',
  scannedAt: json['scannedAt'] as String? ?? '',
  priceAt: json['priceAt'] as String? ?? '',
  stale: json['stale'] as bool? ?? false,
  universe: (json['universe'] as num?)?.toInt() ?? 0,
  nearPct: (json['nearPct'] as num?)?.toDouble() ?? 0.6,
  rows:
      (json['rows'] as List<dynamic>?)
          ?.map((e) => ObRow.fromJson(e as Map<String, dynamic>))
          .toList() ??
      const [],
);

Map<String, dynamic> _$ObBoardToJson(_ObBoard instance) => <String, dynamic>{
  'day': instance.day,
  'status': instance.status,
  'scannedAt': instance.scannedAt,
  'priceAt': instance.priceAt,
  'stale': instance.stale,
  'universe': instance.universe,
  'nearPct': instance.nearPct,
  'rows': instance.rows,
};

_ObRow _$ObRowFromJson(Map<String, dynamic> json) => _ObRow(
  symbol: json['symbol'] as String,
  ltp: (json['ltp'] as num?)?.toDouble() ?? 0,
  changePct: (json['changePct'] as num?)?.toDouble() ?? 0,
  tf: json['tf'] as String? ?? '15m',
  side: json['side'] as String? ?? 'BULL',
  state: json['state'] as String? ?? 'FRESH',
  top: (json['top'] as num?)?.toDouble() ?? 0,
  bottom: (json['bottom'] as num?)?.toDouble() ?? 0,
  distancePct: (json['distancePct'] as num?)?.toDouble() ?? 0,
  where: json['where'] as String? ?? 'NEAR',
  touches: (json['touches'] as num?)?.toInt() ?? 0,
  formedAt: (json['formedAt'] as num?)?.toInt() ?? 0,
  confirmedAt: (json['confirmedAt'] as num?)?.toInt() ?? 0,
  hasFvg: json['hasFvg'] as bool? ?? false,
  displacementAtr: (json['displacementAtr'] as num?)?.toDouble() ?? 0,
  stopRef: (json['stopRef'] as num?)?.toDouble() ?? 0,
  riskPct: (json['riskPct'] as num?)?.toDouble() ?? 0,
);

Map<String, dynamic> _$ObRowToJson(_ObRow instance) => <String, dynamic>{
  'symbol': instance.symbol,
  'ltp': instance.ltp,
  'changePct': instance.changePct,
  'tf': instance.tf,
  'side': instance.side,
  'state': instance.state,
  'top': instance.top,
  'bottom': instance.bottom,
  'distancePct': instance.distancePct,
  'where': instance.where,
  'touches': instance.touches,
  'formedAt': instance.formedAt,
  'confirmedAt': instance.confirmedAt,
  'hasFvg': instance.hasFvg,
  'displacementAtr': instance.displacementAtr,
  'stopRef': instance.stopRef,
  'riskPct': instance.riskPct,
};

_ObChartData _$ObChartDataFromJson(Map<String, dynamic> json) => _ObChartData(
  symbol: json['symbol'] as String,
  tf: json['tf'] as String? ?? '15m',
  t:
      (json['t'] as List<dynamic>?)?.map((e) => (e as num).toInt()).toList() ??
      const [],
  o:
      (json['o'] as List<dynamic>?)
          ?.map((e) => (e as num).toDouble())
          .toList() ??
      const [],
  h:
      (json['h'] as List<dynamic>?)
          ?.map((e) => (e as num).toDouble())
          .toList() ??
      const [],
  l:
      (json['l'] as List<dynamic>?)
          ?.map((e) => (e as num).toDouble())
          .toList() ??
      const [],
  c:
      (json['c'] as List<dynamic>?)
          ?.map((e) => (e as num).toDouble())
          .toList() ??
      const [],
  zones:
      (json['zones'] as List<dynamic>?)
          ?.map((e) => ObZone.fromJson(e as Map<String, dynamic>))
          .toList() ??
      const [],
);

Map<String, dynamic> _$ObChartDataToJson(_ObChartData instance) =>
    <String, dynamic>{
      'symbol': instance.symbol,
      'tf': instance.tf,
      't': instance.t,
      'o': instance.o,
      'h': instance.h,
      'l': instance.l,
      'c': instance.c,
      'zones': instance.zones,
    };

_ObZone _$ObZoneFromJson(Map<String, dynamic> json) => _ObZone(
  side: json['side'] as String? ?? 'BULL',
  tf: json['tf'] as String? ?? '15m',
  formedAt: (json['formedAt'] as num?)?.toInt() ?? 0,
  top: (json['top'] as num?)?.toDouble() ?? 0,
  bottom: (json['bottom'] as num?)?.toDouble() ?? 0,
  state: json['state'] as String? ?? 'FRESH',
  touches: (json['touches'] as num?)?.toInt() ?? 0,
  hasFvg: json['hasFvg'] as bool? ?? false,
);

Map<String, dynamic> _$ObZoneToJson(_ObZone instance) => <String, dynamic>{
  'side': instance.side,
  'tf': instance.tf,
  'formedAt': instance.formedAt,
  'top': instance.top,
  'bottom': instance.bottom,
  'state': instance.state,
  'touches': instance.touches,
  'hasFvg': instance.hasFvg,
};
