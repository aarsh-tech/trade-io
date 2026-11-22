import 'package:freezed_annotation/freezed_annotation.dart';
part 'scanner_models.freezed.dart';
part 'scanner_models.g.dart';

@freezed
abstract class ScreenerData with _$ScreenerData {
  const factory ScreenerData({@Default([]) List<ScreenerStock> stocks, String? timestamp}) = _ScreenerData;
  factory ScreenerData.fromJson(Map<String, dynamic> json) => _$ScreenerDataFromJson(json);
}

@freezed
abstract class ScreenerStock with _$ScreenerStock {
  const factory ScreenerStock({
    required String symbol,
    @Default('NSE') String exchange,
    @Default(0) double ltp,
    @Default(0) double changePct,
    @Default(0) double open,
    @Default(0) double close,
    @Default(0) double volume,
    @Default('NEUTRAL') String signal,
    @Default('WATCH') String suggestedAction,
    @Default(0) double suggestedSL,
    @JsonKey(name: 'suggestedTarget1') @Default(0) double suggestedTarget,
    @Default(0) double suggestedTarget2,
    @Default(1) int lotSize,
  }) = _ScreenerStock;
  factory ScreenerStock.fromJson(Map<String, dynamic> json) => _$ScreenerStockFromJson(json);
}

@freezed
abstract class MoveAlertsData with _$MoveAlertsData {
  const factory MoveAlertsData({String? day, String? status, String? updatedAt, @Default([]) List<MoveAlert> alerts}) =
      _MoveAlertsData;
  factory MoveAlertsData.fromJson(Map<String, dynamic> json) => _$MoveAlertsDataFromJson(json);
}

@freezed
abstract class MoveAlert with _$MoveAlert {
  const factory MoveAlert({
    required String id,
    required String symbol,
    required String type,
    @Default('') String hhmm,
    @Default('') String text,
    @Default(0) double level,
    @Default(0) double ltp,
    @Default(0) double changePct,
    @Default(0) double volPace,
    @Default(0) double stopRef,
  }) = _MoveAlert;
  factory MoveAlert.fromJson(Map<String, dynamic> json) => _$MoveAlertFromJson(json);
}

@freezed
abstract class SwingScan with _$SwingScan {
  const factory SwingScan({
    String? id,
    String? scannedAt,
    @Default(false) bool isScanning,
    @Default(0) int totalScanned,
    @Default(0) int totalResults,
    @Default(1) int page,
    @Default(1) int totalPages,
    @Default([]) List<SwingResult> results,
  }) = _SwingScan;
  factory SwingScan.fromJson(Map<String, dynamic> json) => _$SwingScanFromJson(json);
}

@freezed
abstract class SwingResult with _$SwingResult {
  const factory SwingResult({
    required String symbol,
    @Default('NSE') String exchange,
    required String pattern,
    @Default(0) double score,
    @Default('') String confidence,
    @Default(0) double currentPrice,
    @Default(0) double entryPrice,
    @Default(0) double stopLoss,
    @Default(0) double target1,
    @Default(0) double target2,
    @Default(0) double riskReward,
    @Default(0) double riskPct,
    String? direction,
    @Default([]) List<String> notes,
  }) = _SwingResult;
  factory SwingResult.fromJson(Map<String, dynamic> json) => _$SwingResultFromJson(json);
}

/// GET /swing-scanner/chart/:symbol — daily bars (columns), the setups' base ranges and RS rating.
@freezed
abstract class SwingChart with _$SwingChart {
  const factory SwingChart({
    required String symbol,
    @Default('') String asOf,
    int? rsRating,
    @Default([]) List<SwingChartBase> bases,
    required SwingChartBars bars,
  }) = _SwingChart;
  factory SwingChart.fromJson(Map<String, dynamic> json) => _$SwingChartFromJson(json);
}

/// Columns of equal length; `t` is the IST trading day as UTC-midnight epoch seconds.
@freezed
abstract class SwingChartBars with _$SwingChartBars {
  const factory SwingChartBars({
    @Default([]) List<int> t,
    @Default([]) List<double> o,
    @Default([]) List<double> h,
    @Default([]) List<double> l,
    @Default([]) List<double> c,
    @Default([]) List<double> v,
  }) = _SwingChartBars;
  factory SwingChartBars.fromJson(Map<String, dynamic> json) => _$SwingChartBarsFromJson(json);
}

