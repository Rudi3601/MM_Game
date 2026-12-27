// =============================================================================
// server/src/demo_chunk4.ts
//
// Chunk 4 verification — the Card Sum game and its expected value.
//
// Run with:  cd server && npm run demo:chunk4
//
// SCENARIOS TESTED (all asserted):
//   1. The deck: 52 unique cards worth 364, and shuffling keeps them all
//   2. EV: fresh deck, and after revealing a King
//   3. EV is a martingale: on average, a reveal doesn't move it
//   4. A full round: phases, timer, fast-forward, no leaked cards
//   5. The whole engine: trade a round and settle at the true sum
// =============================================================================

import { strict as assert } from 'assert';
import { Card } from '@click-trading/shared';
import { createDeck, shuffle } from './game/deck';
import { CardGame } from './game/CardGame';
import { TARGETS } from './game/targets';
import { PositionTracker } from './engine/PositionTracker';

function section(title: string): void {
  console.log(`\n${'─'.repeat(60)}\n ${title}\n${'─'.repeat(60)}`);
}

function assertClose(actual: number, expected: number): void {
  assert.ok(Math.abs(actual - expected) < 1e-9, `expected ${expected}, got ${actual}`);
}

const deck = createDeck();
const expectedSum = TARGETS.sum.ev;
const name = (c: Card) => `${c.rank} of ${c.suit}`;
const card = (rank: Card['rank'], suit: Card['suit']) =>
  deck.find(c => c.rank === rank && c.suit === suit)!;

section('SCENARIO 1 — The deck');
{
  const total = deck.reduce((sum, c) => sum + c.value, 0);
  assert.equal(new Set(deck.map(name)).size, 52);
  assert.equal(total, 364);
  assert.deepEqual(shuffle(deck).map(name).sort(), deck.map(name).sort());
  console.log(`  52 unique cards, total ${total}, average ${(total / 52).toFixed(4)}`);
}

section('SCENARIO 2 — Reveal a King from a fresh deck');
{
  const before = expectedSum([]);
  const after = expectedSum([card('K', 'spades')]);
  assertClose(before, 5 * 364 / 52);
  assertClose(after, 13 + 4 * 351 / 51);
  console.log(`  Each hidden card: ${(364 / 52).toFixed(2)} → ${(351 / 51).toFixed(2)}  (down)`);
  console.log(`  Expected sum:     ${before.toFixed(2)} → ${after.toFixed(2)}  (up)`);
}

section('SCENARIO 3 — On average, a reveal does not move the EV');
{
  // Try every possible next card and average the EVs that would result.
  const revealed = [card('K', 'spades'), card('3', 'hearts')];
  const now = expectedSum(revealed);
  const unseen = deck.filter(c => !revealed.includes(c));
  const nextEVs = unseen.map(c => expectedSum([...revealed, c]));
  const average = nextEVs.reduce((a, b) => a + b, 0) / nextEVs.length;
  assertClose(average, now);
  console.log(`  EV now: ${now.toFixed(4)}   average EV after the next card: ${average.toFixed(4)}`);
  console.log(`  But any one card can move it: ${Math.min(...nextEVs).toFixed(2)} to ${Math.max(...nextEVs).toFixed(2)}`);
}

// A fixed deal, so the rounds below are the same every time. True sum = 32.
const deal = [
  card('K', 'spades'), card('3', 'hearts'), card('7', 'clubs'),
  card('A', 'diamonds'), card('8', 'spades'),
];

section('SCENARIO 4 — A full round');
{
  const game = new CardGame(deal);
  game.tick();        // no effect: the game hasn't started
  game.fastForward(); // no effect either
  assert.equal(game.getState().phase, 'waiting');

  game.start();
  assert.throws(() => game.start());

  for (let shown = 0; shown < 5; shown++) {
    let state = game.getState();
    assert.equal(state.phase, 'trading');
    assert.equal(state.timerSeconds, 30);
    assert.equal(state.trueValue, null);
    assert.deepEqual(state.revealedCards, deal.slice(0, shown));
    assert.equal(state.hiddenCount, 5 - shown);
    console.log(`  Trading with ${shown} shown   EV=${state.currentEV.toFixed(2)}`);

    // Let the first window run out; fast-forward the others.
    if (shown === 0) {
      for (let i = 0; i < 29; i++) game.tick();
      assert.equal(game.getState().phase, 'trading');
      game.tick();
    } else {
      game.tick();
      game.fastForward();
    }

    state = game.getState();
    assert.equal(state.phase, 'revealing');
    assert.equal(state.timerSeconds, 3);
    assert.equal(state.trueValue, null);
    console.log(`    revealed: ${name(deal[shown])}`);
    for (let i = 0; i < 3; i++) game.tick();
  }

  const end = game.getState();
  assert.equal(end.phase, 'settlement');
  assert.equal(end.trueValue, 32);
  assertClose(end.currentEV, 32);
  game.fastForward(); // settlement is final
  assert.equal(game.getState().phase, 'settlement');
  console.log(`  Settlement: true sum = ${end.trueValue}`);
}

section('SCENARIO 5 — A stale quote, settled at the true sum');
{
  const game = new CardGame(deal);
  const tracker = new PositionTracker();
  game.start();

  // The maker quotes an ask at 36, above the opening EV of 35. The King is
  // revealed, EV jumps to 40.53, and the taker lifts the ask before it moves.
  game.fastForward();
  game.fastForward();
  const ev = game.getState().currentEV;
  tracker.applyTrade({
    id: 'trd_demo', price: 36, size: 5, timestamp: 0,
    aggressorOrderId: 'a', aggressorId: 'taker', aggressorSide: 'bid',
    passiveOrderId: 'p', passiveId: 'maker',
  });
  const expected = tracker.getSnapshot('maker', ev).totalPnL;
  assertClose(expected, 5 * (36 - ev));
  console.log(`  Maker sells 5 @ 36 when EV is ${ev.toFixed(2)}: expected PnL ${expected.toFixed(2)}`);

  while (game.getState().phase !== 'settlement') game.fastForward();
  const final = tracker.getSnapshot('maker', game.getState().trueValue!).totalPnL;
  assert.equal(final, 20);
  console.log(`  Low cards follow, the sum is 32: actual PnL +${final.toFixed(2)}`);
  console.log('  A bad trade that made money. Judge trades by EV, not by outcome.');
}

console.log(`\n${'='.repeat(60)}\n Chunk 4 complete. All assertions passed.\n${'='.repeat(60)}`);
