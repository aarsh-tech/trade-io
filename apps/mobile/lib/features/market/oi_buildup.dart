import '../../shared/widgets/ui.dart';
import 'scanner_models.dart';

/// Pure helpers for the OI build-up screen (port of the web's features/oi-buildup/board.ts).

const oiBuildupOrder = ['LONG_BUILDUP', 'SHORT_BUILDUP', 'SHORT_COVERING', 'LONG_UNWINDING'];

const _labels = {
  'LONG_BUILDUP': 'Long build-up',
  'SHORT_BUILDUP': 'Short build-up',
  'SHORT_COVERING': 'Short covering',
  'LONG_UNWINDING': 'Long unwinding',
  'NEUTRAL': 'Neutral',
};

const _hints = {
  'LONG_BUILDUP': 'Price up, OI up: new longs',
  'SHORT_BUILDUP': 'Price down, OI up: new shorts',
  'SHORT_COVERING': 'Price up, OI down: shorts exiting',
  'LONG_UNWINDING': 'Price down, OI down: longs exiting',
  'NEUTRAL': 'Price or OI barely moved',
};

String buildupLabel(String b) => _labels[b] ?? b.replaceAll('_', ' ');
String buildupHint(String b) => _hints[b] ?? '';

Tone buildupTone(String b) => switch (b) {
  'LONG_BUILDUP' || 'SHORT_COVERING' => Tone.profit,
  'SHORT_BUILDUP' || 'LONG_UNWINDING' => Tone.loss,
  _ => Tone.neutral,
};

enum OiWindow { day, last15m }

enum OiSort { oi, price, oi15, symbol }

String buildupOf(OiRow r, OiWindow w) => w == OiWindow.day ? r.buildup : r.buildup15m;

Map<String, int> buildupCounts(List<OiRow> rows, OiWindow w) {
  final out = {
    for (final b in [...oiBuildupOrder, 'NEUTRAL']) b: 0,
  };
  for (final r in rows) {
    final b = buildupOf(r, w);
    out[b] = (out[b] ?? 0) + 1;
  }
  return out;
}

double _abs(double? v) => v == null ? -1 : v.abs();

/// Filter by build-up ('ALL' for none) and search text, largest absolute move first.
List<OiRow> selectOiRows(
  List<OiRow> rows, {
  required OiWindow window,
  required String filter,
  required String query,
  required OiSort sort,
}) {
  final q = query.trim().toUpperCase();
  final out =
      rows
          .where((r) => (filter == 'ALL' || buildupOf(r, window) == filter) && (q.isEmpty || r.symbol.contains(q)))
          .toList();
  final double Function(OiRow)? key = switch (sort) {
    OiSort.oi => (r) => _abs(r.oiChgPct),
    OiSort.price => (r) => r.changePct.abs(),
    OiSort.oi15 => (r) => _abs(r.oiChg15mPct),
    OiSort.symbol => null,
  };
  if (key == null) {
    out.sort((a, b) => a.symbol.compareTo(b.symbol));
  } else {
    out.sort((a, b) => key(b).compareTo(key(a)));
  }
  return out;
}

const _months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/// "OI change vs 20 Nov close" / the fallback base.
String oiBaseLabel(OiBoard b) {
  final d = b.prevOiDay;
  if (b.base == 'PREV_DAY' && d != null && d.length == 10) {
    final m = int.tryParse(d.substring(5, 7)) ?? 0;
    final day = int.tryParse(d.substring(8, 10)) ?? 0;
    if (m >= 1 && m <= 12) return 'OI change vs $day ${_months[m - 1]} close';
  }
  if (b.base == 'SESSION_START') return "OI change vs today's first reading";
  return '';
}

/// Futures OI in lakh shares: 65.55L, signed +1.20L.
String formatOiLakh(double shares, {bool signed = false}) {
  if (!shares.isFinite) return '—';
  final l = shares / 1e5;
  final body = l.abs() >= 100 ? l.toStringAsFixed(0) : l.toStringAsFixed(2);
  return '${signed && l > 0 ? '+' : ''}${body}L';
}

/// The note shown on the order ticket when trading from the board.
String oiTicketNote(OiRow r) {
  final oi = r.oiChgPct == null ? '' : ', OI ${r.oiChgPct! > 0 ? '+' : ''}${r.oiChgPct!.toStringAsFixed(2)}%';
  return '${buildupLabel(r.buildup)}$oi. Day low ${r.dayLow.toStringAsFixed(2)} / high ${r.dayHigh.toStringAsFixed(2)}.';
}
