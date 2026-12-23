// =============================================================================
// server/src/game/EVCalculator.ts
//
// Fair value of the Card Sum contract, given only PUBLIC information.
//
// THE FORMULA:
//   EV = (sum of revealed cards) + (hidden count) × (average unseen card)
//
//   The unseen cards are the 52-card deck minus the revealed ones. A hidden
//   card is equally likely to be any of them, so each is worth their average.
//
// WHY A REVEAL MOVES THE EV TWICE (dealing without replacement, Decision 10):
//   Reveal a King from a fresh deck:
//     1. A hidden card worth 6.54 on average is now a known 10.   → EV up
//     2. The other hidden cards are now worth (340-10)/51 = 6.47. → EV down
//   Net: 32.69 → 35.88. The first effect always dominates. A trader who forgets
//   the second quotes 10 + 4 × 6.54 = 36.15 and is about 0.27 too high.
//
// LINEARITY OF EXPECTATION:
//   The hidden cards are not independent, yet we can still just add their
//   averages. The EV of a sum is the sum of the EVs, dependent or not.
// =============================================================================

import { Card } from '@click-trading/shared';
import { createDeck } from './deck';

const DECK_TOTAL = createDeck().reduce((sum, card) => sum + card.value, 0); // 340
const DECK_SIZE = 52;

/** Expected final sum, given the revealed cards and how many are still hidden. */
export function expectedSum(revealed: Card[], hiddenCount: number): number {
  const revealedSum = revealed.reduce((sum, card) => sum + card.value, 0);
  const averageUnseen = (DECK_TOTAL - revealedSum) / (DECK_SIZE - revealed.length);
  return revealedSum + hiddenCount * averageUnseen;
}
