// =============================================================================
// server/src/demo_chunk17.ts
//
// Chunk 17 verification — sessions of five rounds.
//
// Run with:  cd server && npm run demo:chunk17
//
// SCENARIOS TESTED (all asserted):
//   1. A whole session on the clock: rounds, breaks and the running score
//   2. The host skips a break, and nobody skips one by accident
//   3. Friends arrive late, drop out and come back
//   4. Everyone leaves during a break
//   5. A round that saves slowly, or not at all
//   6. 200 sessions: why five rounds say more about skill than one
// =============================================================================

import { strict as assert } from 'assert';
import { RoundResult, ServerMessage, Side } from '@click-trading/shared';
import { createBots } from './bots/roster';
import { CardGame } from './game/CardGame';
import { TARGETS } from './game/targets';
import { GameSession } from './server/GameSession';
import { buildRecord, GameRecord } from './server/records';
import { BREAK_SECONDS, dealSession, Member, Room } from './server/Room';
import { EMPTY_ROOM_SECONDS, RoomManager } from './server/RoomManager';
import { ASHA } from './TestDatabase';

type Msg<T extends ServerMessage['type']> = Extract<ServerMessage, { type: T }>;

function section(title: string): void {
  console.log(`\n${'─'.repeat(60)}\n ${title}\n${'─'.repeat(60)}`);
}
function assertClose(actual: number, expected: number): void {
  assert.ok(Math.abs(actual - expected) < 1e-6, `expected ${expected}, got ${actual}`);
}
function refused(action: () => unknown, reason: string): void {
  assert.throws(action, (err: Error) => err.message === reason);
  console.log(`  refused: ${reason}`);
}
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const signed = (x: number) => (x > 0 ? '+' : '') + x.toFixed(2);
const settledSaves = () => new Promise(r => setTimeout(r, 5));

/** One browser tab, without the network. */
class Tab {
  received: ServerMessage[] = [];
  readonly member: Member;
  private readonly connection = {
    send: (m: ServerMessage) => { this.received.push(structuredClone(m)); }, close: () => {},
  };
  constructor(readonly room: Room, name: string, seatToken: string | null = null, userId: string | null = null) {
    this.member = room.join(name, { seatToken, userId }, this.connection);
  }
  last<T extends ServerMessage['type']>(type: T): Msg<T> {
    return this.received.filter(m => m.type === type).pop() as Msg<T>;
  }
  get session() { return this.last('SessionUpdate'); }
  get game() { return this.last('GameStateUpdate'); }
  get results(): RoundResult[] { return this.last('MyResults').results; }
  player = (name: string) => this.last('RoomState').players.find(p => p.name === name)!;
  send = (msg: Parameters<Room['handle']>[1]) => this.room.handle(this.member, msg);
  start = () => this.send({ type: 'StartGame' });
  market = (side: Side, size: number) =>
    this.send({ type: 'PlaceOrder', side, orderType: 'market', price: null, size });
  drop = () => this.room.disconnect(this.member, this.connection);
  /** The host skips ahead until the round settles. */
  finishRound = () => { while (this.room.roundInProgress) this.send({ type: 'FastForward' }); };
}

