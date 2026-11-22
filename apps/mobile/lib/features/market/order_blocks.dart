import 'dart:math' as math;

import '../../shared/widgets/ui.dart';
import 'scanner_models.dart';

/// Pure helpers for the Order Blocks screen (port of the web's features/order-blocks/board.ts).

const obTfLabel = {'5m': '5 min', '15m': '15 min', 'day': 'Daily'};

String obSideLabel(String side) => side == 'BULL' ? 'Bullish' : 'Bearish';
Tone obSideTone(String side) => side == 'BULL' ? Tone.profit : Tone.loss;

/// "Bullish · fresh" / "Bearish · tested 2x".
String obStateLabel(ObRow r) => '${obSideLabel(r.side)} · ${r.state == 'FRESH' ? 'fresh' : 'tested ${r.touches}x'}';

/// "In zone" / "Near 0.42%" / "Through 0.10%".
String obWhereLabel(ObRow r) => switch (r.where) {
  'IN_ZONE' => 'In zone',
  'PIERCED' => 'Through ${r.distancePct.abs().toStringAsFixed(2)}%',
  _ => 'Near ${r.distancePct.abs().toStringAsFixed(2)}%',
};

/// side: ALL | BULL | BEAR; tf: ALL | 5m | 15m | day; where: ALL | IN_ZONE (incl. through) | NEAR.
List<ObRow> selectObRows(
  List<ObRow> rows, {
  String side = 'ALL',
  String tf = 'ALL',
  String where = 'ALL',
  bool freshOnly = false,
  String query = '',
}) {
  final q = query.trim().toUpperCase();
  return rows
      .where(
        (r) =>
            (side == 'ALL' || r.side == side) &&
            (tf == 'ALL' || r.tf == tf) &&
            (where == 'ALL' || (where == 'IN_ZONE' ? r.where != 'NEAR' : r.where == 'NEAR')) &&
            (!freshOnly || r.state == 'FRESH') &&
            (q.isEmpty || r.symbol.contains(q)),
      )
      .toList();
}

/// The note shown on the order ticket when trading from the board.
String obTicketNote(ObRow r) =>
    '${obStateLabel(r)} ${obTfLabel[r.tf] ?? r.tf} order block ${r.bottom.toStringAsFixed(2)}–${r.top.toStringAsFixed(2)}. '
    'Stop ref ${r.stopRef.toStringAsFixed(2)} (${r.riskPct.toStringAsFixed(2)}%).';

/// What the phone chart draws: the last [maxBars] bars, the price range covering them and the zones that overlap it,
/// and each zone's first bar index within the window (0 when it formed earlier).
class ObChartWindow {
  const ObChartWindow({
    required this.from,
    required this.count,
    required this.lo,
    required this.hi,
    required this.zones,
  });
  final int from, count;
  final double lo, hi;
  final List<({ObZone zone, int startIndex})> zones;
}

ObChartWindow obChartWindow(ObChartData d, {int maxBars = 80}) {
  final n = d.t.length;
  final from = math.max(0, n - maxBars);
  var lo = double.infinity, hi = -double.infinity;
  for (var i = from; i < n; i++) {
    lo = math.min(lo, d.l[i]);
    hi = math.max(hi, d.h[i]);
  }
  if (!lo.isFinite || !hi.isFinite) return const ObChartWindow(from: 0, count: 0, lo: 0, hi: 1, zones: []);
  final span = hi - lo;
  final zones = <({ObZone zone, int startIndex})>[];
  for (final z in d.zones) {
    // Zones far outside the visible candles would squash the chart; keep those within one visible range.
    if (z.bottom > hi + span || z.top < lo - span) continue;
    final start = d.t.indexWhere((t) => t >= z.formedAt);
    if (start < 0) continue;
    zones.add((zone: z, startIndex: math.max(0, start - from)));
    lo = math.min(lo, z.bottom);
    hi = math.max(hi, z.top);
  }
  final pad = (hi - lo) * 0.04;
  return ObChartWindow(from: from, count: n - from, lo: lo - pad, hi: hi + pad, zones: zones);
}
