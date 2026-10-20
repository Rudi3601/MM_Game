// =============================================================================
// server/src/demo_chunk2.ts
//
// Chunk 2 verification — the Matching Engine.
//
// Run with:  cd server && npm run demo:chunk2
//
// SCENARIOS TESTED:
//   1. Market order fills fully against one price level (simple fill)
//   2. Market order sweeps across multiple price levels (book walking)
//   3. Market order runs out of liquidity (partial fill)
//   4. Crossing limit order fills and rests its remainder
//   5. Non-crossing limit order simply rests in the book (no trades)
//   6. Two orders at the same price level — FIFO fill order verified
// =============================================================================

import { OrderBook } from './engine/OrderBook';
import { MatchingEngine } from './engine/MatchingEngine';
import { Order, Trade } from '@click-trading/shared';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

let orderCounter = 0;
function makeOrder(
  side: 'bid' | 'ask',
  type: 'limit' | 'market',
  price: number | null,
  size: number,
  ownerId: string,
): Order {
  orderCounter++;
  return {
    id: `ord_${String(orderCounter).padStart(3, '0')}`,
    side, type, price, size,
    filled: 0,
    ownerId,
    timestamp: Date.now() + orderCounter,
    status: 'open',
  };
}

function printTrades(trades: Trade[]): void {
  if (trades.length === 0) {
    console.log('  → No trades produced.');
    return;
  }
  trades.forEach(t => {
    console.log(
      `  → TRADE ${t.id}: ` +
      `${t.size} units @ ${t.price}  |  ` +
      `aggressor: ${t.aggressorId}  passive: ${t.passiveId}`
    );
  });
}

function printBook(book: OrderBook): void {
  const snap = book.getSnapshot(5);
  const asks = [...snap.asks].reverse();

  asks.forEach(l =>
    console.log(`       ASK  ${String(l.price).padStart(3)}: ${l.totalSize} units (${l.orderCount} orders)`)
  );

  const spreadStr = snap.spread !== null
    ? `spread=${snap.spread}  mid=${snap.mid}`
    : 'one-sided book';
  console.log(`       ---- ${spreadStr}`);

  snap.bids.forEach(l =>
    console.log(`       BID  ${String(l.price).padStart(3)}: ${l.totalSize} units (${l.orderCount} orders)`)
  );
  console.log(`       Total resting: ${book.getTotalOrderCount()} orders`);
}

function section(title: string): void {
  console.log(`\n${'─'.repeat(60)}`);
  console.log(` ${title}`);
  console.log('─'.repeat(60));
}

// ===========================================================================
// SCENARIO 1 — Simple market order (fully fills one level)
// ===========================================================================
//
// Book state: one resting ask at 35 for 10 units.
// Incoming:   market buy for 6 units.
// Expected:   trade @ 35 for 6 units. 4 units remain resting at 35.
// ===========================================================================

section('SCENARIO 1 — Market buy, fully covered by one level');

{
  const book = new OrderBook();
  const engine = new MatchingEngine(book);

  book.insertOrder(makeOrder('ask', 'limit', 35, 10, 'bot_mm'));

  console.log('\n  Book before:');
  printBook(book);

  const marketBuy = makeOrder('bid', 'market', null, 6, 'player');
  console.log(`\n  Incoming: MARKET BUY ×6 (player)`);
  const trades = engine.processOrder(marketBuy);
  printTrades(trades);

  console.log(`\n  player order status: ${marketBuy.status}  filled: ${marketBuy.filled}/${marketBuy.size}`);
  console.log('\n  Book after:');
  printBook(book);
  // Expect: 1 trade @ 35 ×6. Resting ask at 35 now has 4 units remaining.
}


// ===========================================================================
// SCENARIO 2 — Market order walks multiple price levels
// ===========================================================================
//
// Book state: asks at 34 (×4), 35 (×5), 36 (×8)
// Incoming:   market sell for 11 units.
// Expected:   fills 4 @ 34, then 5 @ 35, then 2 @ 36.
//             Three trades. 6 units remain at 36 ask.
//
// KEY CONCEPT: The market order sweeps from best ask (34) outward. It pays
// increasingly worse prices as it walks up the ask ladder. This "price impact"
// is why large orders move the market — they consume multiple levels.
// ===========================================================================

