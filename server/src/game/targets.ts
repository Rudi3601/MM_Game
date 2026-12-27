// =============================================================================
// server/src/game/targets.ts
//
// What a game can be about (Decision 26). Each target turns the five cards into
// one number, which is what a unit settles at.
//
// WHY EACH HAS ITS OWN PRICE STEP:
//   From the opening EV, the sum typically moves 8, the max only 1.7 and the
//   product 24,600. With one step for all, a game on the max would have almost
//   nothing to trade, and a game on the product would dwarf the rest. The step
//   is chosen so that each typically moves 7 to 10 steps.
//
//   One step is worth 1 point of PnL per unit, whatever the target. Futures work
//   the same way: every contract has its own tick size and tick value.
//
// PRICES ARE WHOLE NUMBERS OF STEPS:
//   The book, the engine, the bots and PnL all count in steps, so a price of 45
//   on the max means 45 × 0.25 = 11.25. Only the display converts. Counting in
//   whole steps keeps prices exact, and the engine needs no changes.
// =============================================================================

import { Card, Contract, TargetId } from '@click-trading/shared';
import { createDeck } from './deck';
import { expectedMax, expectedProduct, expectedTotal } from './EVCalculator';

export const CARDS_PER_GAME = 5;

export interface Target {
  readonly contract: Contract;
  /** The result, once all the cards are known. With fewer, the result so far. */
  value(cards: Card[]): number;
  /** Expected result, given the cards shown so far. */
  ev(shown: Card[]): number;
  /** Is the result certain, even if some cards are still hidden? */
  isDecided(shown: Card[]): boolean;
}

interface Definition {
  name: string;
  rule: string;
  step: number;
  lowest: number;  // possible results
  highest: number;
  value: (cards: Card[]) => number;
  ev: (shown: Card[], unseen: Card[], hidden: number) => number;
}

const DECK = createDeck();
const values = (cards: Card[]) => cards.map(card => card.value);
const isSame = (a: Card, b: Card) => a.suit === b.suit && a.rank === b.rank;

/** Red cards count for you, black cards against. */
const redMinusBlack = (cards: Card[]) => cards.map(({ suit, value }) =>
  suit === 'hearts' || suit === 'diamonds' ? value : -value);

/** Turn values upside down (A ↔ K), so that the lowest becomes the highest. */
const FLIP = 14;
const flipped = (cards: Card[]) => cards.map(card => FLIP - card.value);

function define(id: TargetId, d: Definition): Target {
  return {
    contract: {
      id, name: d.name, rule: d.rule, step: d.step,
      // Rounded outwards, so every possible result lies between the two.
      minPrice: Math.floor(d.lowest / d.step),
      maxPrice: Math.ceil(d.highest / d.step),
    },
    value: d.value,
    ev: shown => d.ev(
      shown,
      DECK.filter(card => !shown.some(s => isSame(s, card))),
      CARDS_PER_GAME - shown.length,
    ),
    // The max and the range can only rise, so once at the top they stay there.
    // The other targets can't reach their highest without all five cards.
    isDecided: shown => shown.length === CARDS_PER_GAME || d.value(shown) === d.highest,
  };
}

export const TARGETS: Record<TargetId, Target> = {
  sum: define('sum', {
    name: 'Sum', rule: 'All five card values added together',
    step: 1, lowest: 6, highest: 64, // A A A A 2 and K K K K Q
    value: cards => values(cards).reduce((a, b) => a + b, 0),
    ev: (shown, unseen, hidden) => expectedTotal(values(shown), values(unseen), hidden),
  }),
  max: define('max', {
    name: 'Max', rule: 'The highest card value',
    step: 0.25, lowest: 2, highest: 13,
    value: cards => Math.max(...values(cards)),
    ev: (shown, unseen, hidden) => expectedMax(values(shown), values(unseen), hidden),
  }),
  range: define('range', {
    name: 'Range', rule: 'The highest card value minus the lowest',
    step: 0.25, lowest: 1, highest: 12, // a suit has one of each, so never 0
    value: cards => Math.max(...values(cards)) - Math.min(...values(cards)),
    // E[max - min] = E[max] - E[min], and the min is an upside-down max.
    ev: (shown, unseen, hidden) =>
      expectedMax(values(shown), values(unseen), hidden)
      - (FLIP - expectedMax(flipped(shown), flipped(unseen), hidden)),
  }),
  red_minus_black: define('red_minus_black', {
    name: 'Red minus black', rule: 'Red card values added up, minus the black ones',
    step: 2, lowest: -61, highest: 61, // K K Q Q J, all one colour
    value: cards => redMinusBlack(cards).reduce((a, b) => a + b, 0),
    ev: (shown, unseen, hidden) => expectedTotal(redMinusBlack(shown), redMinusBlack(unseen), hidden),
  }),
  product: define('product', {
    name: 'Product', rule: 'All five card values multiplied together',
    step: 2500, lowest: 2, highest: 342_732, // A A A A 2 and K K K K Q
    value: cards => values(cards).reduce((a, b) => a * b, 1),
    ev: (shown, unseen, hidden) => expectedProduct(values(shown), values(unseen), hidden),
  }),
};

export function randomTarget(): Target {
  const all = Object.values(TARGETS);
  return all[Math.floor(Math.random() * all.length)];
}
