import { legCharges, segmentOf } from './charges';

/** One executed fill, from the broker trade book or (for history before `trades` existed) an order row. */
export interface Fill {
  accountId: string | null;
  orderId: string;
  symbol: string;
  exchange: string;
  product: string;
  side: 'BUY' | 'SELL';
  qty: number;
  price: number;
  at: Date;
  /** Brokerage for one unit of this fill's order (order brokerage / order qty). Used only to estimate charges. */
  brokeragePerUnit: number;
  /** Zerodha's own charges for one unit of this fill's order (contract note total / filled qty), when fetched. */
  chargesPerUnit?: number;
  /** True when the fill belongs to an order placed by a strategy engine. */
  algo: boolean;
  /** Who placed the order: `S:<strategyId>` for an engine, `MANUAL` otherwise. Exits close their owner's lots first. */
  owner: string;
  strategyName?: string;
}

export interface ClosedTrade {
  id: string;
  symbol: string;
  exchange: string;
  product: string;
  side: 'LONG' | 'SHORT';
  qty: number;
  entryPrice: number;
  exitPrice: number;
  entryTime: string;
  exitTime: string;
  /** IST exit date, YYYY-MM-DD. */
  date: string;
  holdingDuration: string;
  /** Points P&L before charges. */
  grossPnl: number;
  charges: number;
  /** True when both legs' charges are Zerodha's own (virtual contract note), false when either is our estimate. */
  chargesExact: boolean;
  /** Net of charges; this is the headline number everywhere in the ledger. */
  realizedPnl: number;
  pnlPct: number;
  status: 'PROFIT' | 'LOSS' | 'BREAKEVEN';
  source: 'ALGO' | 'MANUAL';
  strategyName?: string;
}

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
export const istDate = (d: Date) => new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
const round2 = (n: number) => Number(n.toFixed(2));
export const tradeStatus = (pnl: number): ClosedTrade['status'] => (pnl > 0.5 ? 'PROFIT' : pnl < -0.5 ? 'LOSS' : 'BREAKEVEN');

function holding(from: Date, to: Date): string {
  const mins = Math.round(Math.max(0, to.getTime() - from.getTime()) / 60000);
  return mins >= 60 ? `${Math.floor(mins / 60)}h ${mins % 60}m` : `${mins}m`;
}

interface Lot {
  fill: Fill;
  remaining: number;
}

/** Charges for `qty` units of one leg: Zerodha's figure when we have it, otherwise the estimate. */
function legCost(fill: Fill, qty: number): { amount: number; exact: boolean } {
  if (fill.chargesPerUnit !== undefined) return { amount: fill.chargesPerUnit * qty, exact: true };
  const segment = segmentOf(fill.exchange, fill.symbol, fill.product);
  return {
    amount: legCharges(segment, fill.side, qty, fill.price, fill.brokeragePerUnit * qty, istDate(fill.at), fill.exchange),
    exact: false,
  };
}

/**
 * FIFO-matches fills into closed round trips (long or short), per broker account + symbol + product.
 * MIS positions are squared off by the broker each day, so they never carry across IST days; CNC/NRML do.
 * An exit closes its own owner's open lots first (an engine's exit closes that engine's entry even when a manual
 * position in the same symbol is older), then anyone's, so the EOD flattener or a broker square-off still closes
 * an engine's position. Unmatched quantity (an open position) simply stays open and is not a closed trade.
 */
export function matchFills(fills: Fill[]): ClosedTrade[] {
  const sorted = [...fills].sort((a, b) => a.at.getTime() - b.at.getTime());
  const books = new Map<string, Lot[]>();
  // One journal row per entry/exit order pair, not per FIFO fragment. Brokers can
  // fill one order at several prices; matching those fills must not inflate trade counts.
  const closed = new Map<string, {
    id: string;
    entry: Fill;
    exchange: string;
    qty: number;
    entryValue: number;
    exitValue: number;
    gross: number;
    charges: number;
    chargesExact: boolean;
    entryAt: Date;
    exitAt: Date;
  }>();

  for (const fill of sorted) {
    if (fill.qty <= 0 || !(fill.price > 0)) continue;
    const key = `${fill.accountId ?? '-'}|${fill.symbol}|${fill.product}${fill.product === 'MIS' ? `|${istDate(fill.at)}` : ''}`;
    let lots = books.get(key);
    if (!lots) books.set(key, (lots = []));

    // A book only ever holds lots of one side: an opposite fill consumes them before anything is added.
    let remaining = fill.qty;
    while (remaining > 0 && lots.length > 0 && lots[0].fill.side !== fill.side) {
      const own = lots.findIndex((l) => l.fill.owner === fill.owner);
      const index = own >= 0 ? own : 0;
      const lot = lots[index];
      const matched = Math.min(remaining, lot.remaining);
      const isLong = lot.fill.side === 'BUY';
      const buy = isLong ? lot.fill : fill;
      const sell = isLong ? fill : lot.fill;

      const gross = (sell.price - buy.price) * matched;
      const buyCost = legCost(buy, matched);
      const sellCost = legCost(sell, matched);
      const charges = buyCost.amount + sellCost.amount;
      const entry = lot.fill;

      const groupKey = JSON.stringify([
        fill.accountId, fill.exchange, fill.symbol, fill.product,
        entry.owner, entry.orderId, fill.orderId, istDate(fill.at),
      ]);
      let trade = closed.get(groupKey);
      if (!trade) {
        trade = {
          id: groupKey,
          entry,
          exchange: fill.exchange,
          qty: 0,
          entryValue: 0,
          exitValue: 0,
          gross: 0,
          charges: 0,
          chargesExact: true,
          entryAt: entry.at,
          exitAt: fill.at,
        };
        closed.set(groupKey, trade);
      }
      trade.qty += matched;
      trade.entryValue += entry.price * matched;
      trade.exitValue += fill.price * matched;
      trade.gross += gross;
      trade.charges += charges;
      trade.chargesExact &&= buyCost.exact && sellCost.exact;
      if (entry.at < trade.entryAt) trade.entryAt = entry.at;
      if (fill.at > trade.exitAt) trade.exitAt = fill.at;
      lot.remaining -= matched;
      remaining -= matched;
      if (lot.remaining <= 0) lots.splice(index, 1);
    }
    if (remaining > 0) lots.push({ fill, remaining });
  }
  return Array.from(closed.values(), (trade): ClosedTrade => {
    const net = trade.gross - trade.charges;
    return {
      id: trade.id,
      symbol: trade.entry.symbol,
      exchange: trade.exchange,
      product: trade.entry.product,
      side: trade.entry.side === 'BUY' ? 'LONG' : 'SHORT',
      qty: trade.qty,
      entryPrice: round2(trade.entryValue / trade.qty),
      exitPrice: round2(trade.exitValue / trade.qty),
      entryTime: trade.entryAt.toISOString(),
      exitTime: trade.exitAt.toISOString(),
      date: istDate(trade.exitAt),
      holdingDuration: holding(trade.entryAt, trade.exitAt),
      grossPnl: round2(trade.gross),
      charges: round2(trade.charges),
      chargesExact: trade.chargesExact,
      realizedPnl: round2(net),
      pnlPct: round2(trade.gross / trade.entryValue * 100),
      status: tradeStatus(net),
      source: trade.entry.algo ? 'ALGO' : 'MANUAL',
      strategyName: trade.entry.algo ? trade.entry.strategyName || 'Intraday Algo' : 'Manual',
    };
  });
}
