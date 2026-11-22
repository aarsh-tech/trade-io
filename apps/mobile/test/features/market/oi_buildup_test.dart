import 'package:flutter_test/flutter_test.dart';
import 'package:tradeio_mobile/features/market/oi_buildup.dart';
import 'package:tradeio_mobile/features/market/scanner_models.dart';
import 'package:tradeio_mobile/shared/widgets/ui.dart';

void main() {
  const rows = [
    OiRow(
      symbol: 'SBIN',
      changePct: -2,
      oiChgPct: 10,
      oiChg15mPct: 0.1,
      buildup: 'SHORT_BUILDUP',
      buildup15m: 'NEUTRAL',
    ),
    OiRow(
      symbol: 'TCS',
      changePct: 3,
      oiChgPct: -1,
      oiChg15mPct: -2,
      buildup: 'SHORT_COVERING',
      buildup15m: 'SHORT_COVERING',
    ),
    OiRow(symbol: 'INFY', changePct: 0.5, buildup: 'NEUTRAL'),
  ];

  test('labels and tones match the web', () {
    expect(buildupLabel('LONG_BUILDUP'), 'Long build-up');
    expect(buildupTone('SHORT_COVERING'), Tone.profit);
    expect(buildupTone('LONG_UNWINDING'), Tone.loss);
    expect(buildupTone('NEUTRAL'), Tone.neutral);
  });

  test('counts per window', () {
    expect(buildupCounts(rows, OiWindow.day)['SHORT_BUILDUP'], 1);
    expect(buildupCounts(rows, OiWindow.last15m)['NEUTRAL'], 2);
  });

  test('filters, searches and sorts by the largest move', () {
    List<String> pick({String filter = 'ALL', String query = '', OiSort sort = OiSort.oi, OiWindow w = OiWindow.day}) =>
        selectOiRows(rows, window: w, filter: filter, query: query, sort: sort).map((r) => r.symbol).toList();
    expect(pick(), ['SBIN', 'TCS', 'INFY']); // missing OI change sorts last
    expect(pick(sort: OiSort.price), ['TCS', 'SBIN', 'INFY']);
    expect(pick(sort: OiSort.oi15), ['TCS', 'SBIN', 'INFY']);
    expect(pick(sort: OiSort.symbol), ['INFY', 'SBIN', 'TCS']);
    expect(pick(filter: 'SHORT_COVERING', w: OiWindow.last15m), ['TCS']);
    expect(pick(query: 'sb'), ['SBIN']);
  });

  test('base label and OI format', () {
    expect(oiBaseLabel(const OiBoard(base: 'PREV_DAY', prevOiDay: '2026-11-20')), 'OI change vs 20 Nov close');
    expect(oiBaseLabel(const OiBoard(base: 'SESSION_START')), "OI change vs today's first reading");
    expect(oiBaseLabel(const OiBoard()), '');
    expect(formatOiLakh(6555075), '65.55L');
    expect(formatOiLakh(120000, signed: true), '+1.20L');
    expect(formatOiLakh(-85000, signed: true), '-0.85L');
    expect(formatOiLakh(18291000), '183L');
  });

  test('ticket note', () {
    expect(
      oiTicketNote(const OiRow(symbol: 'SBIN', oiChgPct: 10, buildup: 'SHORT_BUILDUP', dayLow: 97.5, dayHigh: 101)),
      'Short build-up, OI +10.00%. Day low 97.50 / high 101.00.',
    );
  });
}
