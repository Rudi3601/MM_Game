// =============================================================================
// server/src/bots/roster.ts
//
// The bots at every table: three makers and two takers.
//
// THE MAKERS (Decision 18). One strategy, three personalities:
//
//   bot_tight  Best price, small size, dumps inventory fast. Usually sets the
//              top of the book, but one order can use it up.
//   bot_mm     The all-rounder.
//   bot_deep   Never the best price, but large size on three levels. It earns
//              more per unit, from orders big enough to walk through the others.
//
// Together they give the book its shape: thin at the best price, thicker behind.
//
// THE TAKERS (Decision 19): bot_noise and bot_informed. See TakerBots.ts.
// =============================================================================

import { Bot } from './Bot';
import { MarketMakerBot } from './MarketMakerBot';
import { InformedTaker, NoiseTaker } from './TakerBots';

export function createMakers(): Bot[] {
  return [
    new MarketMakerBot('bot_tight', {
      halfSpread: 0.5, skewPerUnit: 0.3, quoteSize: 3, maxPosition: 10,
    }),
    new MarketMakerBot('bot_mm'),
    new MarketMakerBot('bot_deep', {
      halfSpread: 2, skewPerUnit: 0.05, quoteSize: 10, maxPosition: 60, levels: 3,
    }),
  ];
}

/** Everyone. Makers act first, so takers always see up-to-date maker quotes. */
export function createBots(): Bot[] {
  return [...createMakers(), new NoiseTaker(), new InformedTaker()];
}
