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
import type { Contract, Order, Side } from '@click-trading/shared';
import { send } from '../connection';
import { showPrice } from '../format';
import { useCanTrade, useStore } from '../store';
import { OrderTicket, parseSize } from './OrderTicket';

export function Ladder() {
  const contract = useStore(s => s.game?.contract);
  // A new target means new prices, so start again: no old price left in the
  // ticket, and the view back in the middle.
  return contract ? <Prices key={contract.id} contract={contract} /> : null;
}

function Prices({ contract }: { contract: Contract }) {
  const { minPrice, maxPrice } = contract;
  // Every allowed price, highest first.
  const prices = Array.from({ length: maxPrice - minPrice + 1 }, (_, i) => maxPrice - i);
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
    const price = bestAsk ?? bestBid ?? Math.round((minPrice + maxPrice) / 2);
    const box = scroller.current;
    const row = box?.querySelector<HTMLElement>(`[data-price="${price}"]`);
    if (!box || !row) return;
    const top = row.offsetTop - box.scrollTop;
    // Well inside, because the other side of the market is a few rows away.
    const margin = 4 * row.offsetHeight;
    const visible = top > margin && top < box.clientHeight - margin;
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
      <button className="mine" title="Cancel" aria-label={`Cancel my ${side} at ${showPrice(price, contract)}`}
        onClick={() => cancel(here)}>
        {left} ✕
      </button>
    );
  };

  return (
    <section className="ladder">
      <OrderTicket contract={contract} size={sizeText} price={priceText}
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
            {prices.map(price => (
              <tr key={price} data-price={price}>
                <td>{mine('bid', price)}</td>
                <td className={`bid ${price === bestBid ? 'best' : ''}`}>
                  <button disabled={!canTrade || size === null} aria-label={`Click to buy ${size} at ${showPrice(price, contract)}`}
                    onClick={() => place('bid', price)}>{bids[price]}</button>
                </td>
                <td className="price">{showPrice(price, contract)}</td>
                <td className={`ask ${price === bestAsk ? 'best' : ''}`}>
                  <button disabled={!canTrade || size === null} aria-label={`Click to sell ${size} at ${showPrice(price, contract)}`}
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
