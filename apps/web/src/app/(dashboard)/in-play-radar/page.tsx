'use client';

import { OrderWindow } from '@/components/dashboard/OrderWindow';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import type { ExecuteRadarResult, RadarBoard, RadarRow, RadarSetupKind } from '@/features/in-play-radar/types';
import { BUILDUP_META } from '@/features/oi-buildup/board';
import { marketApi } from '@/lib/api';
import { formatPct, formatPrice, pnlClass } from '@/lib/format';
import { cn } from '@/lib/utils';
import { useQuery } from '@tanstack/react-query';
import {
  AlertTriangle, CheckCircle2, Crosshair, Loader2, Search, ShieldAlert, Target, Volume2, VolumeX, X, Zap,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';

type MainTab = 'CONFLUENCE' | 'MISSED';
type ConfluenceFilter = 'ACTIONABLE' | 'ALL' | 'ORB_SHORT' | 'OI_SHORT' | 'OI_LONG' | 'WATCH';
type MissedFilter = 'ALL' | 'FADE_NEAR_MISS' | 'FADE_LONG' | 'FADE_REENTRY';

const SETUP_META: Record<RadarSetupKind, { label: string; variant: 'destructive' | 'success' | 'secondary' | 'outline' }> = {
  ORB_SHORT: { label: 'ORB Short', variant: 'destructive' },
  OI_CONFLUENCE_SHORT: { label: 'OI Short', variant: 'destructive' },
  OI_CONFLUENCE_LONG: { label: 'OI Long', variant: 'success' },
  FADE_NEAR_MISS: { label: '8–13x Fade', variant: 'destructive' },
  FADE_LONG: { label: 'Fade Long', variant: 'success' },
  FADE_REENTRY: { label: 'Re-Entry', variant: 'destructive' },
  WATCH: { label: 'Watch', variant: 'secondary' },
};

const roundTick = (px: number, tick = 0.05) => Number((Math.round(px / tick) * tick).toFixed(2));

function computePlan(row: RadarRow, riskRs: number, targetR: number) {
  const dist = Math.max(0.05, Math.abs(row.ltp - row.stopPrice));
  const qty = riskRs > 0 ? Math.max(0, Math.floor(riskRs / dist)) : 0;
  const sign = row.side === 'BUY' ? 1 : -1;
  const targetPrice = targetR > 0 ? roundTick(row.ltp + sign * targetR * dist) : null;
  return { qty, dist, targetPrice };
}

function beep() {
  try {
    const Ctx = window.AudioContext || (window as any).webkitAudioContext;
    const ctx = new Ctx();
    const osc = ctx.createOscillator();
    osc.frequency.value = 880;
    osc.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.22);
  } catch { /* sound optional */ }
}