@freezed
abstract class SwingChartBase with _$SwingChartBase {
  const factory SwingChartBase({
    required String pattern,
    @Default('LONG') String direction,
    required int from,
    required double high,
    required double low,
  }) = _SwingChartBase;
  factory SwingChartBase.fromJson(Map<String, dynamic> json) => _$SwingChartBaseFromJson(json);
}

/// GET /market/oi-buildup (web: features/oi-buildup/board.ts). `buildup` values are the backend's
/// LONG_BUILDUP / SHORT_BUILDUP / SHORT_COVERING / LONG_UNWINDING / NEUTRAL.
@freezed
abstract class OiBoard with _$OiBoard {
  const factory OiBoard({
    @Default('') String day,
    @Default('') String status,
    @Default('') String updatedAt,
    String? base,
    String? prevOiDay,
    @Default(false) bool stale,
    @Default(false) bool expiryDay,
    @Default(0) int minutesRecorded,
    @Default([]) List<OiRow> rows,
  }) = _OiBoard;
  factory OiBoard.fromJson(Map<String, dynamic> json) => _$OiBoardFromJson(json);
}

@freezed
abstract class OiRow with _$OiRow {
  const factory OiRow({
    required String symbol,
    @Default('') String future,
    @Default('') String nearExpiry,
    @Default(1) int lotSize,
    @Default(0) double ltp,
    @Default(0) double prevClose,
    @Default(0) double changePct,
    @Default(0) double futLtp,
    @Default(0) double dayHigh,
    @Default(0) double dayLow,
    @Default(0) double vwap,
    @Default(0) double volume,
    @Default(0) double oi,
    @Default(0) double baseOi,
    @Default(0) double oiChg,
    double? oiChgPct,
    @Default('NEUTRAL') String buildup,
    double? priceChg15mPct,
    double? oiChg15mPct,
    @Default('NEUTRAL') String buildup15m,
    @Default(false) bool expiryToday,
  }) = _OiRow;
  factory OiRow.fromJson(Map<String, dynamic> json) => _$OiRowFromJson(json);
}

/// GET /market/order-blocks (web: features/order-blocks/board.ts). tf = 5m | 15m | day, side = BULL | BEAR,
/// where = IN_ZONE | NEAR | PIERCED.
@freezed
abstract class ObBoard with _$ObBoard {
  const factory ObBoard({
    @Default('') String day,
    @Default('') String status,
    @Default('') String scannedAt,
    @Default('') String priceAt,
    @Default(false) bool stale,
    @Default(0) int universe,
    @Default(0.6) double nearPct,
    @Default([]) List<ObRow> rows,
  }) = _ObBoard;
  factory ObBoard.fromJson(Map<String, dynamic> json) => _$ObBoardFromJson(json);
}

@freezed
abstract class ObRow with _$ObRow {
  const factory ObRow({
    required String symbol,
    @Default(0) double ltp,
    @Default(0) double changePct,
    @Default('15m') String tf,
    @Default('BULL') String side,
    @Default('FRESH') String state,
    @Default(0) double top,
    @Default(0) double bottom,
    @Default(0) double distancePct,
    @Default('NEAR') String where,
    @Default(0) int touches,
    @Default(0) int formedAt,
    @Default(0) int confirmedAt,
    @Default(false) bool hasFvg,
    @Default(0) double displacementAtr,
    @Default(0) double stopRef,
    @Default(0) double riskPct,
  }) = _ObRow;
  factory ObRow.fromJson(Map<String, dynamic> json) => _$ObRowFromJson(json);
}

/// GET /market/order-blocks/chart/:symbol. Column-form bars; t = bar start, epoch seconds.
@freezed
abstract class ObChartData with _$ObChartData {
  const factory ObChartData({
    required String symbol,
    @Default('15m') String tf,
    @Default([]) List<int> t,
    @Default([]) List<double> o,
    @Default([]) List<double> h,
    @Default([]) List<double> l,
    @Default([]) List<double> c,
    @Default([]) List<ObZone> zones,
  }) = _ObChartData;
  factory ObChartData.fromJson(Map<String, dynamic> json) => _$ObChartDataFromJson(json);
}

@freezed
abstract class ObZone with _$ObZone {
  const factory ObZone({
    @Default('BULL') String side,
    @Default('15m') String tf,
    @Default(0) int formedAt,
    @Default(0) double top,
    @Default(0) double bottom,
    @Default('FRESH') String state,
    @Default(0) int touches,
    @Default(false) bool hasFvg,
  }) = _ObZone;
  factory ObZone.fromJson(Map<String, dynamic> json) => _$ObZoneFromJson(json);
}
