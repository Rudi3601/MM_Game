// =============================================================================
// client/src/components/Ladder.tsx
//
// The price ladder: click a price to trade it. Professionals call this a DOM
// (depth of market) ladder.
//
// WHY THE ROWS NEVER MOVE:
//   Every possible price has a fixed row. If rows shifted with the market, a
//   price could move under your cursor as you click and you'd trade the wrong
//   one. The view only scrolls when a trading window opens, or when you ask.
// =============================================================================

import { useEffect, useRef, useState } from 'react';
import type { Order, Side } from '@click-trading/shared';
import { send } from '../connection';
import { useStore } from '../store';

// The lowest possible sum is A A A A 2 = 6; the highest is K K K K Q = 64.
const PRICES = Array.from({ length: 64 - 6 + 1 }, (_, i) => 64 - i);
const SIZES = [1, 5, 10, 25];

/**
 * What a market order of this size would pay on average, walking the book from
 * the best price outward. An estimate: the book can change before it arrives.
 */
function estimateFill(levels: Record<number, number>, bestFirst: number[], size: number): string {
  let filled = 0;
  let cost = 0;
  for (const price of bestFirst) {
    const take = Math.min(size - filled, levels[price]);
    filled += take;
    cost += take * price;
  }
  if (filled === 0) return 'nothing to trade with';
  const average = `about ${(cost / filled).toFixed(2)} each`;
  return filled < size ? `only ${filled} available, ${average}` : average;
}

export function Ladder() {
  const bids = useStore(s => s.bids);
  const asks = useStore(s => s.asks);
  const orders = useStore(s => s.orders);
  const open = useStore(s => s.game?.phase === 'trading');
  const [size, setSize] = useState(5);
  const scroller = useRef<HTMLDivElement>(null);

  const bidPrices = Object.keys(bids).map(Number).sort((a, b) => b - a);
  const askPrices = Object.keys(asks).map(Number).sort((a, b) => a - b);
  const bestBid = bidPrices[0] ?? null;
  const bestAsk = askPrices[0] ?? null;
  const hasMarket = bestBid !== null || bestAsk !== null;

  const centre = () => {
    const price = bestAsk ?? bestBid;
    const box = scroller.current;
    const row = box?.querySelector<HTMLElement>(`[data-price="${price}"]`);
    if (box && row) box.scrollTop = row.offsetTop - box.clientHeight / 2;
  };
  // Runs when the first quotes of a window arrive, not on every book change.
  useEffect(() => { if (open && hasMarket) centre(); }, [open, hasMarket]);

  const place = (side: Side, price: number | null) =>
    send({ type: 'PlaceOrder', side, orderType: price === null ? 'market' : 'limit', price, size });

  const myOrders = Object.values(orders);
  const cancel = (list: Order[]) =>
    list.forEach(o => send({ type: 'CancelOrder', orderId: o.id }));

  /** The player's own size at a price; clicking it cancels those orders. */
  const mine = (side: Side, price: number) => {
    const here = myOrders.filter(o => o.side === side && o.price === price);
    if (here.length === 0) return null;
    const left = here.reduce((sum, o) => sum + o.size - o.filled, 0);
    return (
      <button className="mine" title="Cancel" aria-label={`Cancel my ${side} at ${price}`}
        onClick={() => cancel(here)}>
        {left} ✕
      </button>
    );
  };

  return (
    <section className="ladder">
      <div className="sizes">
        Size
        {SIZES.map(s => (
          <button key={s} aria-pressed={s === size} onClick={() => setSize(s)}>{s}</button>
        ))}
        <button className="centre" onClick={centre} disabled={!hasMarket}>Centre</button>
        <button disabled={myOrders.length === 0} onClick={() => cancel(myOrders)}>Cancel all</button>
      </div>
      <div className="market">
        <button className="buy" disabled={!open} onClick={() => place('bid', null)}>
          <b>Market buy {size}</b>
          <span>{open ? estimateFill(asks, askPrices, size) : 'trading closed'}</span>
        </button>
        <button className="sell" disabled={!open} onClick={() => place('ask', null)}>
          <b>Market sell {size}</b>
          <span>{open ? estimateFill(bids, bidPrices, size) : 'trading closed'}</span>
        </button>
      </div>
      <p className="hint">Or click a price below to place a limit order.</p>
      <div className="scroller" ref={scroller}>
        <table>
          <thead>
            <tr><th>Mine</th><th>Buy</th><th>Price</th><th>Sell</th><th>Mine</th></tr>
          </thead>
          <tbody>
            {PRICES.map(price => (
              <tr key={price} data-price={price}>
                <td>{mine('bid', price)}</td>
                <td className={`bid ${price === bestBid ? 'best' : ''}`}>
                  <button disabled={!open} aria-label={`Buy ${size} at ${price}`}
                    onClick={() => place('bid', price)}>{bids[price]}</button>
                </td>
                <td className="price">{price}</td>
                <td className={`ask ${price === bestAsk ? 'best' : ''}`}>
                  <button disabled={!open} aria-label={`Sell ${size} at ${price}`}
                    onClick={() => place('ask', price)}>{asks[price]}</button>
                </td>
                <td>{mine('ask', price)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
