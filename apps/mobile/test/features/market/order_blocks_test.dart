import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:tradeio_mobile/core/theme/app_theme.dart';
import 'package:tradeio_mobile/features/market/order_blocks.dart';
import 'package:tradeio_mobile/features/market/scanner_models.dart';
import 'package:tradeio_mobile/features/market/scanner_providers.dart';
import 'package:tradeio_mobile/features/market/screens/order_blocks_screen.dart';
import 'package:tradeio_mobile/shared/widgets/ui.dart';

void main() {
  const rows = [
    ObRow(symbol: 'SBIN', side: 'BULL', tf: '15m', where: 'IN_ZONE', state: 'FRESH'),
    ObRow(symbol: 'TCS', side: 'BEAR', tf: '5m', where: 'NEAR', distancePct: 0.42, state: 'TESTED', touches: 2),
    ObRow(symbol: 'INFY', side: 'BULL', tf: 'day', where: 'PIERCED', distancePct: -0.1, state: 'TESTED', touches: 1),
  ];

  test('labels', () {
    expect(obStateLabel(rows[0]), 'Bullish · fresh');
    expect(obStateLabel(rows[1]), 'Bearish · tested 2x');
    expect(obWhereLabel(rows[0]), 'In zone');
    expect(obWhereLabel(rows[1]), 'Near 0.42%');
    expect(obWhereLabel(rows[2]), 'Through 0.10%');
    expect(obSideTone('BEAR'), Tone.loss);
  });

  test('filters like the web', () {
    List<String> pick({
      String side = 'ALL',
      String tf = 'ALL',
      String where = 'ALL',
      bool fresh = false,
      String q = '',
    }) =>
        selectObRows(rows, side: side, tf: tf, where: where, freshOnly: fresh, query: q).map((r) => r.symbol).toList();
    expect(pick(), ['SBIN', 'TCS', 'INFY']);
    expect(pick(side: 'BULL'), ['SBIN', 'INFY']);
    expect(pick(tf: '5m'), ['TCS']);
    expect(pick(where: 'IN_ZONE'), ['SBIN', 'INFY']); // through counts with in-zone
    expect(pick(where: 'NEAR'), ['TCS']);
    expect(pick(fresh: true), ['SBIN']);
    expect(pick(q: 'tc'), ['TCS']);
  });

  test('ticket note', () {
    expect(
      obTicketNote(
        const ObRow(symbol: 'SBIN', side: 'BULL', tf: '15m', bottom: 99, top: 99.8, stopRef: 99, riskPct: 0.5),
      ),
      'Bullish · fresh 15 min order block 99.00–99.80. Stop ref 99.00 (0.50%).',
    );
  });

  test('chart window keeps the last bars and nearby zones', () {
    final t = List.generate(100, (i) => 1000 + i * 300);
    final d = ObChartData(
      symbol: 'X',
      t: t,
      o: List.filled(100, 100),
      h: List.filled(100, 101),
      l: List.filled(100, 99),
      c: List.filled(100, 100.5),
      zones: [
        ObZone(side: 'BULL', formedAt: t[90], top: 98.5, bottom: 98), // inside the window
        ObZone(side: 'BULL', formedAt: t[5], top: 97, bottom: 96.5), // formed before the window: starts at 0
        ObZone(side: 'BEAR', formedAt: t[95], top: 200, bottom: 190), // far away: dropped
      ],
    );
    final w = obChartWindow(d);
    expect(w.from, 20);
    expect(w.count, 80);
    expect(w.zones.map((z) => z.startIndex), [70, 0]);
    expect(w.lo, lessThan(96.5));
    expect(w.hi, greaterThan(101));
    expect(w.hi, lessThan(190));
    expect(obChartWindow(const ObChartData(symbol: 'E')).count, 0);
  });

  testWidgets('tapping a stock opens its chart with the zones painted (dark, narrow phone)', (tester) async {
    tester.view.physicalSize = const Size(360, 800);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final t = List.generate(120, (i) => 1763610300 + i * 900);
    final chart = ObChartData(
      symbol: 'SBIN',
      tf: '15m',
      t: t,
      o: [for (var i = 0; i < 120; i++) 100 + (i % 7) * 0.3],
      h: [for (var i = 0; i < 120; i++) 101 + (i % 7) * 0.3],
      l: [for (var i = 0; i < 120; i++) 99 + (i % 7) * 0.3],
      c: [for (var i = 0; i < 120; i++) 100.5 + (i % 5) * 0.2],
      zones: [ObZone(side: 'BULL', formedAt: t[100], top: 99.8, bottom: 99.1)],
    );
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          orderBlocksProvider.overrideWith(
            (ref) async => const ObBoard(status: 'live', rows: [ObRow(symbol: 'SBIN', ltp: 99.5)]),
          ),
          orderBlockChartProvider.overrideWith((ref, q) async => chart),
        ],
        child: MaterialApp(
          theme: lightTheme(),
          darkTheme: darkTheme(),
          themeMode: ThemeMode.dark,
          home: const OrderBlocksScreen(),
        ),
      ),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.text('SBIN').first);
    await tester.pumpAndSettle();
    expect(find.byTooltip('Close chart'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