export default function InPlayRadarPage() {
  const [tab, setTab] = useState<MainTab>('CONFLUENCE');
  const [cFilter, setCFilter] = useState<ConfluenceFilter>('ACTIONABLE');
  const [hideWarned, setHideWarned] = useState(false);
  const [mFilter, setMFilter] = useState<MissedFilter>('ALL');
  const [query, setQuery] = useState('');
  const [riskRsInput, setRiskRsInput] = useState('600');
  const [targetRChoice, setTargetRChoice] = useState<number>(2.5);
  const [sound, setSound] = useState(true);
  const [ticketRow, setTicketRow] = useState<RadarRow | null>(null);
  const [execRow, setExecRow] = useState<RadarRow | null>(null);
  const [execRisk, setExecRisk] = useState('600');
  const [execSl, setExecSl] = useState('');
  const [execTargetR, setExecTargetR] = useState('2.5');
  const [execBusy, setExecBusy] = useState(false);
  const [execResult, setExecResult] = useState<ExecuteRadarResult | null>(null);
  const [execErr, setExecErr] = useState('');
  const seen = useRef<Set<string> | null>(null);

  const riskRs = Math.max(0, Number(riskRsInput) || 600);

  const { data, isLoading, isError } = useQuery({
    queryKey: ['in-play-radar'],
    queryFn: async () => (await marketApi.getInPlayRadar()).data?.data as RadarBoard,
    refetchInterval: 15_000,
  });

  useEffect(() => {
    if (!data) return;
    const important = [...data.confluenceRows.filter((r) => r.setupKind !== 'WATCH'), ...data.missedRows];
    if (seen.current === null) {
      seen.current = new Set(important.map((r) => r.id));
      return;
    }
    const fresh = important.filter((r) => !seen.current!.has(r.id));
    for (const r of fresh) seen.current.add(r.id);
    if (fresh.length > 0 && sound) beep();
  }, [data, sound]);

  const confluenceShown = useMemo(() => {
    const q = query.trim().toUpperCase();
    return (data?.confluenceRows ?? []).filter((r) => {
      if (q && !r.symbol.includes(q)) return false;
      if (hideWarned && r.warnings.length > 0) return false;
      if (cFilter === 'ACTIONABLE') return r.setupKind !== 'WATCH';
      if (cFilter === 'ORB_SHORT') return r.setupKind === 'ORB_SHORT';
      if (cFilter === 'OI_SHORT') return r.setupKind === 'OI_CONFLUENCE_SHORT';
      if (cFilter === 'OI_LONG') return r.setupKind === 'OI_CONFLUENCE_LONG';
      if (cFilter === 'WATCH') return r.setupKind === 'WATCH';
      return true;
    });
  }, [data?.confluenceRows, cFilter, hideWarned, query]);

  const missedShown = useMemo(() => {
    const q = query.trim().toUpperCase();
    return (data?.missedRows ?? []).filter((r) => {
      if (q && !r.symbol.includes(q)) return false;
      if (mFilter !== 'ALL') return r.setupKind === mFilter;
      return true;
    });
  }, [data?.missedRows, mFilter, query]);

  const openQuickExecute = (row: RadarRow) => {
    setExecRow(row);
    setExecRisk(String(riskRs));
    setExecSl(String(row.stopPrice));
    setExecTargetR(String(targetRChoice));
    setExecResult(null);
    setExecErr('');
  };

  const submitQuickExecute = async () => {
    if (!execRow) return;
    setExecBusy(true);
    setExecErr('');
    try {
      const res = await marketApi.executeInPlayRadar({
        symbol: execRow.symbol,
        side: execRow.side,
        riskRs: Number(execRisk),
        stopLoss: Number(execSl),
        targetR: Number(execTargetR),
      });
      const out = res.data?.data as ExecuteRadarResult;
      setExecResult(out);
      toast.success(`${out.side} ${out.qty} ${out.symbol} filled @ ₹${out.fillPrice.toFixed(2)} + SL ₹${out.slPrice.toFixed(2)} armed`);
    } catch (e: any) {
      const msg = e?.response?.data?.message || e?.message || 'Execution failed';
      setExecErr(String(msg));
      toast.error(String(msg));
    } finally {
      setExecBusy(false);
    }
  };

  const updated = data?.updatedAt
    ? new Date(data.updatedAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' })
    : null;

  const activeRows = tab === 'CONFLUENCE' ? confluenceShown : missedShown;

  return (
    <div className="space-y-5 pb-12">
      {ticketRow && (
        <OrderWindow
          isOpen
          onClose={() => setTicketRow(null)}
          symbol={ticketRow.symbol}
          exchange="NSE"
          type={ticketRow.side}
          ltp={ticketRow.ltp}
          bracket={(() => {
            const p = computePlan(ticketRow, riskRs, targetRChoice);
            return {
              entryPrice: ticketRow.ltp,
              stopLoss: ticketRow.stopPrice,
              target1: p.targetPrice ?? roundTick(ticketRow.ltp + (ticketRow.side === 'BUY' ? 1 : -1) * 2.5 * p.dist),
              target2: ticketRow.target35Price,
              product: 'MIS',
              suggestedQty: Math.max(1, p.qty),
              lockSuggestedQty: true,
            };
          })()}
        />
      )}

      {/* 1-Click Dynamic Risk Execute Modal */}
      {execRow && (
        <div className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-xl border border-border bg-card p-5 shadow-xl space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-base font-semibold text-foreground">
                    1-Click {execRow.side === 'SELL' ? 'Short' : 'Buy'} · {execRow.symbol}
                  </h2>
                  <Badge variant={execRow.side === 'SELL' ? 'destructive' : 'success'}>
                    {SETUP_META[execRow.setupKind].label}
                  </Badge>
                </div>
                <p className="text-xs text-muted-foreground mt-0.5">
                  LTP ₹{execRow.ltp.toFixed(2)} · Dynamic SL {execRow.stopPct}% ({execRow.atrPct}% ATR) · {execRow.rvol}x {execRow.rvolIsPace ? 'pace' : 'RVOL'}
                </p>
              </div>
              <Button variant="ghost" size="icon" onClick={() => setExecRow(null)}><X className="h-4 w-4" /></Button>
            </div>

            {execRow.warnings.length > 0 && (
              <div className="rounded-md border border-warn/40 bg-warn-subtle px-3 py-2 text-xs text-warn space-y-0.5">
                {execRow.warnings.map((w) => <div key={w}>{w}</div>)}
              </div>
            )}

            <div className="grid grid-cols-3 gap-3">
              <div>
                <Label className="block text-[11px] font-medium text-muted-foreground mb-1">Risk (₹)</Label>
                <Input type="number" min={50} value={execRisk} onChange={(e) => setExecRisk(e.target.value)} disabled={execBusy || !!execResult} />
              </div>
              <div>
                <Label className="block text-[11px] font-medium text-muted-foreground mb-1">Stop-Loss (₹)</Label>
                <Input type="number" step="0.05" value={execSl} onChange={(e) => setExecSl(e.target.value)} disabled={execBusy || !!execResult} />
              </div>
              <div>
                <Label className="block text-[11px] font-medium text-muted-foreground mb-1">Target (R)</Label>
                <Input type="number" step="0.5" min={0} value={execTargetR} onChange={(e) => setExecTargetR(e.target.value)} disabled={execBusy || !!execResult} />
              </div>
            </div>

            {(() => {
              const r = Number(execRisk) || 0;
              const sl = Number(execSl) || 0;
              const tr = Number(execTargetR) || 0;
              const dist = Math.abs(execRow.ltp - sl);
              const q = dist > 0 ? Math.floor(r / dist) : 0;
              const tgt = tr > 0 ? roundTick(execRow.ltp + (execRow.side === 'BUY' ? 1 : -1) * tr * dist) : null;
              return (
                <div className="rounded-md border border-border bg-muted/40 px-3 py-2.5 text-xs grid grid-cols-3 gap-2 tabular-nums">
                  <div>
                    <div className="text-muted-foreground">Est. Qty (MIS)</div>
                    <div className="font-semibold text-foreground">{q} shares</div>
                  </div>
                  <div>
                    <div className="text-muted-foreground">SL Distance</div>
                    <div className="font-semibold text-loss">₹{dist.toFixed(2)}/sh</div>
                  </div>
                  <div>
                    <div className="text-muted-foreground">Target</div>
                    <div className="font-semibold text-profit">{tgt ? `₹${tgt.toFixed(2)} (${tr}R)` : 'Manual / 15:05'}</div>
                  </div>
                </div>
              );
            })()}

            {execErr && (
              <div className="rounded-md border border-loss/40 bg-loss-subtle px-3 py-2 text-xs text-loss flex items-start gap-2">
                <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" />
                <span>{execErr}</span>
              </div>
            )}

            {execResult && (
              <div className="rounded-md border border-profit/40 bg-profit-subtle px-3 py-2.5 text-xs space-y-1">
                <div className="font-semibold text-profit flex items-center gap-1.5">
                  <CheckCircle2 className="h-4 w-4" /> Bracket Placed &amp; SL Armed
                </div>
                <div>Filled {execResult.side} {execResult.qty}x {execResult.symbol} @ ₹{execResult.fillPrice.toFixed(2)} ({execResult.leverageText})</div>
                <div>Broker SL: ₹{execResult.slPrice.toFixed(2)} (risk ₹{execResult.actualRiskRs}) · {execResult.slOrderId}</div>
                {execResult.targetPrice && <div>Target Limit: ₹{execResult.targetPrice.toFixed(2)} · {execResult.targetOrderId}</div>}
              </div>
            )}

            <div className="flex justify-end gap-2">
              <Button variant="outline" size="sm" onClick={() => setExecRow(null)}>Close</Button>
              {!execResult && (
                <Button
                  size="sm"
                  disabled={execBusy}
                  className={execRow.side === 'SELL' ? 'bg-loss text-on-loss hover:bg-loss/90' : 'bg-profit text-on-profit hover:bg-profit/90'}
                  onClick={() => void submitQuickExecute()}
                >
                  {execBusy ? <><Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />Placing…</> : `Confirm MARKET ${execRow.side}`}
                </Button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-end lg:justify-between gap-3">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2.5 flex-wrap">
            <Crosshair className="h-5 w-5 text-primary" />
            <h1 className="text-lg sm:text-xl font-semibold tracking-tight text-foreground">In-Play Radar</h1>
            <Badge variant={data?.status === 'live' ? 'running' : 'secondary'} dot={data?.status === 'live'} className="text-[11px]">
              {data?.status ?? (isLoading ? 'loading' : 'unavailable')}
            </Badge>
            {updated && <span className="text-xs text-muted-foreground tabular-nums">updated {updated} IST</span>}
          </div>
          <p className="text-xs text-muted-foreground max-w-3xl">
            Live F&amp;O confluence radar combining opening RVOL, live Futures OI build-up, VWAP &amp; dynamic ATR stops (1.0%–2.5%),
            plus missed 8–13x FADE setups, FADE longs &amp; VWAP re-entries. Click Execute to place a risk-sized MARKET order + Broker SL.
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <div className="flex items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1">
            <Label className="text-xs font-medium text-muted-foreground">Risk ₹</Label>
            <Input
              type="number"
              min={50}
              value={riskRsInput}
              onChange={(e) => setRiskRsInput(e.target.value)}
              className="h-6 w-16 border-0 bg-transparent px-1 py-0 text-xs font-semibold tabular-nums focus:ring-0"
            />
          </div>
          <Tabs
            value={String(targetRChoice)}
            onValueChange={(v) => setTargetRChoice(Number(v))}
          >
            <TabsList className="h-8 p-0.5">
              {[2.5, 3.5, 0].map((r) => (
                <TabsTrigger key={r} value={String(r)} className="px-2 py-1 text-xs">
                  {r === 0 ? 'No Tgt' : `${r}R`}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
          <Button variant="outline" size="sm" onClick={() => setSound((s) => !s)}>
            {sound ? <Volume2 className="h-3.5 w-3.5 mr-1.5" /> : <VolumeX className="h-3.5 w-3.5 mr-1.5" />}
            Sound
          </Button>
        </div>
      </div>

      {data?.stale && (
        <div className="rounded-md border border-border bg-card px-3 py-2 text-xs text-muted-foreground">
          Showing last session ({data.day}). Goes live at 09:20 IST on the next trading day once Zerodha login + baselines are ready.
        </div>
      )}

      {/* Main Tabs + Sub-Filters */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2 flex-wrap">
          <div className="inline-flex rounded-md border border-border bg-card p-0.5">
            <button
              type="button"
              onClick={() => setTab('CONFLUENCE')}
              className={cn('px-3 py-1.5 text-xs rounded-sm transition-colors', tab === 'CONFLUENCE' ? 'bg-primary text-primary-foreground font-semibold' : 'text-muted-foreground hover:text-foreground')}
            >
              Confluence Radar ({data?.counts.confluence ?? 0})
            </button>
            <button
              type="button"
              onClick={() => setTab('MISSED')}
              className={cn('px-3 py-1.5 text-xs rounded-sm transition-colors', tab === 'MISSED' ? 'bg-primary text-primary-foreground font-semibold' : 'text-muted-foreground hover:text-foreground')}
            >
              Missed &amp; Re-Entry ({data?.counts.missed ?? 0})
            </button>
          </div>

          {tab === 'CONFLUENCE' ? (
            <div className="flex items-center gap-1 flex-wrap">
              {([
                ['ACTIONABLE', 'Actionable'],
                ['ORB_SHORT', `ORB Short (${data?.counts.orbShort ?? 0})`],
                ['OI_SHORT', 'OI Short'],
                ['OI_LONG', 'OI Long'],
                ['WATCH', 'Watch'],
                ['ALL', 'All'],
              ] as [ConfluenceFilter, string][]).map(([id, label]) => (
                <Button key={id} size="sm" variant={cFilter === id ? 'default' : 'outline'} className="h-7 text-xs" onClick={() => setCFilter(id)}>
                  {label}
                </Button>
              ))}
              <Button
                size="sm"
                variant={hideWarned ? 'default' : 'outline'}
                className="h-7 text-xs"
                onClick={() => setHideWarned((v) => !v)}
                title="Hide rows that have ATR or VWAP warnings"
              >
                {hideWarned ? 'Clean only ✓' : 'Clean only'}
              </Button>
            </div>
          ) : (
            <div className="flex items-center gap-1 flex-wrap">
              {([
                ['ALL', 'All'],
                ['FADE_NEAR_MISS', '8–13x Fade'],
                ['FADE_LONG', 'Fade Long'],
                ['FADE_REENTRY', 'Re-Entry'],
              ] as [MissedFilter, string][]).map(([id, label]) => (
                <Button key={id} size="sm" variant={mFilter === id ? 'default' : 'outline'} className="h-7 text-xs" onClick={() => setMFilter(id)}>
                  {label}
                </Button>
              ))}
            </div>
          )}
        </div>

        <div className="relative w-full sm:w-56">
          <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
          <Input placeholder="Filter symbol…" value={query} onChange={(e) => setQuery(e.target.value)} className="pl-8 h-8 text-xs" />
        </div>
      </div>

      {/* Board Table */}
      {isError ? (
        <Card><CardContent className="py-10 text-center text-sm text-loss">Could not load In-Play Radar.</CardContent></Card>
      ) : activeRows.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center space-y-1">
            <Target className="h-6 w-6 mx-auto text-muted-foreground" />
            <p className="text-sm font-medium text-foreground">
              {tab === 'CONFLUENCE' ? 'No active confluence setups yet' : 'No missed FADE or re-entry setups yet'}
            </p>
            <p className="text-xs text-muted-foreground">
              Scans F&amp;O baselines every minute from 09:20 IST using live quotes and OI build-up.
            </p>
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardContent className="p-0 overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Stock / Setup</TableHead>
                  <TableHead className="text-right">LTP / Day%</TableHead>
                  <TableHead className="text-right">RVOL / ATR</TableHead>
                  <TableHead>Futures OI / VWAP</TableHead>
                  <TableHead className="text-right">SL / Target ({riskRs}₹)</TableHead>
                  <TableHead className="text-right">Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {activeRows.map((row) => {
                  const meta = SETUP_META[row.setupKind];
                  const plan = computePlan(row, riskRs, targetRChoice);
                  const oiMeta = row.buildup ? BUILDUP_META[row.buildup] : null;
                  return (
                    <TableRow key={row.id}>
                      <TableCell>
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-semibold text-foreground">{row.symbol}</span>
                          <Badge variant={meta.variant} className="text-[11px]">{meta.label}</Badge>
                          {row.triggerTag && <Badge variant="outline" className="text-[10px]">{row.triggerTag}</Badge>}
                          <span className="text-[11px] text-muted-foreground tabular-nums">{row.detectedAt}</span>
                        </div>
                        <div className="text-[11px] text-muted-foreground mt-0.5">{row.headline}</div>
                        {row.warnings.length > 0 && (
                          <div className="flex items-center gap-1.5 flex-wrap mt-1">
                            {row.warnings.map((w) => (
                              <span key={w} className="inline-flex items-center gap-1 rounded bg-warn-subtle px-1.5 py-0.5 text-[10px] text-warn">
                                <AlertTriangle className="h-3 w-3" />{w}
                              </span>
                            ))}
                          </div>
                        )}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        <div className="font-semibold text-foreground">{formatPrice(row.ltp)}</div>
                        <div className={cn('text-xs', pnlClass(row.changePct))}>{formatPct(row.changePct)} ({formatPct(row.fromOpenPct)} open)</div>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        <div className="font-semibold text-foreground">{row.rvol}x <span className="text-[10px] text-muted-foreground">{row.rvolIsPace ? 'pace' : 'open'}</span></div>
                        <div className="text-xs text-muted-foreground">ATR {row.atrPct}% · ₹{row.avgValueCr}Cr</div>
                      </TableCell>
                      <TableCell>
                        {oiMeta ? (
                          <div className="space-y-0.5">
                            <Badge variant={row.buildup === 'LONG_BUILDUP' ? 'success' : row.buildup === 'SHORT_BUILDUP' ? 'destructive' : 'outline'} className="text-[10px]">
                              {oiMeta.label} {row.oiChangePct !== null ? `${row.oiChangePct >= 0 ? '+' : ''}${row.oiChangePct}%` : ''}
                            </Badge>
                            <div className="text-[11px] text-muted-foreground tabular-nums">VWAP {formatPrice(row.vwap)} ({formatPct(row.vwapDistPct)})</div>
                          </div>
                        ) : (
                          <div className="text-[11px] text-muted-foreground tabular-nums">VWAP {formatPrice(row.vwap)} ({formatPct(row.vwapDistPct)})</div>
                        )}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        <div className="text-xs font-semibold text-loss">SL ₹{row.stopPrice.toFixed(2)} ({row.stopPct}%)</div>
                        <div className="text-xs text-profit">
                          {plan.targetPrice ? `Tgt ₹${plan.targetPrice.toFixed(2)} (${targetRChoice}R)` : 'No target'} · {plan.qty} qty
                        </div>
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <Button
                            size="sm"
                            className={cn('h-7 px-2.5 text-xs', row.side === 'SELL' ? 'bg-loss text-on-loss hover:bg-loss/90' : 'bg-profit text-on-profit hover:bg-profit/90')}
                            onClick={() => openQuickExecute(row)}
                          >
                            <Zap className="h-3 w-3 mr-1" />
                            {row.side === 'SELL' ? 'Short' : 'Buy'} ₹{riskRs}
                          </Button>
                          <Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => setTicketRow(row)}>
                            Ticket
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