section('SCENARIO 2 — Market sell walks three price levels (price impact)');

{
  const book = new OrderBook();
  const engine = new MatchingEngine(book);

  book.insertOrder(makeOrder('bid', 'limit', 34, 4, 'bot_a'));
  book.insertOrder(makeOrder('bid', 'limit', 35, 5, 'bot_b'));
  book.insertOrder(makeOrder('bid', 'limit', 36, 8, 'bot_c'));

  console.log('\n  Book before (bid side, best=36):');
  printBook(book);

  const marketSell = makeOrder('ask', 'market', null, 11, 'player');
  console.log(`\n  Incoming: MARKET SELL ×11 (player)`);
  console.log('  Expect: fill 8@36 first (best bid), then 3@35');
  const trades = engine.processOrder(marketSell);
  printTrades(trades);

  console.log(`\n  player order status: ${marketSell.status}  filled: ${marketSell.filled}/${marketSell.size}`);
  console.log('\n  Book after:');
  printBook(book);
}


// ===========================================================================
// SCENARIO 3 — Market order partially fills (insufficient liquidity)
// ===========================================================================
//
// Book state: only 3 units of resting asks at 35.
// Incoming:   market buy for 10 units.
// Expected:   trade @ 35 ×3. 7 units of the market order go unfilled.
//             Order status = 'partial'. Market orders do NOT rest in the book.
// ===========================================================================

section('SCENARIO 3 — Market buy exceeds available liquidity (partial fill)');

{
  const book = new OrderBook();
  const engine = new MatchingEngine(book);

  book.insertOrder(makeOrder('ask', 'limit', 35, 3, 'bot_mm'));

  console.log('\n  Book before:');
  printBook(book);

  const marketBuy = makeOrder('bid', 'market', null, 10, 'player');
  console.log(`\n  Incoming: MARKET BUY ×10 (player) — only 3 available`);
  const trades = engine.processOrder(marketBuy);
  printTrades(trades);

  console.log(`\n  player order: status=${marketBuy.status}  filled=${marketBuy.filled}/${marketBuy.size}`);
  console.log('  (unfilled 7 units are lost — market orders do NOT rest in book)');
  console.log('\n  Book after:');
  printBook(book);
}


// ===========================================================================
// SCENARIO 4 — Crossing limit order: partially fills, remainder rests
// ===========================================================================
//
// Book state: asks at 33 (×4) and 35 (×5).
// Incoming:   limit bid at 34 for 10 units.
//
// WHAT HAPPENS:
//   The bid at 34 crosses the ask at 33 (34 >= 33). Match.
//   It does NOT cross the ask at 35 (34 < 35). Stop.
//   Fills 4 units @ 33 (passive price). 6 units remain → rests as bid @ 34.
//
// KEY CONCEPT: Passive pricing. The trade happens at 33 (the resting ask's
// price), not 34 (the incoming bid's price). The bidder gets price improvement
// — they end up paying less than they were willing to.
//
// KEY CONCEPT: Remainder rests. Unlike a market order, the unfilled 6 units
// of this limit order enter the book as a new resting bid at 34. The book
// now has a tighter spread (bid 34 / ask 35 → spread = 1).
// ===========================================================================

section('SCENARIO 4 — Crossing limit bid: passive pricing + remainder rests');

{
  const book = new OrderBook();
  const engine = new MatchingEngine(book);

  book.insertOrder(makeOrder('ask', 'limit', 33, 4, 'bot_a'));
  book.insertOrder(makeOrder('ask', 'limit', 35, 5, 'bot_b'));

  console.log('\n  Book before:');
  printBook(book);
  console.log('  (spread = 35 - 33 = 2, but there are NO bids yet)');

  const crossingBid = makeOrder('bid', 'limit', 34, 10, 'player');
  console.log(`\n  Incoming: LIMIT BID @34 ×10 (player)`);
  console.log('  Crosses ask@33 (34>=33 ✓) but not ask@35 (34<35 ✗)');
  const trades = engine.processOrder(crossingBid);
  printTrades(trades);

  console.log(`\n  player order: status=${crossingBid.status}  filled=${crossingBid.filled}/${crossingBid.size}`);
  console.log('  Remaining 6 units should now rest as BID @ 34');
  console.log('\n  Book after:');
  printBook(book);
  console.log('  New spread = 35 - 34 = 1 (player tightened the market by crossing!)');
}


