'use client';

import { OrderWindow } from '@/components/dashboard/OrderWindow';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import {
  TF_LABEL, WHERE_LABEL, selectObRows, zoneTime,
  type ObBoard, type ObChartData, type ObRow, type ObTimeframe, type SideFilter, type TfFilter, type WhereFilter,
} from '@/features/order-blocks/board';
import { marketApi } from '@/lib/api';
import { formatPct, formatPrice, pnlClass } from '@/lib/format';
import { cn } from '@/lib/utils';
import { useQuery } from '@tanstack/react-query';
import { Loader2, Search } from 'lucide-react';
import dynamic from 'next/dynamic';
import { useMemo, useState } from 'react';

const ObChart = dynamic(() => import('@/features/order-blocks/ObChart'), {
  ssr: false,
  loading: () => <div className="h-full grid place-items-center text-xs text-muted-foreground">Loading chart…</div>,
});

const PAGE = 50;

function Segmented<T extends string>({ value, options, onChange, label }: {
  value: T; options: { id: T; label: string }[]; onChange: (v: T) => void; label: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-md border border-border bg-card p-0.5 shrink-0">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          role="radio"
          aria-checked={value === o.id}
          onClick={() => onChange(o.id)}
          className={cn(
            'px-2.5 py-1 text-xs rounded-sm transition-colors whitespace-nowrap',
            value === o.id ? 'bg-primary text-primary-foreground font-semibold' : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function SideBadge({ row }: { row: Pick<ObRow, 'side' | 'state' | 'touches'> }) {
  const bull = row.side === 'BULL';
  return (
    <Badge variant={bull ? 'success' : 'destructive'} className="whitespace-nowrap">
      {bull ? 'Bullish' : 'Bearish'} · {row.state === 'FRESH' ? 'fresh' : `tested ${row.touches}x`}
    </Badge>
  );
}

const hhmm = (iso: string) => (iso ? new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' }) : '');

export default function OrderBlocksPage() {
  const [side, setSide] = useState<SideFilter>('ALL');
  const [tf, setTf] = useState<TfFilter>('ALL');
  const [where, setWhere] = useState<WhereFilter>('ALL');
  const [freshOnly, setFreshOnly] = useState(false);
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const [selected, setSelected] = useState<{ symbol: string; tf: ObTimeframe; key: string } | null>(null);
  const [trade, setTrade] = useState<{ symbol: string; ltp: number; side: 'BUY' | 'SELL' } | null>(null);

  const { data, isLoading, isError } = useQuery({
    queryKey: ['order-blocks'],
    queryFn: async () => (await marketApi.getOrderBlocks()).data?.data as ObBoard,
    refetchInterval: 30_000,
  });

  const rows = useMemo(() => data?.rows ?? [], [data]);
  const shown = useMemo(() => selectObRows(rows, { side, tf, where, freshOnly, query }), [rows, side, tf, where, freshOnly, query]);
  const active = selected ?? (shown[0] ? { symbol: shown[0].symbol, tf: shown[0].tf, key: '' } : null);

  const chart = useQuery({
    queryKey: ['order-blocks', 'chart', active?.symbol, active?.tf],
    queryFn: async () => (await marketApi.getOrderBlockChart(active!.symbol, active!.tf)).data?.data as ObChartData,
    enabled: !!active,
    staleTime: 30_000,
    refetchInterval: 60_000,
  });

  const rowKey = (r: ObRow) => `${r.symbol}|${r.tf}|${r.side}`;
  const pick = (r: ObRow) => setSelected({ symbol: r.symbol, tf: r.tf, key: rowKey(r) });
  const activeRow = rows.find((r) => rowKey(r) === selected?.key) ?? (selected ? rows.find((r) => r.symbol === selected.symbol) : shown[0]);
  const lastPrice = chart.data?.c[chart.data.c.length - 1] ?? activeRow?.ltp ?? 0;

  const tile = (label: string, n: number, tone: 'profit' | 'loss', onClick: () => void, pressed: boolean) => (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={cn('rounded-md border px-3 py-2 text-left bg-card transition-colors', pressed ? 'border-primary ring-1 ring-primary/40' : 'border-border hover:border-primary/40')}
    >
      <div className={cn('text-xs font-medium', tone === 'profit' ? 'text-profit' : 'text-loss')}>{label}</div>
      <div className="text-lg font-semibold tabular-nums text-foreground">{n}</div>
    </button>
  );

  return (
    <div className="space-y-4 pb-12">
      <OrderWindow
        isOpen={trade !== null}
        onClose={() => setTrade(null)}
        symbol={trade?.symbol ?? ''}
        exchange="NSE"
        type={trade?.side ?? 'BUY'}
        ltp={trade?.ltp ?? 0}
        onTypeChange={(s) => setTrade((t) => (t ? { ...t, side: s } : t))}
      />

      <div className="space-y-1">
        <div className="flex items-center gap-2.5 flex-wrap">
          <h1 className="text-lg sm:text-xl font-semibold tracking-tight text-foreground">Order Blocks</h1>
          <Badge variant={data?.status === 'live' ? 'running' : 'secondary'} dot={data?.status === 'live'} className="text-[11px]">
            {data?.status ?? (isLoading ? 'loading' : 'unavailable')}
          </Badge>
          {data?.scannedAt && (
            <span className="text-xs text-muted-foreground tabular-nums">
              candles {hhmm(data.scannedAt)} · prices {hhmm(data.priceAt)} IST
            </span>
          )}
        </div>
        <p className="text-xs text-muted-foreground max-w-3xl">
          F&amp;O stocks within {data?.nearPct ?? 0.6}% of an unbroken order block on the 5-min, 15-min or daily chart. A bullish block is
          the last red candle before a move of 1.5+ ATR that closed above a swing high (bearish is the mirror); it is fresh until
          price returns, and gone once a candle closes through it. Candles rescan every 15 min, prices every minute. Buy / Sell
          trades the stock in NSE cash; the stop reference is the zone&apos;s far side.
        </p>
        <p className="text-xs text-muted-foreground max-w-3xl">
          Our 2-year test of these exact rules (418k first retests, 214 F&amp;O stocks) found no edge: buying or selling every retest
          lost about 0.06R per trade before costs. Use the zones as chart context for your own decisions, not as signals.
        </p>
      </div>

      {data?.stale && (
        <div className="rounded-md border border-border bg-card px-3 py-2 text-xs text-muted-foreground">
          Showing the last session ({data.day}). The first scan runs at 08:55 on trading days after the Zerodha login.
        </div>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
        {tile('Bullish, in zone', data?.counts.bullInZone ?? 0, 'profit', () => { setSide(side === 'BULL' && where === 'IN_ZONE' ? 'ALL' : 'BULL'); setWhere(side === 'BULL' && where === 'IN_ZONE' ? 'ALL' : 'IN_ZONE'); }, side === 'BULL' && where === 'IN_ZONE')}
        {tile('Bearish, in zone', data?.counts.bearInZone ?? 0, 'loss', () => { setSide(side === 'BEAR' && where === 'IN_ZONE' ? 'ALL' : 'BEAR'); setWhere(side === 'BEAR' && where === 'IN_ZONE' ? 'ALL' : 'IN_ZONE'); }, side === 'BEAR' && where === 'IN_ZONE')}
        {tile('Bullish, near', data?.counts.bullNear ?? 0, 'profit', () => { setSide(side === 'BULL' && where === 'NEAR' ? 'ALL' : 'BULL'); setWhere(side === 'BULL' && where === 'NEAR' ? 'ALL' : 'NEAR'); }, side === 'BULL' && where === 'NEAR')}
        {tile('Bearish, near', data?.counts.bearNear ?? 0, 'loss', () => { setSide(side === 'BEAR' && where === 'NEAR' ? 'ALL' : 'BEAR'); setWhere(side === 'BEAR' && where === 'NEAR' ? 'ALL' : 'NEAR'); }, side === 'BEAR' && where === 'NEAR')}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Segmented label="Side" value={side} onChange={setSide} options={[{ id: 'ALL', label: 'Both' }, { id: 'BULL', label: 'Bullish' }, { id: 'BEAR', label: 'Bearish' }]} />
        <Segmented label="Timeframe" value={tf} onChange={setTf} options={[{ id: 'ALL', label: 'All' }, { id: '5m', label: '5m' }, { id: '15m', label: '15m' }, { id: 'day', label: 'Daily' }]} />
        <Segmented label="Distance" value={where} onChange={setWhere} options={[{ id: 'ALL', label: 'All' }, { id: 'IN_ZONE', label: 'In zone' }, { id: 'NEAR', label: 'Near' }]} />
        <Button variant={freshOnly ? 'default' : 'outline'} size="sm" className="h-8" aria-pressed={freshOnly} onClick={() => setFreshOnly((f) => !f)}>
          Fresh only
        </Button>
        <div className="relative w-full sm:w-52">
          <Search className="h-4 w-4 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <Input value={query} onChange={(e) => { setQuery(e.target.value); setLimit(PAGE); }} placeholder="Search symbol" className="pl-8 h-8" aria-label="Search symbol" />
        </div>
      </div>

      <div className="grid lg:grid-cols-12 gap-4 items-start">
        {/* Chart (first on phones) */}
        <Card className="lg:col-span-7 lg:order-2 lg:sticky lg:top-4">
          <CardContent className="p-3 space-y-2">
            {active ? (
              <>
                <div className="flex flex-wrap items-center gap-2 justify-between">
                  <div className="min-w-0">
                    <div className="font-semibold text-foreground">{active.symbol}</div>
                    {activeRow && activeRow.symbol === active.symbol && (
                      <div className="text-xs text-muted-foreground tabular-nums">
                        {formatPrice(activeRow.ltp)} <span className={pnlClass(activeRow.changePct)}>{formatPct(activeRow.changePct)}</span>
                        {' · '}zone {formatPrice(activeRow.bottom)}–{formatPrice(activeRow.top)} · stop ref {formatPrice(activeRow.stopRef)} ({activeRow.riskPct.toFixed(2)}%)
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <Segmented
                      label="Chart timeframe"
                      value={active.tf}
                      onChange={(v) => setSelected({ symbol: active.symbol, tf: v, key: selected?.key ?? '' })}
                      options={[{ id: '5m', label: '5m' }, { id: '15m', label: '15m' }, { id: 'day', label: 'Daily' }]}
                    />
                    <Button size="sm" className="h-7 px-2.5 bg-profit text-on-profit hover:bg-profit/90" onClick={() => setTrade({ symbol: active.symbol, ltp: lastPrice, side: 'BUY' })}>Buy</Button>
                    <Button size="sm" className="h-7 px-2.5 bg-loss text-on-loss hover:bg-loss/90" onClick={() => setTrade({ symbol: active.symbol, ltp: lastPrice, side: 'SELL' })}>Sell</Button>
                  </div>
                </div>
                <div className="h-90 sm:h-115 relative">
                  {chart.data ? <ObChart data={chart.data} /> : (
                    <div className="h-full grid place-items-center text-xs text-muted-foreground">
                      {chart.isError ? 'Could not load candles for this stock.' : <Loader2 className="h-4 w-4 animate-spin" />}
                    </div>
                  )}
                </div>
                {chart.data && (
                  <p className="text-[11px] text-muted-foreground">
                    {chart.data.zones.length} unbroken {TF_LABEL[chart.data.tf].toLowerCase()} order blocks shown; darker = fresh. Times in IST.
                  </p>
                )}
              </>
            ) : (
              <div className="h-50 grid place-items-center text-sm text-muted-foreground">Pick a stock to see its order blocks.</div>
            )}
          </CardContent>
        </Card>

        {/* List */}
        <div className="lg:col-span-5 lg:order-1 space-y-2">
          {isError ? (
            <Card><CardContent className="py-10 text-center text-sm text-muted-foreground">Could not load the board. It retries every 30 s.</CardContent></Card>
          ) : shown.length === 0 ? (
            <Card>
              <CardContent className="py-10 text-center text-sm text-muted-foreground">
                {rows.length === 0 ? 'No zones yet. The first scan runs at 08:55 on trading days once Zerodha is logged in.' : 'No stocks match these filters.'}
              </CardContent>
            </Card>
          ) : (
            <Card>
              <ul className="divide-y divide-border">
                {shown.slice(0, limit).map((r) => {
                  const isActive = activeRow ? rowKey(activeRow) === rowKey(r) : false;
                  return (
                    <li key={rowKey(r)} className={cn('px-3 py-2.5 transition-colors', isActive ? 'bg-muted/60' : 'hover:bg-muted/30')}>
                      <div className="flex items-start gap-2">
                        <button type="button" className="flex-1 min-w-0 text-left" onClick={() => pick(r)} aria-label={`Show ${r.symbol} chart`}>
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-semibold text-foreground">{r.symbol}</span>
                            <SideBadge row={r} />
                            <span className="text-[11px] text-muted-foreground">{TF_LABEL[r.tf]}{r.hasFvg ? ' · FVG' : ''}</span>
                          </div>
                          <div className="mt-1 text-xs text-muted-foreground tabular-nums">
                            {formatPrice(r.ltp)} <span className={pnlClass(r.changePct)}>{formatPct(r.changePct)}</span>
                            {' · '}zone {formatPrice(r.bottom)}–{formatPrice(r.top)}
                            {' · '}<span className={cn(r.where === 'IN_ZONE' && 'text-foreground font-medium')}>{r.where === 'IN_ZONE' ? WHERE_LABEL.IN_ZONE : `${WHERE_LABEL[r.where]} ${Math.abs(r.distancePct).toFixed(2)}%`}</span>
                          </div>
                          <div className="text-[11px] text-muted-foreground tabular-nums">
                            stop ref {formatPrice(r.stopRef)} ({r.riskPct.toFixed(2)}%) · {r.displacementAtr.toFixed(1)} ATR move · formed {zoneTime(r.formedAt, r.tf)}
                          </div>
                        </button>
                        <div className="flex gap-1.5 shrink-0">
                          <Button size="sm" className="h-7 px-2.5 bg-profit text-on-profit hover:bg-profit/90" onClick={() => setTrade({ symbol: r.symbol, ltp: r.ltp, side: 'BUY' })} aria-label={`Buy ${r.symbol}`}>B</Button>
                          <Button size="sm" className="h-7 px-2.5 bg-loss text-on-loss hover:bg-loss/90" onClick={() => setTrade({ symbol: r.symbol, ltp: r.ltp, side: 'SELL' })} aria-label={`Sell ${r.symbol}`}>S</Button>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </Card>
          )}
          {shown.length > limit && (
            <div className="text-center">
              <Button variant="outline" size="sm" onClick={() => setLimit((l) => l + PAGE)}>Show more ({shown.length - limit} left)</Button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
