// =============================================================================
// server/src/game/deck.ts
//
// A standard 52-card deck, valued for the Card Sum game.
// =============================================================================

import { Card } from '@click-trading/shared';

const SUITS: Card['suit'][] = ['hearts', 'diamonds', 'clubs', 'spades'];
const RANKS: Card['rank'][] = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];

function valueOf(rank: Card['rank']): number {
  if (rank === 'A') return 1;
  if (rank === 'J') return 11;
  if (rank === 'Q') return 12;
  if (rank === 'K') return 13;
  return Number(rank);
}

/** All 52 cards, in a fixed order. */
export function createDeck(): Card[] {
  return SUITS.flatMap(suit =>
    RANKS.map(rank => ({ suit, rank, value: valueOf(rank) }))
  );
}

/**
 * Return a shuffled copy, using the Fisher-Yates algorithm.
 *
 * Walk from the last card to the first, swapping each with a random card at
 * or before it. Every one of the 52! orderings is equally likely, in O(n).
 * The tempting shortcut, cards.sort(() => Math.random() - 0.5), is biased:
 * some orderings come up more often, which would make our EV subtly wrong.
 */
export function shuffle(cards: Card[]): Card[] {
  const result = [...cards];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}