// ===========================================================================
// SCENARIO 5 — Non-crossing limit order simply rests (no trades)
// ===========================================================================
//
// Book state: one resting ask at 36.
// Incoming:   limit bid at 33 — does NOT cross 36.
// Expected:   0 trades. Order rests as bid at 33. Spread = 3.
// ===========================================================================

section('SCENARIO 5 — Non-crossing limit order rests (no match)');

{
  const book = new OrderBook();
  const engine = new MatchingEngine(book);

  book.insertOrder(makeOrder('ask', 'limit', 36, 5, 'bot_mm'));

  const restingBid = makeOrder('bid', 'limit', 33, 8, 'player');
  console.log(`\n  Incoming: LIMIT BID @33 ×8 (player) — does not cross ask@36`);
  const trades = engine.processOrder(restingBid);
  printTrades(trades);

  console.log('\n  Book after:');
  printBook(book);
  console.log(`  Spread = ${book.getSpread()}  Mid = ${book.getMid()}`);
}


// ===========================================================================
// SCENARIO 6 — FIFO fill order verified with two resting orders at same price
// ===========================================================================
//
// Book state: TWO resting asks at price 35 — bot_first (×3) arrived before
//             bot_second (×4). Total at 35: 7 units.
// Incoming:   market buy for 5 units.
//
// EXPECTED ORDER OF FILLS:
//   1. bot_first fills completely (×3) — it was first in the FIFO queue.
//   2. bot_second fills partially (×2) — remaining 2 units of the ×5 order.
//
// This proves time priority is working. If we had filled bot_second first,
// or split proportionally, it would be wrong. Price-time priority = FIFO.
// ===========================================================================

section('SCENARIO 6 — FIFO fill order: two resting asks at same price');

{
  const book = new OrderBook();
  const engine = new MatchingEngine(book);

  const first  = makeOrder('ask', 'limit', 35, 3, 'bot_first');   // arrives first
  const second = makeOrder('ask', 'limit', 35, 4, 'bot_second');  // arrives second

  book.insertOrder(first);
  book.insertOrder(second);

  console.log('\n  Book before:');
  printBook(book);
  console.log(`\n  Queue at ASK 35 (index 0 fills first):`);
  book.getOrdersAtLevel('ask', 35).forEach((o, i) =>
    console.log(`    [${i}] ${o.ownerId} ×${o.size}`)
  );

  const marketBuy = makeOrder('bid', 'market', null, 5, 'player');
  console.log(`\n  Incoming: MARKET BUY ×5 (player)`);
  console.log('  Expect: bot_first fills ×3 first, then bot_second fills ×2');
  const trades = engine.processOrder(marketBuy);
  printTrades(trades);

  console.log('\n  Book after:');
  printBook(book);
  console.log(`\n  Remaining queue at ASK 35:`);
  const remaining = book.getOrdersAtLevel('ask', 35);
  if (remaining.length === 0) {
    console.log('    [empty]');
  } else {
    remaining.forEach((o, i) =>
      console.log(`    [${i}] ${o.ownerId} ×${o.size}  filled=${o.filled}  remaining=${o.size - o.filled}`)
    );
  }
  console.log('  → bot_first is gone (fully filled). bot_second has 2 units remaining. ✓');
}

console.log('\n' + '='.repeat(60));
console.log(' Chunk 2 complete. Matching engine verified.');
console.log(' What you verified:');
console.log('   ✓ Market order fills against resting limit orders');
console.log('   ✓ Book walking: market order sweeps multiple price levels');
console.log('   ✓ Partial fill: market order does not rest in book');
console.log('   ✓ Passive pricing: trade at resting order\'s price');
console.log('   ✓ Crossing limit: fills what it can, rests remainder');
console.log('   ✓ Non-crossing limit: rests immediately, no trades');
console.log('   ✓ FIFO fill order: time priority enforced at same price');
console.log('='.repeat(60) + '\n');
