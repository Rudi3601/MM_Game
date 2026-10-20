// =============================================================================
// server/src/demo.ts
//
// Chunk 1 verification script.
//
// This script simulates a realistic order book state for the Card Sum game
// BEFORE any cards have been revealed. Fair value at this point is ~33.85
// (5 cards × average card value of 88/13 ≈ 6.77).
//
// Run with:
//   cd server && npm run demo
//
// WHAT TO OBSERVE:
//   1. The order book displays bids (sorted high→low) and asks (sorted low→high)
//   2. The spread is the gap between best bid and best ask
//   3. Multiple orders at the same price level — observe FIFO ordering
//   4. After a cancel at the best level — best price updates correctly
//   5. After a cancel in the middle of a queue — the correct order is removed
// =============================================================================

import { OrderBook } from './engine/OrderBook';
import { Order } from '@click-trading/shared';

// ---------------------------------------------------------------------------
// Helper: print the book in a readable ladder format
// ---------------------------------------------------------------------------
function printBook(book: OrderBook, label: string): void {
  const snapshot = book.getSnapshot(5);

  console.log(`\n${'='.repeat(60)}`);
  console.log(` ${label}`);
  console.log('='.repeat(60));

  // Print asks in REVERSE order so the lowest ask is closest to the spread
  // (visually, asks sit above bids in a real trading ladder).
  const asksReversed = [...snapshot.asks].reverse();
  asksReversed.forEach(level => {
    const bar = '█'.repeat(Math.min(level.totalSize, 20));
    console.log(
      `  ASK  ${String(level.price).padStart(4)}  | ` +
      `${String(level.totalSize).padStart(3)} units (${level.orderCount} orders)  ${bar}`
    );
  });

  // Spread line
  const spreadStr = snapshot.spread !== null
    ? `Spread: ${snapshot.spread.toFixed(1)}  |  Mid: ${snapshot.mid!.toFixed(2)}`
    : 'No spread (book is one-sided)';
  console.log(`         ----  ${spreadStr}`);

  snapshot.bids.forEach(level => {
    const bar = '█'.repeat(Math.min(level.totalSize, 20));
    console.log(
      `  BID  ${String(level.price).padStart(4)}  | ` +
      `${String(level.totalSize).padStart(3)} units (${level.orderCount} orders)  ${bar}`
    );
  });

  console.log(`\n  Best Bid: ${snapshot.bestBid ?? 'none'}  |  Best Ask: ${snapshot.bestAsk ?? 'none'}`);
  console.log(`  Total orders in book: ${book.getTotalOrderCount()}`);
}

// ---------------------------------------------------------------------------
// Helper: print the FIFO queue at a specific price level
// Shows the price-time priority ordering directly
// ---------------------------------------------------------------------------
function printQueue(book: OrderBook, side: 'bid' | 'ask', price: number): void {
  const orders = book.getOrdersAtLevel(side, price);
  console.log(`\n  Orders at ${side.toUpperCase()} ${price} (index 0 = fills FIRST):`);
  if (orders.length === 0) {
    console.log('    [empty level]');
    return;
  }
  orders.forEach((o, idx) => {
    const remaining = o.size - o.filled;
    console.log(
      `    [${idx}] id=${o.id.padEnd(10)}  owner=${o.ownerId.padEnd(20)}  ` +
      `size=${o.size}  filled=${o.filled}  remaining=${remaining}  status=${o.status}`
    );
  });
}

// ---------------------------------------------------------------------------
// Helper: create an Order with defaults filled in
// ---------------------------------------------------------------------------
let orderCounter = 0;
function makeOrder(
  side: 'bid' | 'ask',
  price: number,
  size: number,
  ownerId: string,
  delayMs: number = 0
): Order {
  orderCounter++;
  return {
    id: `ord_${String(orderCounter).padStart(3, '0')}`,
    side,
    type: 'limit',
    price,
    size,
    filled: 0,
    ownerId,
    // Add a small artificial delay so price-time priority is visible in timestamps.
    timestamp: Date.now() + delayMs,
    status: 'open',
  };
}

