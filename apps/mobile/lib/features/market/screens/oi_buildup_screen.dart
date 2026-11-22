import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/theme/app_theme.dart';
import '../../../core/utils/format.dart';
import '../../../router.dart';
import '../../../shared/widgets/async_view.dart';
import '../../../shared/widgets/ui.dart';
import '../../orders/order_ticket.dart';
import '../oi_buildup.dart';
import '../scanner_models.dart';
import '../scanner_providers.dart';

/// Web /oi-buildup: futures OI build-up of every F&O stock, with Buy / Sell into the order ticket (NSE cash).
class OiBuildupScreen extends ConsumerStatefulWidget {
  const OiBuildupScreen({super.key});
  @override
  ConsumerState<OiBuildupScreen> createState() => _OiBuildupScreenState();
}

class _OiBuildupScreenState extends ConsumerState<OiBuildupScreen> {
  static const _page = 40;
  OiWindow _window = OiWindow.day;
  OiSort _sort = OiSort.oi;
  String _filter = 'ALL', _search = '';
  int _limit = _page;

  @override
  Widget build(BuildContext context) {
    final c = context.colors;
    final value = ref.watch(oiBuildupProvider);
    final rows = value.value?.rows ?? const <OiRow>[];
    final counts = buildupCounts(rows, _window);
    return Scaffold(
      appBar: AppBar(
        title: const Text('OI Build-up'),
        actions: [
          IconButton(
            tooltip: 'Refresh',
            onPressed: () => ref.invalidate(oiBuildupProvider),
            icon: const Icon(Icons.refresh_rounded),
          ),
        ],
      ),
      body: RefreshIndicator(
        onRefresh: () => ref.refresh(oiBuildupProvider.future),
        child: ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: AppSpace.pageInsets,
          children: [
            PageHeader(
              'Futures OI build-up',
              subtitle: [
                if (value.value?.status.isNotEmpty ?? false) value.value!.status,
                if (value.value != null && oiBaseLabel(value.value!).isNotEmpty) oiBaseLabel(value.value!),
              ].join(' · '),
            ),
            const SizedBox(height: AppSpace.gap),
            if (value.value?.stale ?? false) ...[
              Notice(
                'Showing the last session (${value.value!.day}). The board goes live at 09:16 after the Zerodha login.',
              ),
              const SizedBox(height: 8),
            ],
            if ((value.value?.expiryDay ?? false) && !(value.value?.stale ?? false)) ...[
              const Notice(
                'Near-month stock futures expire today: OI falls as positions roll, so unwinding and covering are overstated.',
                tone: Tone.warn,
                icon: Icons.warning_amber_rounded,
              ),
              const SizedBox(height: 8),
            ],
            SegmentTabs<OiWindow>(
              options: const [
                (value: OiWindow.day, label: 'Today vs yesterday', tone: null),
                (value: OiWindow.last15m, label: 'Last 15 min', tone: null),
              ],
              value: _window,
              onChanged:
                  (v) => setState(() {
                    _window = v;
                    _filter = 'ALL';
                  }),
            ),
            const SizedBox(height: 8),
            SingleChildScrollView(
              scrollDirection: Axis.horizontal,
              child: Row(
                children: [
                  for (final b in ['ALL', ...oiBuildupOrder]) ...[
                    ChoiceChip(
                      label: Text(b == 'ALL' ? 'All ${rows.length}' : '${buildupLabel(b)} ${counts[b] ?? 0}'),
                      selected: _filter == b,
                      onSelected:
                          (_) => setState(() {
                            _filter = b;
                            _limit = _page;
                          }),
                    ),
                    const SizedBox(width: 6),
                  ],
                ],
              ),
            ),
            const SizedBox(height: 8),
            SegmentTabs<OiSort>(
              options: const [
                (value: OiSort.oi, label: 'OI %', tone: null),
                (value: OiSort.price, label: 'Price %', tone: null),
                (value: OiSort.oi15, label: 'OI 15m', tone: null),
                (value: OiSort.symbol, label: 'A–Z', tone: null),
              ],
              value: _sort,
              onChanged: (v) => setState(() => _sort = v),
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
              loading: const Loading(label: 'Loading futures OI…'),
              onRetry: () => ref.invalidate(oiBuildupProvider),
              data: (d) {
                final shown = selectOiRows(d.rows, window: _window, filter: _filter, query: _search, sort: _sort);
                if (shown.isEmpty) {
                  return Card(
                    child: EmptyPanel(
                      icon: Icons.bar_chart_rounded,
                      title: d.rows.isEmpty ? 'No readings yet' : 'No matching stocks',
                      message:
                          d.rows.isEmpty
                              ? 'The board fills from 09:16 on trading days once Zerodha is logged in.'
                              : 'Try another build-up or clear the search.',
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
                            _OiRowTile(row: r, window: _window),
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
                      'Buy / Sell trades the stock in NSE cash. Our tests found yesterday’s OI did not predict intraday moves; use this as context.',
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

class _OiRowTile extends StatelessWidget {
  const _OiRowTile({required this.row, required this.window});
  final OiRow row;
  final OiWindow window;

  @override
  Widget build(BuildContext context) {
    final c = context.colors;
    final r = row;
    final b = buildupOf(r, window);
    void trade(String side) => context.push(
      Routes.trade,
      extra: TicketPrefill(symbol: r.symbol, side: side, ltp: r.ltp, product: 'MIS', note: oiTicketNote(r)),
    );
    return Padding(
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
              Pill(buildupLabel(b), tone: buildupTone(b)),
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
                child: Text.rich(
                  TextSpan(
                    style: TextStyle(fontSize: 11, color: c.mutedForeground),
                    children: [
                      const TextSpan(text: 'OI '),
                      TextSpan(text: formatPct(r.oiChgPct), style: TextStyle(color: c.pnl(r.oiChgPct ?? 0))),
                      TextSpan(text: ' (${formatOiLakh(r.oi)}) · 15m '),
                      TextSpan(text: formatPct(r.oiChg15mPct), style: TextStyle(color: c.pnl(r.oiChg15mPct ?? 0))),
                      TextSpan(
                        text: ' · L ${formatPrice(r.dayLow, decimals: 1)} H ${formatPrice(r.dayHigh, decimals: 1)}',
                      ),
                    ],
                  ),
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
    );
  }
}
