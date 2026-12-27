// =============================================================================
// server/src/bots/TakerBots.ts
//
// The two kinds of trader a market maker meets (Decision 19).
//
//   NOISE TAKER      Trades on a rough guess of fair value. Wrong as often high
//                    as low, so on average it pays you the spread.
//   INFORMED TAKER   Knows the exact EV and trades only when a quote is wrong.
//                    Every trade it does costs the quoter money, on average.
//
// WHY A MARKET NEEDS BOTH (the Glosten-Milgrom idea):
//   A maker can't tell who is hitting the quote. What it earns from noise has to
//   cover what it loses to the informed. More informed flow means wider spreads;
//   with only informed flow, nobody would quote at all.
//
// Both send market orders no larger than the best level, so they never walk the
// book into prices they didn't choose.
// =============================================================================

import { Side } from '@click-trading/shared';
import { Bot, MarketAccess } from './Bot';

export interface TakerConfig {
  activity: number;     // chance of looking at the market each second, 0 to 1
  maxSize: number;      // largest single order
  maxPosition: number;  // never go beyond this, long or short
}

/** Trade up to `size` against the best quote, within the position limit. */
function take(market: MarketAccess, side: Side, size: number, maxPosition: number): void {
  const best = market.getBestLevel(side === 'bid' ? 'ask' : 'bid');
  if (!best) return;
  const position = market.getPosition();
  const room = side === 'bid' ? maxPosition - position : maxPosition + position;
  const allowed = Math.min(size, best.totalSize, room);
  if (allowed > 0) {
    market.placeOrder({ side, orderType: 'market', price: null, size: allowed });
  }
}

/** Which side to trade if a unit is worth `value`, or null if no quote is good. */
function chooseSide(market: MarketAccess, value: number, minEdge: number): Side | null {
  const ask = market.getBestLevel('ask');
  const bid = market.getBestLevel('bid');
  const buyEdge = ask ? value - ask.price : -Infinity;   // profit from buying
  const sellEdge = bid ? bid.price - value : -Infinity;  // profit from selling
  if (Math.max(buyEdge, sellEdge) < minEdge) return null;
  return buyEdge >= sellEdge ? 'bid' : 'ask';
}

export class NoiseTaker implements Bot {
  private readonly config: TakerConfig = { activity: 0.5, maxSize: 10, maxPosition: 50 };
  private readonly maxError = 4; // its guess is anywhere within EV ± 4 price steps

  /** @param random  Source of randomness. Tests pass a fixed sequence. */
  constructor(readonly id = 'bot_noise', private readonly random = Math.random) {}

  act(market: MarketAccess): void {
    const { activity, maxSize, maxPosition } = this.config;
    if (this.random() >= activity) return;

    const guess = market.currentEV + (this.random() * 2 - 1) * this.maxError;
    const side = chooseSide(market, guess, 0);
    const size = 1 + Math.floor(this.random() * maxSize);
    if (side) take(market, side, size, maxPosition);
  }
}

export class InformedTaker implements Bot {
  private readonly config: TakerConfig = { activity: 0.5, maxSize: 10, maxPosition: 50 };
  private readonly minEdge = 0.5; // ignores quotes that are only slightly wrong

  constructor(readonly id = 'bot_informed', private readonly random = Math.random) {}

  act(market: MarketAccess): void {
    const { activity, maxSize, maxPosition } = this.config;
    // The activity check is its reaction time: a bad quote lasts about 2 seconds
    // on average, so you have a chance to notice and pull it.
    if (this.random() >= activity) return;

    const side = chooseSide(market, market.currentEV, this.minEdge);
    if (side) take(market, side, maxSize, maxPosition);
  }
}
