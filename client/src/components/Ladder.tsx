// =============================================================================
// client/src/components/Ladder.tsx
//
// The price ladder: click a price to trade it. Professionals call this a DOM
// (depth of market) ladder.
//
// WHY THE ROWS NEVER MOVE:
//   Every possible price has a fixed row. If rows shifted with the market, a
//   price could move under your cursor as you click and you'd trade the wrong
//   one. The view only scrolls by itself if the first quotes to arrive are out
//   of sight. Otherwise it moves when you ask.
// =============================================================================

import { useEffect, useRef, useState } from 'react';
import type { Order, Side } from '@click-trading/shared';
import { send } from '../connection';
import { useCanTrade, useStore } from '../store';
import { MAX_PRICE, MIN_PRICE, OrderTicket, parseSize } from './OrderTicket';

// Every possible final sum, highest first.
const PRICES = Array.from({ length: MAX_PRICE - MIN_PRICE + 1 }, (_, i) => MAX_PRICE - i);

export function Ladder() {
  const bids = useStore(s => s.bids);
  const asks = useStore(s => s.asks);
  const orders = useStore(s => s.orders);
  const open = useStore(s => s.game?.phase === 'trading');
  const canTrade = useCanTrade();
  const [sizeText, setSizeText] = useState('5');
  const [priceText, setPriceText] = useState(''); // blank = market
  const size = parseSize(sizeText);
  const scroller = useRef<HTMLDivElement>(null);

  const bidPrices = Object.keys(bids).map(Number).sort((a, b) => b - a);
  const askPrices = Object.keys(asks).map(Number).sort((a, b) => a - b);
  const bestBid = bidPrices[0] ?? null;
  const bestAsk = askPrices[0] ?? null;
  const hasMarket = bestBid !== null || bestAsk !== null;

  const centre = (onlyIfHidden = false) => {
    const price = bestAsk ?? bestBid ?? (MIN_PRICE + MAX_PRICE) / 2;
    const box = scroller.current;
    const row = box?.querySelector<HTMLElement>(`[data-price="${price}"]`);
    if (!box || !row) return;
    const top = row.offsetTop - box.scrollTop;
    const visible = top > row.offsetHeight && top < box.clientHeight - row.offsetHeight;
    if (!onlyIfHidden || !visible) box.scrollTop = row.offsetTop - box.clientHeight / 2;
  };
  // Start in the middle. Without bots there may be no quotes to centre on.
  useEffect(() => centre(), []);
  // Runs when the first quotes of a window arrive, not on every book change.
  useEffect(() => { if (open && hasMarket) centre(true); }, [open, hasMarket]);

  const place = (side: Side, price: number | null) => {
    if (size === null) return;
    send({ type: 'PlaceOrder', side, orderType: price === null ? 'market' : 'limit', price, size });
  };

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
      <OrderTicket size={sizeText} price={priceText}
        onSize={setSizeText} onPrice={setPriceText} place={place} />
      <div className="tools">
        <button onClick={() => centre()} disabled={!hasMarket}>Centre</button>
        <button disabled={myOrders.length === 0} onClick={() => cancel(myOrders)}>Cancel all</button>
      </div>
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
                  <button disabled={!canTrade || size === null} aria-label={`Click to buy ${size} at ${price}`}
                    onClick={() => place('bid', price)}>{bids[price]}</button>
                </td>
                <td className="price">{price}</td>
                <td className={`ask ${price === bestAsk ? 'best' : ''}`}>
                  <button disabled={!canTrade || size === null} aria-label={`Click to sell ${size} at ${price}`}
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
