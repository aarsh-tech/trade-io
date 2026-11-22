'use client';

import { OrderWindow } from '@/components/dashboard/OrderWindow';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import {
  BUILDUP_META, BUILDUP_ORDER, baseLabel, buildupOf, countFor, formatOi, selectRows,
  type BoardSort, type BoardWindow, type Buildup, type BuildupFilter, type OiBoard, type OiRow,
} from '@/features/oi-buildup/board';
import { marketApi } from '@/lib/api';
import { formatPct, formatPrice, pnlClass } from '@/lib/format';
import { cn } from '@/lib/utils';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, Search } from 'lucide-react';
import { useMemo, useState } from 'react';

const PAGE = 60;

const SORTS: { id: BoardSort; label: string }[] = [
  { id: 'OI', label: 'OI change' },
  { id: 'PRICE', label: 'Price change' },
  { id: 'OI15', label: 'OI 15 min' },
  { id: 'PRICE15', label: 'Price 15 min' },
  { id: 'SYMBOL', label: 'Symbol' },
];

function BuildupBadge({ b }: { b: Buildup }) {
  const m = BUILDUP_META[b];
  const variant = b === 'LONG_BUILDUP' ? 'success' : b === 'SHORT_BUILDUP' ? 'destructive' : m.bullish === null ? 'secondary' : 'outline';
  return (
    <Badge variant={variant} title={m.hint} className={cn('whitespace-nowrap', b === 'SHORT_COVERING' && 'text-profit', b === 'LONG_UNWINDING' && 'text-loss')}>
      {m.label}
    </Badge>
  );
}

