// =============================================================================
// server/src/bots/MarketMakerBot.ts
//
// A market maker that quotes both sides around the EV and manages its
// inventory by skewing its quotes (Decision 15).
//
// THE PRICING RULE:
//   centre = EV - skewPerUnit × position       ("reservation price")
//   bid    = centre - halfSpread, rounded down
//   ask    = centre + halfSpread, rounded up
//
//   The reservation price is what a unit is worth TO THIS BOT. Already long, it
//   values one more unit below the EV, because that unit adds risk. So it lowers
//   both quotes: less eager to buy, keener to sell. When short, the reverse.
//
//   Rounding away from the centre means it never gives up edge to the tick size.
//
// THE POSITION LIMIT:
//   Skew discourages building inventory, but cannot stop a determined seller.
//   The limit can: near it, the bot shrinks and then pulls the quote that would
//   take it further. Skew is a price control; the limit is a hard risk control.
//
// UNITS:
//   Prices and the EV are in price steps (see targets.ts). That is why the same
//   settings work whether it is trading the sum or the product.
// =============================================================================

import { Side } from '@click-trading/shared';
import { Bot, MarketAccess, PriceLimits } from './Bot';

export interface MarketMakerConfig {
  halfSpread: number;   // distance from the centre to each quote, in price steps
  skewPerUnit: number;  // how far the centre moves per unit held (0 = no skew)
  quoteSize: number;    // units offered on each side
  maxPosition: number;  // never go beyond this, long or short
  levels: number;       // prices to quote per side, one tick apart
}

const DEFAULT_CONFIG: MarketMakerConfig = {
  halfSpread: 1,
  skewPerUnit: 0.1,
  quoteSize: 5,
  maxPosition: 20,
  levels: 1,
};

export interface Quote {
  side: Side;
  price: number;
  size: number;
}

// Floating-point guard: 32.99999999 must round to the same tick as 33.
const EPSILON = 1e-9;

const clamp = (x: number, low: number, high: number) => Math.min(Math.max(x, low), high);

/** All the quotes the bot wants, best price first, given fair value and what it already holds. */
export function computeQuotes(
  ev: number, position: number, config: MarketMakerConfig, { minPrice, maxPrice }: PriceLimits,
): Quote[] {
  const { halfSpread, skewPerUnit, quoteSize, maxPosition, levels } = config;
  const centre = ev - skewPerUnit * position;
  // Stay within the possible prices, and leave room for the other side.
  const bestBid = clamp(Math.floor(centre - halfSpread + EPSILON), minPrice, maxPrice - 1);
  const bestAsk = clamp(Math.ceil(centre + halfSpread - EPSILON), minPrice + 1, maxPrice);

  // How much more it may buy or sell. Shared across levels, best price first,
  // so even if every quote fills at once the limit still holds.
  let canBuy = maxPosition - position;
  let canSell = maxPosition + position;

  const quotes: Quote[] = [];
  for (let level = 0; level < levels; level++) {
    const bidSize = bestBid - level >= minPrice ? Math.min(quoteSize, canBuy) : 0;
    const askSize = bestAsk + level <= maxPrice ? Math.min(quoteSize, canSell) : 0;
    if (bidSize > 0) quotes.push({ side: 'bid', price: bestBid - level, size: bidSize });
    if (askSize > 0) quotes.push({ side: 'ask', price: bestAsk + level, size: askSize });
    canBuy -= bidSize;
    canSell -= askSize;
  }
  return quotes;
}

export class MarketMakerBot implements Bot {
  private readonly config: MarketMakerConfig;

  constructor(readonly id: string = 'bot_mm', config: Partial<MarketMakerConfig> = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  act(market: MarketAccess): void {
    // Leave a quote alone if it is already right: cancelling and replacing it
    // would send it to the back of the queue and lose its time priority.
    const missing = computeQuotes(market.currentEV, market.getPosition(), this.config, market);
    for (const order of market.getOpenOrders()) {
      const match = missing.findIndex(quote =>
        quote.side === order.side &&
        quote.price === order.price &&
        quote.size === order.size - order.filled
      );
      if (match !== -1) missing.splice(match, 1);
      else market.cancelOrder(order.id);
    }

    // Stale quotes are gone by now, so a new quote can't hit our own old one.
    for (const { side, price, size } of missing) {
      market.placeOrder({ side, orderType: 'limit', price, size });
    }
  }
}
