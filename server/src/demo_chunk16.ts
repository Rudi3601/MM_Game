// =============================================================================
// server/src/demo_chunk16.ts
//
// Chunk 16 verification — five targets, each with its own price step.
//
// Run with:  cd server && npm run demo:chunk16
//
// SCENARIOS TESTED (all asserted):
//   1. Opening EVs, checked against all 2,598,960 hands
//   2. EVs after each reveal, checked by listing every way the game could end
//   3. A game ends as soon as its result is certain
//   4. Prices: limits, steps, and what a point of PnL is worth
//   5. 200 games per target against the bots: similar edge, similar swings
//   6. Every target is saved correctly
// =============================================================================

import { strict as assert } from 'assert';
import { Card, ServerMessage, TargetId } from '@click-trading/shared';
import { computeQuotes } from './bots/MarketMakerBot';
import { createBots } from './bots/roster';
import { CardGame } from './game/CardGame';
import { createDeck, shuffle } from './game/deck';
import { CARDS_PER_GAME, randomTarget, TARGETS } from './game/targets';
import { GameSession } from './server/GameSession';
import { as, ASHA, botGame, openDatabase, saveAs } from './TestDatabase';
import { PLAYER_ID, TestClient } from './TestClient';

function section(title: string): void {
  console.log(`\n${'─'.repeat(60)}\n ${title}\n${'─'.repeat(60)}`);
}
function assertClose(actual: number, expected: number): void {
  const allowed = 1e-9 * Math.max(1, Math.abs(expected));
  assert.ok(Math.abs(actual - expected) <= allowed, `expected ${expected}, got ${actual}`);
}
const number = (x: number, digits = 2) =>
  x.toLocaleString('en', { minimumFractionDigits: digits, maximumFractionDigits: digits });
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

const all = Object.values(TARGETS);
const deck = createDeck();
const card = (rank: Card['rank'], suit: Card['suit'] = 'spades') =>
  deck.find(c => c.rank === rank && c.suit === suit)!;

/** Calls `use` with every way to complete a hand. Slow but obviously right. */
function everyHand(shown: Card[], use: (hand: Card[]) => void): void {
  const unseen = deck.filter(c => !shown.includes(c));
  const hand = [...shown];
  const add = (from: number) => {
    if (hand.length === CARDS_PER_GAME) return use(hand);
    for (let i = from; i < unseen.length; i++) {
      hand.push(unseen[i]);
      add(i + 1);
      hand.pop();
    }
  };
  add(0);
}

section('SCENARIO 1 — Before any card is shown');
{
  const totals = all.map(() => ({ sum: 0, squares: 0, low: Infinity, high: -Infinity }));
  let hands = 0;
  everyHand([], hand => {
    hands++;
    for (let i = 0; i < all.length; i++) {
      const x = all[i].value(hand);
      const t = totals[i];
      t.sum += x;
      t.squares += x * x;
      if (x < t.low) t.low = x;
      if (x > t.high) t.high = x;
    }
  });
  assert.equal(hands, 2_598_960);
  console.log(`  ${''.padEnd(16)}${'results'.padStart(14)}${'EV'.padStart(12)}${'step'.padStart(8)}   typical move`);
  all.forEach(({ contract: c, ev }, i) => {
    const { sum: total, squares, low, high } = totals[i];
    const mean = total / hands;
    const swing = Math.sqrt(squares / hands - mean ** 2);
    assertClose(ev([]), mean);
    // Every possible result fits between the lowest and highest price...
    assert.ok(c.minPrice * c.step <= low && low < (c.minPrice + 1) * c.step);
    assert.ok(c.maxPrice * c.step >= high && high > (c.maxPrice - 1) * c.step);
    // ...and each target moves a similar number of steps.
    assert.ok(swing / c.step > 6.5 && swing / c.step < 10.5);
    console.log(`  ${c.name.padEnd(16)}${`${number(low, 0)} to ${number(high, 0)}`.padStart(14)}`
      + `${number(mean).padStart(12)}${number(c.step, Number.isInteger(c.step) ? 0 : 2).padStart(8)}`
      + `   ${(swing / c.step).toFixed(1)} steps`);
  });
  console.log('\n  Five average cards of 7 would give a max of 7 and a product of 16,807.');
  console.log('  Neither is the EV: that shortcut works only for totals.');
}