function Segmented<T extends string>({ value, options, onChange, label }: {
  value: T; options: { id: T; label: string }[]; onChange: (v: T) => void; label: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-md border border-border bg-card p-0.5">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          role="radio"
          aria-checked={value === o.id}
          onClick={() => onChange(o.id)}
          className={cn(
            'px-2.5 py-1 text-xs rounded-sm transition-colors',
            value === o.id ? 'bg-primary text-primary-foreground font-semibold' : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export default function OiBuildupPage() {
  const [view, setView] = useState<BoardWindow>('DAY');
  const [filter, setFilter] = useState<BuildupFilter>('ALL');
  const [sort, setSort] = useState<BoardSort>('OI');
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const [trade, setTrade] = useState<{ row: OiRow; side: 'BUY' | 'SELL' } | null>(null);

  const { data, isLoading, isError } = useQuery({
    queryKey: ['oi-buildup'],
    queryFn: async () => (await marketApi.getOiBuildup()).data?.data as OiBoard,
    refetchInterval: 15_000,
  });

  const rows = useMemo(() => data?.rows ?? [], [data]);
  const counts = useMemo(() => countFor(rows, view), [rows, view]);
  const shown = useMemo(() => selectRows(rows, { window: view, filter, query, sort }), [rows, view, filter, query, sort]);
  const updated = data?.updatedAt
    ? new Date(data.updatedAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' })
    : null;

  const open = (row: OiRow, side: 'BUY' | 'SELL') => setTrade({ row, side });

  return (
    <div className="space-y-5 pb-12">
      <OrderWindow
        isOpen={trade !== null}
        onClose={() => setTrade(null)}
        symbol={trade?.row.symbol ?? ''}
        exchange="NSE"
        type={trade?.side ?? 'BUY'}
        ltp={trade?.row.ltp ?? 0}
        onTypeChange={(side) => setTrade((t) => (t ? { ...t, side } : t))}
      />

      <div className="flex flex-col lg:flex-row lg:items-end lg:justify-between gap-3">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="text-lg sm:text-xl font-semibold tracking-tight text-foreground">OI Build-up</h1>
            <Badge variant={data?.status === 'live' ? 'running' : 'secondary'} dot={data?.status === 'live'} className="text-[11px]">
              {data?.status ?? (isLoading ? 'loading' : 'unavailable')}
            </Badge>
            {updated && <span className="text-xs text-muted-foreground tabular-nums">updated {updated} IST</span>}
          </div>
          <p className="text-xs text-muted-foreground max-w-3xl">
            Every F&amp;O stock&apos;s total futures open interest (all live expiries) against its cash price, refreshed each
            minute from 09:16. {data ? baseLabel(data) : ''}. Buy / Sell trades the stock (NSE cash) through the normal
            order ticket. Our tests found yesterday&apos;s OI did not predict intraday moves; treat this as context, not a signal.
          </p>
        </div>
        <Segmented
          label="Build-up window"
          value={view}
          onChange={(v) => { setView(v); setFilter('ALL'); }}
          options={[{ id: 'DAY', label: 'Today vs yesterday' }, { id: '15M', label: 'Last 15 min' }]}
        />
      </div>

      {data?.stale && (
        <div className="flex items-start gap-2 rounded-md border border-border bg-card px-3 py-2 text-xs text-muted-foreground">
          Showing the last session ({data.day}). The board goes live at 09:16 on the next trading day after the Zerodha login.
        </div>
      )}
      {data?.expiryDay && !data.stale && (
        <div className="flex items-start gap-2 rounded-md border border-warn/30 bg-warn-subtle px-3 py-2 text-xs text-warn">
          <AlertTriangle className="h-4 w-4 shrink-0 mt-px" />
          Near-month stock futures expire today. OI falls through the day as positions roll or settle, so &quot;unwinding&quot; and
          &quot;covering&quot; are overstated.
        </div>
      )}

      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2">
        {(['ALL', ...BUILDUP_ORDER] as BuildupFilter[]).map((b) => {
          const active = filter === b;
          const n = b === 'ALL' ? rows.length : counts[b];
          const meta = b === 'ALL' ? null : BUILDUP_META[b];
          if (b === 'NEUTRAL') return null;
          return (
            <button
              key={b}
              type="button"
              aria-pressed={active}
              onClick={() => { setFilter(active ? 'ALL' : b); setLimit(PAGE); }}
              className={cn(
                'rounded-md border px-3 py-2 text-left transition-colors bg-card',
                active ? 'border-primary ring-1 ring-primary/40' : 'border-border hover:border-primary/40',
              )}
            >
              <div className={cn('text-xs font-medium', meta?.bullish === true && 'text-profit', meta?.bullish === false && 'text-loss', !meta && 'text-foreground')}>
                {meta ? meta.label : 'All stocks'}
              </div>
              <div className="text-lg font-semibold tabular-nums text-foreground">{n}</div>
              <div className="text-[11px] text-muted-foreground truncate">{meta ? meta.hint : `${counts.NEUTRAL} neutral`}</div>
            </button>
          );
        })}
      </div>

      <div className="flex flex-col sm:flex-row sm:items-center gap-2">
        <div className="relative sm:w-64">
          <Search className="h-4 w-4 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(e) => { setQuery(e.target.value); setLimit(PAGE); }}
            placeholder="Search symbol"
            className="pl-8 h-9"
            aria-label="Search symbol"
          />
        </div>
        <div className="flex items-center gap-2 overflow-x-auto">
          <span className="text-xs text-muted-foreground shrink-0">Sort</span>
          <Segmented label="Sort by" value={sort} onChange={setSort} options={SORTS} />
        </div>
      </div>

      {isError ? (
        <Card><CardContent className="py-10 text-center text-sm text-muted-foreground">Could not load the board. It retries every 15 s.</CardContent></Card>
      ) : shown.length === 0 ? (
        <Card>
          <CardContent className="py-10 text-center text-sm text-muted-foreground">
            {rows.length === 0 ? 'No readings yet. The board fills from 09:16 on trading days once Zerodha is logged in.' : 'No stocks match.'}
          </CardContent>
        </Card>
      ) : (
        <>
          {/* Desktop table */}
          <Card className="hidden md:block">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Stock</TableHead>
                  <TableHead className="text-right">LTP</TableHead>
                  <TableHead className="text-right">Price %</TableHead>
                  <TableHead className="text-right">OI %</TableHead>
                  <TableHead className="text-right">OI change</TableHead>
                  <TableHead className="text-right">15m price / OI</TableHead>
                  <TableHead>Build-up</TableHead>
                  <TableHead className="text-right">Day low / high</TableHead>
                  <TableHead className="text-right">Trade</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {shown.slice(0, limit).map((r) => (
                  <TableRow key={r.symbol}>
                    <TableCell>
                      <div className="font-semibold text-foreground">{r.symbol}</div>
                      <div className="text-[11px] text-muted-foreground">Fut {formatPrice(r.futLtp)} · lot {r.lotSize}</div>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{formatPrice(r.ltp)}</TableCell>
                    <TableCell className={cn('text-right tabular-nums', pnlClass(r.changePct))}>{formatPct(r.changePct)}</TableCell>
                    <TableCell className={cn('text-right tabular-nums font-medium', pnlClass(r.oiChgPct))}>{formatPct(r.oiChgPct)}</TableCell>
                    <TableCell className="text-right tabular-nums text-muted-foreground">
                      <div className="text-foreground">{formatOi(r.oi)}</div>
                      <div className="text-[11px]">{r.baseOi ? formatOi(r.oiChg, true) : '—'}</div>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      <span className={pnlClass(r.priceChg15mPct)}>{formatPct(r.priceChg15mPct)}</span>
                      <span className="text-muted-foreground"> / </span>
                      <span className={pnlClass(r.oiChg15mPct)}>{formatPct(r.oiChg15mPct)}</span>
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-col items-start gap-1">
                        <BuildupBadge b={buildupOf(r, view)} />
                        <span className="text-[11px] text-muted-foreground">
                          {view === 'DAY' ? '15m' : 'Day'}: {BUILDUP_META[buildupOf(r, view === 'DAY' ? '15M' : 'DAY')].label}
                        </span>
                      </div>
                    </TableCell>
                    <TableCell className="text-right tabular-nums text-muted-foreground">
                      {formatPrice(r.dayLow)} / {formatPrice(r.dayHigh)}
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="inline-flex gap-1.5">
                        <Button size="sm" className="h-7 px-2.5 bg-profit text-on-profit hover:bg-profit/90" onClick={() => open(r, 'BUY')} aria-label={`Buy ${r.symbol}`}>B</Button>
                        <Button size="sm" className="h-7 px-2.5 bg-loss text-on-loss hover:bg-loss/90" onClick={() => open(r, 'SELL')} aria-label={`Sell ${r.symbol}`}>S</Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Card>

          {/* Phone cards */}
          <div className="grid gap-2 md:hidden">
            {shown.slice(0, limit).map((r) => (
              <Card key={r.symbol}>
                <CardContent className="p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-semibold text-foreground">{r.symbol}</div>
                      <div className="text-xs tabular-nums text-muted-foreground">
                        {formatPrice(r.ltp)} <span className={pnlClass(r.changePct)}>{formatPct(r.changePct)}</span>
                      </div>
                    </div>
                    <BuildupBadge b={buildupOf(r, view)} />
                  </div>
                  <dl className="grid grid-cols-3 gap-2 text-xs">
                    <div><dt className="text-muted-foreground">OI %</dt><dd className={cn('tabular-nums font-medium', pnlClass(r.oiChgPct))}>{formatPct(r.oiChgPct)}</dd></div>
                    <div><dt className="text-muted-foreground">15m OI</dt><dd className={cn('tabular-nums', pnlClass(r.oiChg15mPct))}>{formatPct(r.oiChg15mPct)}</dd></div>
                    <div><dt className="text-muted-foreground">Low / High</dt><dd className="tabular-nums text-foreground">{formatPrice(r.dayLow, { decimals: 1 })} / {formatPrice(r.dayHigh, { decimals: 1 })}</dd></div>
                  </dl>
                  <div className="grid grid-cols-2 gap-2">
                    <Button size="sm" className="bg-profit text-on-profit hover:bg-profit/90" onClick={() => open(r, 'BUY')}>Buy</Button>
                    <Button size="sm" className="bg-loss text-on-loss hover:bg-loss/90" onClick={() => open(r, 'SELL')}>Sell</Button>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>

          {shown.length > limit && (
            <div className="text-center">
              <Button variant="outline" size="sm" onClick={() => setLimit((l) => l + PAGE)}>
                Show more ({shown.length - limit} left)
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
