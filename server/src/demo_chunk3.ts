// =============================================================================
// server/src/demo_chunk3.ts
//
// Chunk 3 verification — the Position Tracker.
//
// Run with:  cd server && npm run demo:chunk3
//
// Unlike the earlier demos, every expected number is asserted: if the PnL
// maths breaks, this script fails instead of printing a wrong answer.
//
// SCENARIOS TESTED:
//   1. Building a long: average price moves, nothing is realized
//   2. Reducing it: PnL is realized, average price does not move
//   3. Flipping long → short in a single trade
//   4. Covering a short back to flat
//   5. One-sided book: marks to the last trade price
//   6. Self-trade: no effect on position or PnL
//   7. Market maker: earning the spread, then getting stuck with inventory
// =============================================================================

import { strict as assert } from 'assert';
import { OrderBook } from './engine/OrderBook';
import { MatchingEngine } from './engine/MatchingEngine';
import { PositionTracker } from './engine/PositionTracker';
import { Side } from '@click-trading/shared';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const book = new OrderBook();
const engine = new MatchingEngine(book);
let tracker = new PositionTracker();

let orderCounter = 0;
function send(ownerId: string, side: Side, size: number, price: number | null): void {
  orderCounter++;
  const trades = engine.processOrder({
    id: `ord_${orderCounter}`,
    side, size, price, ownerId,
    type: price === null ? 'market' : 'limit',
    filled: 0,
    timestamp: Date.now(),
    status: 'open',
  });
  trades.forEach(t => tracker.applyTrade(t));
}

/** Make `buyer` buy `size` from `seller` at `price`, through the real engine. */
function trade(buyer: string, seller: string, size: number, price: number): void {
  send(seller, 'ask', size, price);
  send(buyer, 'bid', size, null);
}

/** Print a participant's state and assert it matches what we worked out by hand. */
function check(
  ownerId: string,
  mark: number | null,
  expected: { position: number; avg: number | null; realized: number; unrealized: number },
): void {
  const s = tracker.getSnapshot(ownerId, mark);
  const avg = tracker.getAveragePrice(ownerId);
  console.log(
    `  ${ownerId.padEnd(7)} position=${s.position}  avg=${avg?.toFixed(2) ?? '-'}  ` +
    `realized=${s.realizedPnL.toFixed(2)}  unrealized=${s.unrealizedPnL.toFixed(2)}  ` +
    `total=${s.totalPnL.toFixed(2)}`
  );

  // Averages are fractional, so compare with a tolerance for float rounding.
  const close = (a: number, b: number, what: string) =>
    assert.ok(Math.abs(a - b) < 1e-9, `${ownerId} ${what}: expected ${b}, got ${a}`);

  assert.equal(s.position, expected.position);
  if (avg === null || expected.avg === null) assert.equal(avg, expected.avg);
  else close(avg, expected.avg, 'avg');
  close(s.realizedPnL, expected.realized, 'realized');
  close(s.unrealizedPnL, expected.unrealized, 'unrealized');
  close(s.totalPnL, expected.realized + expected.unrealized, 'total');
}

function section(title: string): void {
  console.log(`\n${'─'.repeat(60)}\n ${title}\n${'─'.repeat(60)}`);
}

// ---------------------------------------------------------------------------
// Scenarios 1–4 follow one player's position from open to flat.
// ---------------------------------------------------------------------------

section('SCENARIO 1 — Build a long: buy 4 @ 33, then 6 @ 35 (mark 36)');
trade('player', 'bot', 4, 33);
trade('player', 'bot', 6, 35);
// avg = (4×33 + 6×35) / 10 = 34.2    unrealized = 10 × (36 - 34.2) = 18
check('player', 36, { position: 10, avg: 34.2, realized: 0, unrealized: 18 });
check('bot', 36, { position: -10, avg: 34.2, realized: 0, unrealized: -18 });

section('SCENARIO 2 — Reduce: sell 5 @ 37 (mark 36)');
trade('bot', 'player', 5, 37);
// realized = 5 × (37 - 34.2) = 14    the average stays at 34.2
check('player', 36, { position: 5, avg: 34.2, realized: 14, unrealized: 9 });

section('SCENARIO 3 — Flip: long 5, sell 8 @ 36 (mark 36)');
trade('bot', 'player', 8, 36);
// Close 5: +5 × (36 - 34.2) = 9.     The other 3 open a new short at 36.
check('player', 36, { position: -3, avg: 36, realized: 23, unrealized: 0 });

section('SCENARIO 4 — Cover the short: buy 3 @ 34');
trade('player', 'bot', 3, 34);
// Short from 36, bought back at 34: 3 × 2 = +6
check('player', 34, { position: 0, avg: null, realized: 29, unrealized: 0 });
check('bot', 34, { position: 0, avg: null, realized: -29, unrealized: 0 });

section('SCENARIO 5 — One-sided book: mark to last trade price');
tracker = new PositionTracker();
trade('player', 'bot', 2, 30);
trade('other', 'bot', 1, 32);
assert.equal(book.getMid(), null);
// No mid, so mark = 32 (last trade): 2 × (32 - 30) = 4
check('player', book.getMid(), { position: 2, avg: 30, realized: 0, unrealized: 4 });

section('SCENARIO 6 — Self-trade: player buys 5 @ 40 from themselves');
trade('player', 'player', 5, 40);
check('player', 32, { position: 2, avg: 30, realized: 0, unrealized: 4 });

section('SCENARIO 7 — Market maker quotes 32 / 34');
tracker = new PositionTracker();
send('maker', 'bid', 10, 32);
send('maker', 'ask', 10, 34);
send('taker', 'ask', 4, null); // taker sells to the maker at 32
send('taker', 'bid', 4, null); // taker buys from the maker at 34
console.log('  Balanced flow: the maker earns the full spread, 4 × 2 = 8');
check('maker', book.getMid(), { position: 0, avg: null, realized: 8, unrealized: 0 });

send('taker', 'ask', 6, null); // one-way flow: the maker is now long 6 @ 32
console.log('\n  One-way selling, then the cards settle at a true sum of 29');
check('maker', 29, { position: 6, avg: 32, realized: 8, unrealized: -18 });
check('taker', 29, { position: -6, avg: 32, realized: -8, unrealized: 18 });

console.log(`\n${'='.repeat(60)}\n Chunk 3 complete. All assertions passed.\n${'='.repeat(60)}`);
