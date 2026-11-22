import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/theme/app_theme.dart';
import '../../../core/utils/format.dart';
import '../../../router.dart';
import '../../../shared/widgets/async_view.dart';
import '../../../shared/widgets/ui.dart';
import '../../orders/order_ticket.dart';
import '../order_blocks.dart';
import '../scanner_models.dart';
import '../scanner_providers.dart';

/// Web /order-blocks: F&O stocks at or near an unbroken order block, a chart of the picked stock's zones, and
/// Buy / Sell into the order ticket (NSE cash).
class OrderBlocksScreen extends ConsumerStatefulWidget {
  const OrderBlocksScreen({super.key});
  @override
  ConsumerState<OrderBlocksScreen> createState() => _OrderBlocksScreenState();
}

class _OrderBlocksScreenState extends ConsumerState<OrderBlocksScreen> {
  static const _page = 40;
  String _side = 'ALL', _tf = 'ALL', _where = 'ALL', _search = '';
  bool _freshOnly = false;
  int _limit = _page;
  ({String symbol, String tf})? _chart;

  @override
  Widget build(BuildContext context) {
    final c = context.colors;
    final value = ref.watch(orderBlocksProvider);
    final board = value.value;
    return Scaffold(
      appBar: AppBar(
        title: const Text('Order Blocks'),
        actions: [
          IconButton(
            tooltip: 'Refresh',
            onPressed: () => ref.invalidate(orderBlocksProvider),
            icon: const Icon(Icons.refresh_rounded),
          ),
        ],
      ),
      body: RefreshIndicator(
        onRefresh: () => ref.refresh(orderBlocksProvider.future),
        child: ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: AppSpace.pageInsets,
          children: [
            PageHeader(
              'Order blocks',
              subtitle: [
                if (board?.status.isNotEmpty ?? false) board!.status,
                'within ${board?.nearPct ?? 0.6}% of an unbroken zone',
              ].join(' · '),
            ),
            const SizedBox(height: AppSpace.gap),
            if (board?.stale ?? false) ...[
              Notice('Showing the last session (${board!.day}). The first scan runs at 08:55 after the Zerodha login.'),
              const SizedBox(height: 8),
            ],
            if (_chart != null) ...[
              _ChartPanel(
                query: _chart!,
                onTf: (tf) => setState(() => _chart = (symbol: _chart!.symbol, tf: tf)),
                onClose: () => setState(() => _chart = null),
              ),
              const SizedBox(height: AppSpace.gap),
            ],
            SegmentTabs<String>(
              options: const [
                (value: 'ALL', label: 'Both', tone: null),
                (value: 'BULL', label: 'Bullish', tone: Tone.profit),
                (value: 'BEAR', label: 'Bearish', tone: Tone.loss),
              ],
              value: _side,
              onChanged: (v) => setState(() => _side = v),
            ),
            const SizedBox(height: 8),
            SegmentTabs<String>(
              options: const [
                (value: 'ALL', label: 'All', tone: null),
                (value: '5m', label: '5m', tone: null),
                (value: '15m', label: '15m', tone: null),
                (value: 'day', label: 'Daily', tone: null),
              ],
              value: _tf,
              onChanged: (v) => setState(() => _tf = v),
            ),
            const SizedBox(height: 8),
            SingleChildScrollView(
              scrollDirection: Axis.horizontal,
              child: Row(
                children: [
                  for (final (w, label) in const [
                    ('ALL', 'Any distance'),
                    ('IN_ZONE', 'In zone'),
                    ('NEAR', 'Near'),
                  ]) ...[
                    ChoiceChip(
                      label: Text(label),
                      selected: _where == w,
                      onSelected: (_) => setState(() => _where = w),
                    ),
                    const SizedBox(width: 6),
                  ],
                  FilterChip(
                    label: const Text('Fresh only'),
                    selected: _freshOnly,
                    onSelected: (v) => setState(() => _freshOnly = v),
                  ),
                ],
              ),
            ),
            const SizedBox(height: 8),
            SearchField(
              onChanged:
                  (v) => setState(() {
                    _search = v;
                    _limit = _page;
                  }),
            ),
            const SizedBox(height: AppSpace.gap),
            AsyncView(
              value: value,
              loading: const Loading(label: 'Loading order blocks…'),
              onRetry: () => ref.invalidate(orderBlocksProvider),
              data: (d) {
                final shown = selectObRows(
                  d.rows,
                  side: _side,
                  tf: _tf,
                  where: _where,
                  freshOnly: _freshOnly,
                  query: _search,
                );
                if (shown.isEmpty) {
                  return Card(
                    child: EmptyPanel(
                      icon: Icons.view_in_ar_outlined,
                      title: d.rows.isEmpty ? 'No zones yet' : 'No matching stocks',
                      message:
                          d.rows.isEmpty
                              ? 'The first scan runs at 08:55 on trading days once Zerodha is logged in.'
                              : 'Try another side, timeframe or distance.',
                    ),
                  );
                }
                return Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Card(
                      child: Column(
                        children: [
                          for (final (i, r) in shown.take(_limit).indexed) ...[
                            if (i > 0) Divider(color: c.border),
                            _ObRowTile(row: r, onChart: () => setState(() => _chart = (symbol: r.symbol, tf: r.tf))),
                          ],
                        ],
                      ),
                    ),
                    if (shown.length > _limit)
                      Padding(
                        padding: const EdgeInsets.only(top: 8),
                        child: ToneButton(
                          label: 'Show more (${shown.length - _limit} left)',
                          expand: true,
                          onPressed: () => setState(() => _limit += _page),
                        ),
                      ),
                    const SizedBox(height: 8),
                    Text(
                      'Our 2-year test of these rules (418k retests, 214 F&O stocks) found no edge: trading every retest lost '
                      'about 0.06R before costs. Use the zones as context for your own decisions.',
                      style: TextStyle(fontSize: 11, color: c.mutedForeground),
                    ),
                  ],
                );
              },
            ),
          ],
        ),
      ),
    );
  }
}