function testWholeSession(): void {
  section('SCENARIO 1 — A whole session on the clock');
  const firsts = new Map<string, number>();
  for (let i = 0; i < 5000; i++) {
    const ids = dealSession().map(g => g.getState().contract.id);
    assert.deepEqual([...ids].sort(), Object.keys(TARGETS).sort()); // each target once
    firsts.set(ids[0], (firsts.get(ids[0]) ?? 0) + 1);
  }
  assert.ok([...firsts.values()].every(n => Math.abs(n - 1000) < 150)); // in a random order

  // Keep hold of the rounds, to look for hidden cards in what the player was sent.
  let rounds: CardGame[] = [];
  const room = new Room('CLOCKS', true, null, () => (rounds = dealSession()));
  const asha = new Tab(room, 'Asha');
  assert.deepEqual([asha.session.round, asha.session.rounds, asha.session.next], [1, 5, null]);
  assert.equal(asha.results.length, 0);
  asha.start();

  let seconds = 0;
  for (let round = 1; round <= 5; round++) {
    const { contract } = rounds[round - 1].getState();
    assert.equal(asha.session.round, round);
    assert.equal(asha.session.next, null);
    assert.equal(asha.game.contract.id, contract.id);
    assert.equal(asha.game.phase, 'trading');
    assert.equal(asha.last('PositionUpdate').position, 0); // every round starts flat
    asha.market(round % 2 ? 'bid' : 'ask', 5);
    assert.equal(Math.abs(asha.last('PositionUpdate').position), 5);
    const from = seconds;
    while (room.roundInProgress) { room.tick(); seconds++; }
    const played = seconds - from;

    const total = sum(asha.results.map(r => r.pnl));
    const result = asha.results[round - 1];
    assert.equal(asha.results.length, round);
    assert.deepEqual([result.round, result.target], [round, contract.name]);
    assertClose(result.pnl, asha.last('PositionUpdate').totalPnL!);
    assertClose(asha.player('Asha').finalPnL!, result.pnl);
    assertClose(asha.player('Asha').sessionPnL!, total);
    console.log(`  Round ${round}  ${contract.name.padEnd(16)}${`${played}s`.padStart(5)}`
      + `   PnL ${signed(result.pnl).padStart(8)}   session ${signed(total).padStart(8)}`);

    if (round === 5) break;
    // The break: the old result stays on show, and the next target is announced.
    assert.equal(asha.game.phase, 'settlement');
    assert.equal(asha.session.round, round);
    assert.deepEqual(asha.session.next!.contract, rounds[round].getState().contract);
    asha.market('bid', 1);
    assert.equal(asha.last('Rejected').reason, 'Trading is closed');
    for (let left = BREAK_SECONDS; left > 0; left--) {
      assert.equal(asha.session.next!.startsIn, left);
      room.tick();
      seconds++;
    }
  }
  console.log(`  From start to finish: ${Math.floor(seconds / 60)} min ${seconds % 60}s`);
  assert.ok(seconds <= 5 * 165 + 4 * BREAK_SECONDS);

  // It is over: the clock does nothing more, and the final score stays up.
  const before = asha.received.length;
  for (let s = 0; s < 100; s++) room.tick();
  assert.equal(asha.received.length, before);
  assert.deepEqual([asha.session.round, asha.session.next], [5, null]);

  // Nothing about a later round may be sent early, apart from its contract.
  let at = 0;
  for (const m of asha.received) {
    if (m.type === 'SessionUpdate') {
      at = m.round;
      if (m.next) assert.deepEqual(Object.keys(m.next).sort(), ['contract', 'startsIn']);
    }
    if (m.type !== 'GameStateUpdate') continue;
    const { revealedCards } = rounds[Math.max(at, 1) - 1].getState();
    assert.deepEqual(m.revealedCards, revealedCards.slice(0, m.revealedCards.length));
    if (m.phase !== 'settlement') assert.deepEqual([m.trueValue, m.evHistory], [null, null]);
  }
  console.log('  No card or EV was sent before its time');

  asha.start(); // another session, with a clean slate
  assert.deepEqual([asha.session.round, asha.results.length], [1, 0]);
  assert.equal(asha.player('Asha').sessionPnL, null);
}

function testSkipping(): void {
  section('SCENARIO 2 — Skipping a break');
  const room = new Room('SKIPPY', false);
  const asha = new Tab(room, 'Asha');
  const ben = new Tab(room, 'Ben');
  asha.start();
  refused(asha.start, 'A round is already in progress');
  asha.finishRound();

  // Clicking "Skip ahead" once too often must not skip the results as well.
  asha.send({ type: 'FastForward' });
  assert.equal(asha.session.next!.startsIn, BREAK_SECONDS);
  refused(ben.start, 'Only the host can do that');
  asha.send({ type: 'SetBots', enabled: false });
  asha.start();
  assert.deepEqual([asha.session.round, asha.session.next], [2, null]);
  assert.deepEqual(asha.last('OrderBookSnapshot').bids, []);
  assert.equal(asha.received.slice(-3).some(m => m.type === 'OrderBookDelta'), false);
  console.log('  The host turns the bots off, then starts round 2 early');
  for (let s = 0; s < 29; s++) room.tick();
  assert.deepEqual([asha.game.phase, asha.game.timerSeconds], ['trading', 1]); // a full window
}

function testPeople(): void {
  section('SCENARIO 3 — Arriving late, dropping out, coming back');
  const room = new Room('PEOPLE', false);
  const asha = new Tab(room, 'Asha');
  const ben = new Tab(room, 'Ben');
  asha.start();
  ben.market('bid', 3);
  const cara = new Tab(room, 'Cara');
  refused(() => cara.market('bid', 1), 'You are watching. You can trade from the next round');
  asha.finishRound();
  const benScore = asha.player('Ben').sessionPnL;
  assert.notEqual(benScore, null);
  assert.deepEqual([asha.player('Cara').sessionPnL, asha.player('Cara').roundsPlayed], [null, 0]);

  ben.drop(); // gone when round 2 starts
  refused(() => new Tab(room, 'Ben'), 'Someone in this room already has that name');
  asha.start();
  cara.market('bid', 1);
  assert.equal(cara.last('PositionUpdate').position, 1);
  assert.deepEqual([asha.player('Ben').playing, asha.player('Ben').sessionPnL], [false, benScore]);
  const benAgain = new Tab(room, 'Ben', ben.member.token);
  assert.equal(benAgain.results.length, 1); // his round 1 is still there
  refused(() => benAgain.market('bid', 1), 'You are watching. You can trade from the next round');
  asha.finishRound();
  assert.equal(asha.player('Ben').finalPnL, null);

  asha.start();
  benAgain.market('ask', 2);
  assert.equal(benAgain.last('PositionUpdate').position, -2);
  asha.finishRound();
  assert.deepEqual(benAgain.results.map(r => r.round), [1, 3]);
  for (const p of asha.last('RoomState').players) {
    console.log(`  ${p.name.padEnd(5)} played ${p.roundsPlayed} of ${asha.session.round}`);
  }
  assert.deepEqual(asha.last('RoomState').players.map(p => p.roundsPlayed), [3, 2, 2]);
  // Edge stays private: Asha never traded, so any other number is someone else's.
  assert.ok(asha.received.every(m => m.type !== 'MyResults' || m.results.every(r => r.edge === 0)));
}

