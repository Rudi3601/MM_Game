// =============================================================================
// client/src/components/OrderTicket.tsx
//
// Order entry: any size, at a typed price or at market.
//
//   Price left blank → MARKET order: fill now, at whatever prices are there.
//   Price typed in   → LIMIT order: fill now at that price or better, and
//                      whatever is left rests in the book as your quote.
//
// A limit order priced to fill at once is called a "marketable limit". It trades
// like a market order but caps your worst price, which is why professionals
// rarely send plain market orders.
// =============================================================================

import type { Contract, Side } from '@click-trading/shared';
import { plain, showPrice } from '../format';
import { useCanTrade, useStore } from '../store';

const MAX_SIZE = 100; // the server's limit
const PRESETS = [1, 5, 10, 25];

/** The number in a text box, or null if it isn't a whole one within range. */
function parseWhole(text: string, min: number, max: number, unit = 1): number | null {
  const value = Number(text) / unit;
  return text.trim() !== '' && Number.isInteger(value) && value >= min && value <= max
    ? value : null;
}
export const parseSize = (text: string) => parseWhole(text, 1, MAX_SIZE);

/** Typed as a card value, e.g. "11.25" or "17,500". Returned as a number of steps. */
const parsePrice = (text: string, { minPrice, maxPrice, step }: Contract) =>
  parseWhole(text.replaceAll(',', ''), minPrice, maxPrice, step);

/**
 * What would happen if this order were sent now: walk the opposite side from
 * the best price outward, stopping at the limit price if there is one. An
 * estimate, because the book can change before the order arrives.
 */
function preview(
  side: Side, opposite: Record<number, number>, size: number, limit: number | null, step: number,
): string {
  const prices = Object.keys(opposite).map(Number)
    .filter(p => limit === null || (side === 'bid' ? p <= limit : p >= limit))
    .sort((a, b) => (side === 'bid' ? a - b : b - a));

  let filled = 0;
  let cost = 0;
  for (const price of prices) {
    const take = Math.min(size - filled, opposite[price]);
    filled += take;
    cost += take * price;
  }

  if (filled === 0) return limit === null ? 'nothing to trade with' : 'rests in the book';
  const average = `about ${plain((cost / filled) * step)}`;
  if (filled === size) return `fills now, ${average}`;
  return limit === null
    ? `only ${filled} available, ${average}`
    : `${filled} now, ${average}; ${size - filled} rest`;
}

interface Props {
  contract: Contract;
  size: string;
  price: string;
  onSize: (text: string) => void;
  onPrice: (text: string) => void;
  place: (side: Side, price: number | null) => void;
}

export function OrderTicket(
  { contract, size: sizeText, price: priceText, onSize, onPrice, place }: Props,
) {
  const bids = useStore(s => s.bids);
  const asks = useStore(s => s.asks);
  const open = useStore(s => s.game?.phase === 'trading');
  const canTrade = useCanTrade();

  const atMarket = priceText.trim() === '';
  const size = parseSize(sizeText);
  const price = parsePrice(priceText, contract);
  const { step, minPrice, maxPrice } = contract;
  const error =
    size === null ? `Size must be a whole number from 1 to ${MAX_SIZE}.`
    : !atMarket && price === null ? `Price must be from ${showPrice(minPrice, contract)} to ${showPrice(maxPrice, contract)}, in steps of ${plain(step, step < 1 ? 2 : 0)}.`
    : null;

  const button = (side: Side) => {
    const verb = side === 'bid' ? 'Buy' : 'Sell';
    return (
      <button className={side === 'bid' ? 'buy' : 'sell'} disabled={!canTrade || error !== null}
        onClick={() => place(side, price)}>
        <b>{verb} {size ?? '–'} at {atMarket ? 'market' : price === null ? '–' : showPrice(price, contract)}</b>
        <span>
          {!open ? 'trading closed'
            : !canTrade ? 'watching'
            : size === null || error ? 'check size and price'
            : preview(side, side === 'bid' ? asks : bids, size, price, step)}
        </span>
      </button>
    );
  };

  return (
    <div className="ticket">
      <div className="fields">
        <label>Size
          <input type="number" min={1} max={MAX_SIZE} value={sizeText}
            onChange={e => onSize(e.target.value)} />
        </label>
        {PRESETS.map(s => (
          <button key={s} aria-pressed={s === size} onClick={() => onSize(String(s))}>{s}</button>
        ))}
      </div>
      <div className="fields">
        <label>Price
          {/* Not type="number": there, a lone "-" reads as blank, which means market. */}
          <input inputMode={minPrice < 0 ? 'text' : 'decimal'} autoComplete="off"
            placeholder="Market" value={priceText}
            onChange={e => onPrice(e.target.value)} />
        </label>
        <button aria-pressed={atMarket} onClick={() => onPrice('')}>Market</button>
        <small>Each step of {plain(step, step < 1 ? 2 : 0)} is 1 point of PnL per unit</small>
      </div>
      <div className="market">{button('bid')}{button('ask')}</div>
      <p className={error ? 'error' : 'hint'} role="status">
        {error ?? 'Or click a price below to place a limit order there.'}
      </p>
    </div>
  );
}