section('SCENARIO 2 — After each reveal');
{
  let checked = 0;
  // One full listing after one card (249,900 hands), more after two or more.
  for (const [shownCount, repeats] of [[1, 2], [2, 20], [3, 100], [4, 200]]) {
    for (let r = 0; r < repeats; r++) {
      const shown = shuffle(deck).slice(0, shownCount);
      const totals = all.map(() => 0);
      const [low, high] = [all.map(() => Infinity), all.map(() => -Infinity)];
      let hands = 0;
      everyHand(shown, hand => {
        hands++;
        all.forEach((t, i) => {
          const x = t.value(hand);
          totals[i] += x;
          low[i] = Math.min(low[i], x);
          high[i] = Math.max(high[i], x);
        });
      });
      all.forEach((t, i) => {
        assertClose(t.ev(shown), totals[i] / hands);
        assert.equal(t.isDecided(shown), low[i] === high[i], `${t.contract.id} decided?`);
        checked++;
      });
    }
  }
  console.log(`  ${number(checked, 0)} EVs match, and so does whether the result is certain yet`);

  // Martingale: on average the next card doesn't move the EV.
  for (const t of all) {
    const shown = [card('9'), card('4', 'hearts')];
    const unseen = deck.filter(c => !shown.includes(c));
    assertClose(sum(unseen.map(c => t.ev([...shown, c]))) / unseen.length, t.ev(shown));
  }
  console.log('  On average, a reveal moves none of the five');

  const show = (id: TargetId, shown: Card[]) => number(TARGETS[id].ev(shown));
  console.log(`\n  A red 10 comes first:  ${all.map(t => `${t.contract.name} ${show(t.contract.id, [card('10', 'hearts')])}`).join(',  ')}`);
}

section('SCENARIO 3 — Ending early');
{
  /** Play a deal through. Returns the number of trading windows and the end state. */
  function play(id: TargetId, ranks: Card['rank'][]) {
    const game = new CardGame(ranks.map((r, i) => card(r, i % 2 ? 'hearts' : 'spades')), TARGETS[id]);
    game.start();
    let windows = 0;
    while (game.getState().phase !== 'settlement') {
      const { phase, trueValue, revealedCards } = game.getState();
      assert.equal(trueValue, null);
      assert.equal(game.getEVHistory(), null);
      if (phase === 'trading') assert.equal(revealedCards.length, windows++);
      game.fastForward();
    }
    const { trueValue, revealedCards, hiddenCount } = game.getState();
    assert.equal(revealedCards.length, 5); // the rest are turned up
    assert.equal(hiddenCount, 0);
    assert.equal(game.getEVHistory()!.length, windows);
    console.log(`  ${TARGETS[id].contract.name.padEnd(16)} ${ranks.join(' ').padEnd(12)} ${windows} trading window${windows === 1 ? '' : 's'}, settles at ${trueValue}`);
    return [windows, trueValue];
  }
  assert.deepEqual(play('max', ['K', '3', '7', 'A', '8']), [1, 13]);
  assert.deepEqual(play('max', ['Q', '3', '7', 'A', '8']), [5, 12]); // a King could still come
  assert.deepEqual(play('range', ['K', '3', '7', 'A', '8']), [4, 12]); // needs the King and the Ace
  assert.deepEqual(play('range', ['5', '3', '7', '6', '8']), [5, 5]);
  assert.deepEqual(play('sum', ['K', '3', '7', 'A', '8']), [5, 32]);
  assert.deepEqual(play('red_minus_black', ['K', '3', '7', 'A', '8']), [5, -24]);
  assert.deepEqual(play('product', ['K', '3', '7', 'A', '8']), [5, 2184]);
}

section('SCENARIO 4 — Prices');
{
  const last = <T extends ServerMessage['type']>(c: TestClient, type: T) =>
    c.received.filter(m => m.type === type).pop() as Extract<ServerMessage, { type: T }>;

  // Red minus black goes below zero. One step is 2, so an odd result is half a step.
  const c = TestClient.solo([], () => new CardGame(
    [card('A', 'hearts'), card('4', 'hearts'), card('9'), card('2'), card('3')], TARGETS.red_minus_black));
  c.session.startGame();
  c.session.addPlayer('ben', () => {});
  c.session.placeOrder('ben', { side: 'ask', orderType: 'limit', price: -3, size: 10 });
  c.market('bid', 10);
  while (c.phase !== 'settlement') c.session.fastForward();
  assert.equal(last(c, 'GameStateUpdate').trueValue, -9);
  assert.equal(c.totalPnL, -15); // bought at -6, worth -9: 1.5 steps × 10
  assert.equal(c.session.getFinalPnL('ben'), 15);
  console.log('  Red minus black: buy 10 at -6, settle at -9 → 1.5 steps of 2 → PnL -15');

  for (const t of all) {
    const { minPrice, maxPrice, step, name } = t.contract;
    const table = TestClient.solo([], () => new CardGame(undefined, t));
    table.session.startGame();
    for (const price of [minPrice - 1, maxPrice + 1]) {
      table.limit('bid', price, 1);
      assert.equal(last(table, 'Rejected').reason, `Price must be from ${minPrice * step} to ${maxPrice * step}`);
    }
    assert.equal(table.orderIds.size, 0);
    table.limit('bid', minPrice, 1);
    table.limit('ask', maxPrice, 1);
    assert.equal(table.orderIds.size, 2);
    console.log(`  ${name.padEnd(16)} ${number(minPrice * step, 0)} to ${number(maxPrice * step, 0)}`);
  }

  // However lopsided its position, a maker's quotes stay possible and in order.
  const config = { halfSpread: 0.5, skewPerUnit: 0.3, quoteSize: 3, maxPosition: 10, levels: 3 };
  for (const { contract } of all) {
    for (let ev = contract.minPrice; ev <= contract.maxPrice; ev += 0.25) {
      for (let position = -10; position <= 10; position++) {
        const quotes = computeQuotes(ev, position, config, contract);
        const bids = quotes.filter(q => q.side === 'bid').map(q => q.price);
        const asks = quotes.filter(q => q.side === 'ask').map(q => q.price);
        assert.ok(quotes.every(q => q.price >= contract.minPrice && q.price <= contract.maxPrice));
        assert.ok(Math.max(...bids) < Math.min(...asks));
        assert.ok(position === 10 || bids.length > 0);
        assert.ok(position === -10 || asks.length > 0);
      }
    }
  }
  console.log('  Bots never quote outside these, or cross their own quotes');
}