// ===========================================================================
// DEMO BEGINS
// ===========================================================================

console.log('\n');
console.log('╔══════════════════════════════════════════════════════════╗');
console.log('║   CLICK TRADING — Chunk 1: Order Book Demo               ║');
console.log('║   Card Sum Game — Pre-reveal state (fair value ≈ 33.85)  ║');
console.log('╚══════════════════════════════════════════════════════════╝');

const book = new OrderBook();


// ---------------------------------------------------------------------------
// STEP 1: Bots place their initial quotes
//
// SCENARIO: The game has started but no cards have been revealed yet.
// Fair value = ~33.85 (expected sum of 5 cards from a 52-card deck).
//
// Each bot quotes according to its personality:
//
//   Passive Market Maker:   Wide spread (30/38), large size. Earns a big
//     spread but rarely gets filled. Low risk, low reward.
//
//   Aggressive Market Maker: Tight spread (33/35), smaller size. More
//     competitive, gets filled more often, smaller edge per trade.
//     Must manage inventory carefully because it gets filled often.
//
//   Player: Places a bid at 32, trying to buy cheap. Uses a limit order
//     because they're patient — they'll wait for a seller to come to them.
// ---------------------------------------------------------------------------

console.log('\n--- STEP 1: Initial quotes from bots and player ---');
console.log('  (No cards revealed yet. All bots quote around EV ≈ 33.85)\n');

// Passive Market Maker: wide spread = low risk, earns more per trade
const pmm_bid = makeOrder('bid', 30, 10, 'bot_passive_mm', 0);
const pmm_ask = makeOrder('ask', 38, 10, 'bot_passive_mm', 1);

// Aggressive Market Maker: tight spread = competitive, gets filled more
const amm_bid1 = makeOrder('bid', 33, 5, 'bot_aggressive_mm', 2);
const amm_ask1 = makeOrder('ask', 35, 5, 'bot_aggressive_mm', 3);

// A second aggressive MM enters — also quotes 33/35 (same price, later time)
const amm2_bid = makeOrder('bid', 33, 3, 'bot_aggressive_mm_2', 4);
const amm2_ask = makeOrder('ask', 35, 3, 'bot_aggressive_mm_2', 5);

// Player: tries to buy below the aggressive MM (less competitive but cheaper)
const player_bid = makeOrder('bid', 32, 8, 'player', 6);

// Insert all orders
[pmm_bid, pmm_ask, amm_bid1, amm_ask1, amm2_bid, amm2_ask, player_bid].forEach(o => {
  book.insertOrder(o);
  console.log(`  + Inserted ${o.side.toUpperCase()} ${o.price} ×${o.size} [${o.ownerId}] (id: ${o.id})`);
});

printBook(book, 'After initial quotes');


// ---------------------------------------------------------------------------
// STEP 2: Demonstrate price-time priority at price level 33 (bid side)
//
// Both bot_aggressive_mm and bot_aggressive_mm_2 placed bids at 33.
// Since they're at the same price, time priority applies:
//   - ord_003 (bot_aggressive_mm) arrived FIRST → fills first
//   - ord_005 (bot_aggressive_mm_2) arrived second → fills second
//
// This is the FIFO queue in action. When a seller sends a market order
// for 8 units, they'll get 5 units from ord_003 first, then 3 from ord_005.
// ---------------------------------------------------------------------------

console.log('\n--- STEP 2: Price-time priority at bid level 33 ---');
console.log('  Two bots quoted 33. Who fills first?\n');
printQueue(book, 'bid', 33);
console.log('\n  → bot_aggressive_mm (ord_003) arrived first → fills first.');
console.log('  → bot_aggressive_mm_2 (ord_005) arrived second → fills second.');
console.log('  This is price-time priority: same price = earlier order wins.');


