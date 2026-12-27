// =============================================================================
// server/src/engine/attribution.ts
//
// PnL attribution: how much of a result was good pricing, and how much was the
// cards?
//
//   EDGE = what your trades were worth the moment you made them.
//          Buy 5 at 33 when the EV is 35, and you have earned an edge of +10.
//   LUCK = PnL - edge. It is what the EV did afterwards, while you held a
//          position: the next card can turn that +10 into a loss.
//
// WHY THIS MATTERS:
//   The EV moves only when a card is shown, and on average it moves by nothing
//   (it is a "martingale"). So luck averages out to zero over many games, while
//   edge adds up. One game's PnL is mostly luck, which is why trading firms
//   judge a market maker on edge.
//
//   Both PnL and edge are zero-sum: every trade gives one side exactly what it
//   takes from the other.
// =============================================================================

export interface Fill {
  buyer: string;
  seller: string;
  price: number;
  size: number;
  cardsShown: number; // when it traded, which decides the EV at that moment
}

export interface Performance {
  pnl: number;
  edge: number;
  units: number; // total size traded, bought and sold
}

/**
 * Each trader's result. Anyone who never traded is left out.
 * @param evs  The EV while 0, 1, 2... cards were showing.
 */
export function attributePnL(
  fills: readonly Fill[], evs: number[], trueValue: number,
): Map<string, Performance> {
  const results = new Map<string, Performance>();

  const add = (trader: string, signedSize: number, { price, cardsShown }: Fill) => {
    const r = results.get(trader) ?? { pnl: 0, edge: 0, units: 0 };
    r.pnl += signedSize * (trueValue - price);
    r.edge += signedSize * (evs[cardsShown] - price);
    r.units += Math.abs(signedSize);
    results.set(trader, r);
  };

  for (const fill of fills) {
    add(fill.buyer, fill.size, fill);
    add(fill.seller, -fill.size, fill);
  }
  return results;
}