section('SCENARIO 5 — 200 games per target against the bots');
{
  const GAMES = 200;
  console.log(`  ${''.padEnd(16)}trades   bot_mm edge   its luck swing   ended early`);
  const swings: number[] = [];
  for (const t of all) {
    const { minPrice, maxPrice, name } = t.contract;
    const maker: { edge: number; luck: number }[] = [];
    let trades = 0;
    let early = 0;
    for (let g = 0; g < GAMES; g++) {
      const session = new GameSession(() => new CardGame(undefined, t), createBots());
      session.startGame();
      while (session.inProgress) session.tick();
      const { trades: fills, evs } = session.getSettledGame()!;
      assert.ok(fills.every(f => f.price >= minPrice && f.price <= maxPrice && Number.isInteger(f.price)));
      assertClose(sum(createBots().map(b => session.getFinalPnL(b.id)!)), 0);
      trades += fills.length;
      if (evs.length < 5) early++;
      let [edge, pnl] = [0, session.getFinalPnL('bot_mm')!];
      for (const f of fills) {
        const signed = f.aggressorSide === 'bid' ? f.size : -f.size;
        if (f.aggressorId === 'bot_mm') edge += signed * (evs[f.cardsShown] - f.price);
        if (f.passiveId === 'bot_mm') edge -= signed * (evs[f.cardsShown] - f.price);
      }
      maker.push({ edge, luck: pnl - edge });
    }
    const edge = sum(maker.map(m => m.edge)) / GAMES;
    const swing = Math.sqrt(sum(maker.map(m => m.luck ** 2)) / GAMES);
    swings.push(swing);
    assert.ok(edge > 0);
    assert.equal(early > 0, t === TARGETS.max || t === TARGETS.range);
    console.log(`  ${name.padEnd(16)}${(trades / GAMES).toFixed(0).padStart(6)}${`+${edge.toFixed(0)}`.padStart(14)}`
      + `${`±${swing.toFixed(0)}`.padStart(17)}${`${(100 * early / GAMES).toFixed(0)}%`.padStart(14)}`);
  }
  assert.ok(Math.max(...swings) < 2 * Math.min(...swings), 'one target would dwarf another');

  // A room picks its target at random, each equally likely.
  const counts = new Map<TargetId, number>();
  for (let i = 0; i < 10_000; i++) {
    const { id } = randomTarget().contract;
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  assert.ok(all.every(t => Math.abs(counts.get(t.contract.id)! - 2000) < 250));
}

async function testSaving(): Promise<void> {
  section('SCENARIO 6 — Saving');
  const db = await openDatabase();
  const games = all.flatMap(target => [1, 2, 3].map(() => botGame({ quick: false, target })));
  for (const g of games) await saveAs(db, 'service_role', g);
  const { rows } = await db.query<{ target: string; value: number; games: number }>(`
    select target, count(*)::int as games, max(true_value * step) as value
    from public.games group by target`);
  assert.equal(rows.length, 5);
  for (const r of rows) {
    const same = games.filter(g => g.target === r.target);
    assert.equal(r.games, 3);
    assertClose(r.value, Math.max(...same.map(g => TARGETS[g.target].value(g.cards))));
  }
  await db.query(`select set_config('request.jwt.claims', $1, false)`, [JSON.stringify({ sub: ASHA })]);
  const mine = await as(db, 'authenticated', () =>
    db.query<{ p: { games: number; pnl: number; opponents: { pnl: number }[] } }>('select public.my_profile() as p'));
  const { p } = mine.rows[0];
  const expected = sum(games.map(g => g.traders.find(t => t.trader === 'player_1')!.pnl));
  assert.equal(p.games, 15);
  assert.ok(Math.abs(p.pnl - expected) < 1e-6);
  assert.ok(Math.abs(sum(p.opponents.map(o => o.pnl)) - expected) < 1e-6);
  await db.close();
  console.log('  3 games of each target saved, and the player\'s record adds up across them');
}

testSaving().then(
  () => console.log(`\n${'='.repeat(60)}\n Chunk 16 complete. All assertions passed.\n${'='.repeat(60)}`),
  err => { console.error(err); process.exit(1); },
);