function testEmptyRoom(): void {
  section('SCENARIO 4 — Everyone leaves during a break');
  const manager = new RoomManager();
  const room = manager.create(true);
  const asha = new Tab(room, 'Asha');
  asha.start();
  asha.finishRound();
  for (let s = 0; s < 5; s++) manager.tick();
  asha.drop();
  for (let s = 0; s < EMPTY_ROOM_SECONDS - 1; s++) manager.tick();
  const back = new Tab(room, 'Asha', asha.member.token);
  assert.equal(back.session.next!.startsIn, BREAK_SECONDS - 5);
  assert.equal(back.results.length, 1);
  console.log(`  Back after ${EMPTY_ROOM_SECONDS - 1}s: the break waited, with ${BREAK_SECONDS - 5}s to go`);
  back.drop();
  for (let s = 0; s < EMPTY_ROOM_SECONDS; s++) manager.tick();
  refused(() => manager.find(room.code), 'No room with that code');
}

async function testSaving(): Promise<void> {
  section('SCENARIO 5 — Slow and failed saves');
  const saves: { record: GameRecord; done: () => void; fail: () => void }[] = [];
  const room = new Room('SAVING', true, record => new Promise((resolve, reject) => {
    saves.push({ record, done: resolve, fail: () => reject(new Error('no database')) });
  }));
  const asha = new Tab(room, 'Asha', null, ASHA);
  asha.start();
  for (let round = 1; round <= 5; round++) {
    asha.finishRound();
    if (round < 5) asha.start();
  }
  const status = () => asha.results.map(r => r.record);
  assert.deepEqual(status(), Array(5).fill('saving'));
  const logged = console.error;
  console.error = () => {}; // failures are logged on purpose; keep this output tidy
  saves[3].done();
  saves[1].fail();
  await settledSaves();
  console.error = logged;
  assert.deepEqual(status(), ['saving', 'failed', 'saving', 'saved', 'saving']);
  console.log(`  ${status().join(', ')}`);
  assert.equal(new Set(saves.map(s => s.record.id)).size, 5);
  assert.equal(new Set(saves.map(s => s.record.target)).size, 5);

  asha.start(); // a new session: late news about the old one is dropped
  saves[0].done();
  await settledSaves();
  assert.equal(asha.results.length, 0);
}

function testSkill(): void {
  section('SCENARIO 6 — 200 sessions: what five rounds show');
  const SESSIONS = 200;
  const rounds: { edge: number; luck: number }[] = [];
  for (let s = 0; s < SESSIONS; s++) {
    for (const game of dealSession()) {
      const table = new GameSession(() => game, createBots());
      table.startGame();
      while (table.inProgress) table.tick();
      const info = { sessionId: '', round: 1, rounds: 5, solo: true, startedAt: new Date() };
      const { edge, pnl } = buildRecord(table.getSettledGame()!, [], info)
        .traders.find(t => t.trader === 'bot_mm')!;
      rounds.push({ edge, luck: pnl - edge });
    }
  }
  const sessions = Array.from({ length: SESSIONS }, (_, s) => {
    const five = rounds.slice(5 * s, 5 * s + 5);
    return { edge: sum(five.map(r => r.edge)), luck: sum(five.map(r => r.luck)) };
  });
  const report = (label: string, rows: { edge: number; luck: number }[]) => {
    const edge = sum(rows.map(r => r.edge)) / rows.length;
    const swing = Math.sqrt(sum(rows.map(r => r.luck ** 2)) / rows.length);
    const winning = rows.filter(r => r.edge + r.luck > 0).length / rows.length;
    console.log(`  ${label.padEnd(12)}edge ${signed(edge).padStart(8)}   luck ±${swing.toFixed(0).padEnd(4)}`
      + ` edge/luck ${(edge / swing).toFixed(1)}   made money ${(100 * winning).toFixed(0)}% of the time`);
    return edge / swing;
  };
  console.log('  bot_mm, the market maker:');
  const ratio = report('one round', rounds);
  const better = report('a session', sessions) / ratio;
  console.log(`  Five rounds separate skill from luck ${better.toFixed(1)}× better; theory says √5 = 2.2`);
  assert.ok(better > 1.7 && better < 2.8);
}

async function main(): Promise<void> {
  testWholeSession();
  testSkipping();
  testPeople();
  testEmptyRoom();
  await testSaving();
  testSkill();
}

main().then(
  () => console.log(`\n${'='.repeat(60)}\n Chunk 17 complete. All assertions passed.\n${'='.repeat(60)}`),
  err => { console.error(err); process.exit(1); },
);