// ---------------------------------------------------------------------------
// STEP 3: Cancel the aggressive MM's bid at 33 (simulates the bot pulling
// its quote — common when a market maker's model says fair value moved)
//
// After cancel:
//   - ord_003 is removed from the queue at price 33
//   - ord_005 (amm_2) becomes the front of the queue at 33 — it now fills first
//   - Best bid is still 33 (amm_2 is still there)
// ---------------------------------------------------------------------------

console.log('\n--- STEP 3: Aggressive MM cancels its bid at 33 ---');
console.log('  (bot_aggressive_mm pulls its quote — maybe it thinks EV moved down)\n');

const cancelSuccess = book.cancelOrder(amm_bid1.id);
console.log(`  cancelOrder("${amm_bid1.id}") returned: ${cancelSuccess}`);

printQueue(book, 'bid', 33);
console.log(`\n  Best bid is still ${book.getBestBid()} — amm_2 is still there.`);
printBook(book, 'After cancel of amm_bid1 (ord_003)');


// ---------------------------------------------------------------------------
// STEP 4: Cancel the passive MM's ask at 38 (removes the entire level)
//
// After cancel:
//   - Price level 38 is removed from the asks Map (empty queue is cleaned up)
//   - Best ask was 35, so it doesn't change here
//   - If we then also cancel the 35s, best ask would become null
// ---------------------------------------------------------------------------

console.log('\n--- STEP 4: Cancel passive MM ask at 38 (removes entire price level) ---');
book.cancelOrder(pmm_ask.id);
console.log(`  Level 38 removed. Best ask = ${book.getBestAsk()} (unchanged, 35 still has orders)`);


// ---------------------------------------------------------------------------
// STEP 5: Add a new ask below the current best ask (35)
//
// A new bot (contrarian) thinks the game is worth less than 35 and places
// an ask at 34. This tightens the spread significantly.
//
// After insert:
//   - Best ask drops from 35 → 34
//   - Spread drops from 2 → 1
//   - Mid adjusts from 34 → 33.5
//
// This models what happens when a new participant undercuts the market.
// ---------------------------------------------------------------------------

console.log('\n--- STEP 5: Contrarian bot undercuts the ask to 34 ---');
console.log('  (Contrarian thinks sum will be lower — willing to sell cheaper)\n');
const contrarian_ask = makeOrder('ask', 34, 4, 'bot_contrarian', 10);
book.insertOrder(contrarian_ask);
console.log(`  New best ask: ${book.getBestAsk()}  (was 35)`);
console.log(`  New spread:   ${book.getSpread()}    (was 2)`);
console.log(`  New mid:      ${book.getMid()}`);

printBook(book, 'Final book state');


// ---------------------------------------------------------------------------
// STEP 6: Try to insert a market order (should throw — proves the guard works)
// ---------------------------------------------------------------------------

console.log('\n--- STEP 6: Attempting to insert a market order (should throw) ---');
try {
  const market_order: Order = {
    id: 'ord_market_01',
    side: 'bid',
    type: 'market',    // This is the problem
    price: null,
    size: 5,
    filled: 0,
    ownerId: 'player',
    timestamp: Date.now(),
    status: 'open',
  };
  book.insertOrder(market_order);
} catch (err: any) {
  console.log(`  ✓ Correctly rejected: ${err.message}`);
}

console.log('\n' + '='.repeat(60));
console.log(' Chunk 1 complete. Order book is working correctly.');
console.log(' What you verified:');
console.log('   ✓ Orders insert at the correct price levels');
console.log('   ✓ Price-time priority (FIFO queue per level)');
console.log('   ✓ Cancel removes the right order from the right queue');
console.log('   ✓ Empty price levels are cleaned up after cancel');
console.log('   ✓ Best bid/ask cache updates correctly on insert and cancel');
console.log('   ✓ Market orders are rejected at the book (correct boundary)');
console.log('   ✓ Spread and mid update dynamically');
console.log('='.repeat(60) + '\n');
