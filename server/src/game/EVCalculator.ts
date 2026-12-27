// =============================================================================
// server/src/game/EVCalculator.ts
//
// Expected results, given only PUBLIC information: the values shown, the values
// not seen yet, and how many of those are still to come.
//
// WHY A REVEAL MOVES THE EV TWICE (dealing without replacement, Decision 10):
//   Trading the sum, reveal a King from a fresh deck:
//     1. A hidden card worth 7 on average is now a known 13.      → EV up
//     2. The other hidden cards are now worth (364-13)/51 = 6.88. → EV down
//   Net: 35 → 40.53. The first effect always dominates. A trader who forgets
//   the second quotes 13 + 4 × 7 = 41 and is about 0.47 too high.
//
// WHY "PUT IN AN AVERAGE CARD" ONLY WORKS FOR TOTALS:
//   The EV of a sum is the sum of the EVs, even though the cards depend on each
//   other. This is linearity of expectation. A max or a product isn't a sum, so
//   there is no such shortcut: five average cards have a max of 7, but the max of
//   five cards averages 11.39. Those two need their whole distribution.
// =============================================================================

const total = (values: number[]) => values.reduce((a, b) => a + b, 0);

/** Expected total: what is shown, plus an average unseen card for each hidden one. */
export function expectedTotal(shown: number[], unseen: number[], hidden: number): number {
  return total(shown) + hidden * (total(unseen) / unseen.length);
}

/**
 * Expected highest value, from 1 to 13 ("order statistics").
 *
 * The max is at most m exactly when EVERY hidden card is at most m, which is easy
 * to work out: if 24 of 52 cards are, the chance is 24/52 × 23/51 × ...
 * Adding up P(max > m) for m = 0 to 12 then gives the average.
 */
export function expectedMax(shown: number[], unseen: number[], hidden: number): number {
  let ev = 0;
  for (let m = 0; m < 13; m++) {
    let atMost = shown.every(v => v <= m) ? 1 : 0; // P(max is at most m)
    const low = unseen.filter(v => v <= m).length;
    for (let i = 0; i < hidden; i++) atMost *= Math.max(low - i, 0) / (unseen.length - i);
    ev += 1 - atMost;
  }
  return ev;
}

/**
 * Expected product.
 *
 * What is shown multiplies everything, so it comes out in front. That leaves the
 * average product of `hidden` cards over every possible draw. Rather than list
 * the draws (249,900 of them after one card), take the unseen cards one at a time
 * and keep running totals: sums[n] is the sum of the products of every group of n
 * cards so far. A new card joins each group of n-1 to make a new group of n.
 */
export function expectedProduct(shown: number[], unseen: number[], hidden: number): number {
  const sums = [1, ...Array<number>(hidden).fill(0)];
  for (const v of unseen) {
    for (let n = hidden; n > 0; n--) sums[n] += sums[n - 1] * v;
  }
  let groups = 1; // how many ways there are to draw the hidden cards
  for (let i = 0; i < hidden; i++) groups *= (unseen.length - i) / (i + 1);
  return shown.reduce((a, b) => a * b, 1) * (sums[hidden] / groups);
}