class _ObRowTile extends StatelessWidget {
  const _ObRowTile({required this.row, required this.onChart});
  final ObRow row;
  final VoidCallback onChart;

  @override
  Widget build(BuildContext context) {
    final c = context.colors;
    final r = row;
    void trade(String side) => context.push(
      Routes.trade,
      extra: TicketPrefill(symbol: r.symbol, side: side, ltp: r.ltp, product: 'MIS', note: obTicketNote(r)),
    );
    return InkWell(
      onTap: onChart,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(12, 9, 12, 9),
        child: Column(
          children: [
            Row(
              children: [
                Flexible(
                  child: Text(
                    r.symbol,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(fontSize: 13.5, fontWeight: FontWeight.w600),
                  ),
                ),
                const SizedBox(width: 6),
                Pill(obStateLabel(r), tone: obSideTone(r.side)),
                const Spacer(),
                Text(formatPrice(r.ltp), style: const TextStyle(fontSize: 13.5, fontWeight: FontWeight.w600)),
                const SizedBox(width: 8),
                SizedBox(
                  width: 58,
                  child: Text(
                    formatPct(r.changePct),
                    textAlign: TextAlign.end,
                    style: TextStyle(fontSize: 12, fontWeight: FontWeight.w500, color: c.pnl(r.changePct)),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 4),
            Row(
              children: [
                Expanded(
                  child: Text(
                    '${obTfLabel[r.tf] ?? r.tf} · ${formatPrice(r.bottom)}–${formatPrice(r.top)} · ${obWhereLabel(r)}'
                    ' · stop ${formatPrice(r.stopRef)}${r.hasFvg ? ' · FVG' : ''}',
                    style: TextStyle(fontSize: 11, color: c.mutedForeground),
                  ),
                ),
                const SizedBox(width: 6),
                ToneButton(label: 'B', tone: Tone.brand, height: 26, onPressed: () => trade('BUY')),
                const SizedBox(width: 4),
                ToneButton(label: 'S', tone: Tone.loss, height: 26, onPressed: () => trade('SELL')),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

class _ChartPanel extends ConsumerWidget {
  const _ChartPanel({required this.query, required this.onTf, required this.onClose});
  final ({String symbol, String tf}) query;
  final ValueChanged<String> onTf;
  final VoidCallback onClose;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final c = context.colors;
    return Panel(
      title: query.symbol,
      trailing: IconButton(tooltip: 'Close chart', onPressed: onClose, icon: const Icon(Icons.close_rounded, size: 18)),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          SegmentTabs<String>(
            options: const [
              (value: '5m', label: '5m', tone: null),
              (value: '15m', label: '15m', tone: null),
              (value: 'day', label: 'Daily', tone: null),
            ],
            value: query.tf,
            onChanged: onTf,
          ),
          const SizedBox(height: 8),
          SizedBox(
            height: 260,
            child: AsyncView(
              value: ref.watch(orderBlockChartProvider(query)),
              onRetry: () => ref.invalidate(orderBlockChartProvider(query)),
              data: (d) {
                final w = obChartWindow(d);
                return CustomPaint(
                  painter: _ObChartPainter(
                    data: d,
                    window: w,
                    up: c.profit,
                    down: c.loss,
                    grid: c.border,
                    text: c.mutedForeground,
                  ),
                  child: const SizedBox.expand(),
                );
              },
            ),
          ),
          const SizedBox(height: 6),
          Text(
            'Last 80 bars. Green boxes bullish, red bearish; darker = fresh.',
            style: TextStyle(fontSize: 11, color: c.mutedForeground),
          ),
        ],
      ),
    );
  }
}

class _ObChartPainter extends CustomPainter {
  _ObChartPainter({
    required this.data,
    required this.window,
    required this.up,
    required this.down,
    required this.grid,
    required this.text,
  });
  final ObChartData data;
  final ObChartWindow window;
  final Color up, down, grid, text;

  static const _axis = 52.0;

  @override
  void paint(Canvas canvas, Size size) {
    final w = window;
    if (w.count == 0) return;
    final plotW = size.width - _axis;
    final step = plotW / w.count;
    double y(double p) => size.height - (p - w.lo) / (w.hi - w.lo) * size.height;

    final gridPaint =
        Paint()
          ..color = grid.withValues(alpha: 0.6)
          ..strokeWidth = 1;
    for (var k = 0; k <= 4; k++) {
      final p = w.lo + (w.hi - w.lo) * k / 4;
      final yy = y(p);
      canvas.drawLine(Offset(0, yy), Offset(plotW, yy), gridPaint);
      final tp = TextPainter(
        text: TextSpan(text: p.toStringAsFixed(p >= 1000 ? 0 : 1), style: TextStyle(fontSize: 10, color: text)),
        textDirection: TextDirection.ltr,
      )..layout();
      tp.paint(canvas, Offset(plotW + 4, (yy - tp.height / 2).clamp(0, size.height - tp.height)));
    }

    for (final (:zone, :startIndex) in w.zones) {
      final color = zone.side == 'BULL' ? up : down;
      final rect = Rect.fromLTRB(startIndex * step, y(zone.top), plotW, y(zone.bottom));
      canvas.drawRect(rect, Paint()..color = color.withValues(alpha: zone.state == 'FRESH' ? 0.2 : 0.09));
      final edge =
          Paint()
            ..color = color.withValues(alpha: 0.7)
            ..strokeWidth = 1;
      canvas.drawLine(rect.topLeft, rect.topRight, edge);
      canvas.drawLine(rect.bottomLeft, rect.bottomRight, edge);
    }

    for (var i = 0; i < w.count; i++) {
      final k = w.from + i;
      final o = data.o[k], h = data.h[k], l = data.l[k], cl = data.c[k];
      final paint = Paint()..color = cl >= o ? up : down;
      final x = i * step + step / 2;
      canvas.drawLine(Offset(x, y(h)), Offset(x, y(l)), paint..strokeWidth = 1);
      final top = y(o > cl ? o : cl), bottom = y(o > cl ? cl : o);
      canvas.drawRect(Rect.fromLTRB(x - step * 0.35, top, x + step * 0.35, bottom - top < 1 ? top + 1 : bottom), paint);
    }
  }

  @override
  bool shouldRepaint(covariant _ObChartPainter old) =>
      old.data != data || old.up != up || old.down != down || old.grid != grid || old.text != text;
}
