// =============================================================================
// server/src/demo_chunk18.ts
//
// Chunk 18 verification — sessions on the record, and the record by target.
//
// Run with:  cd server && npm run demo:chunk18
//
// Real rooms, saving to a real Postgres inside this process, as in Chunk 14.
//
// SCENARIOS TESTED (all asserted):
//   1. A full session: the record matches what the player saw
//   2. Six friends in one session, and whose counts as full
//   3. Leaving while behind: not a full session, but the loss is still there
//   4. Rounds that arrive twice, out of order, or never
//   5. The record by target
// =============================================================================

import { strict as assert } from 'assert';
import { PGlite } from '@electric-sql/pglite';
import { ServerMessage, Side } from '@click-trading/shared';
import { TARGETS } from './game/targets';
import { GameRecord } from './server/records';
import { Member, Room } from './server/Room';
import { ASHA, BEN, botSession, openDatabase, profileOf, saveAs } from './TestDatabase';

const [CARA, DEV, EVE, FAY, GUS] = [3, 4, 5, 6, 7].map(n => `${n}0000000-0000-4000-8000-000000000000`);

function section(title: string): void {
  console.log(`\n${'─'.repeat(60)}\n ${title}\n${'─'.repeat(60)}`);
}
function assertClose(actual: number, expected: number): void {
  assert.ok(Math.abs(actual - expected) < 1e-6, `expected ${expected}, got ${actual}`);
}
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const signed = (x: number) => (x > 0 ? '+' : '') + x.toFixed(2);

/** One browser tab, without the network. */
class Tab {
  received: ServerMessage[] = [];
  readonly member: Member;
  private readonly connection = {
    send: (m: ServerMessage) => { this.received.push(m); }, close: () => {},
  };
  constructor(readonly room: Room, name: string, userId: string | null, seatToken: string | null = null) {
    this.member = room.join(name, { seatToken, userId }, this.connection);
  }
  get results() { return this.member.results; }
  start = () => this.room.handle(this.member, { type: 'StartGame' });
  market = (side: Side, size: number) =>
    this.room.handle(this.member, { type: 'PlaceOrder', side, orderType: 'market', price: null, size });
  drop = () => this.room.disconnect(this.member, this.connection);
}
const playOut = (room: Room) => { while (room.roundInProgress) room.tick(); };

/** A room that saves to the database, and a way to wait until it has. */
function savingRoom(db: PGlite, solo: boolean) {
  const saves: Promise<unknown>[] = [];
  const records: GameRecord[] = [];
  const room = new Room('SAVING', solo, record => {
    records.push(record);
    const save = saveAs(db, 'service_role', record).then(() => {});
    saves.push(save);
    return save;
  });
  return { room, records, saved: () => Promise.all(saves) };
}

async function testFullSession(db: PGlite): Promise<void> {
  section('SCENARIO 1 — A full session');
  const { room, records, saved } = savingRoom(db, true);
  const asha = new Tab(room, 'Asha', ASHA);
  for (let round = 1; round <= 5; round++) {
    asha.start();
    asha.market(round % 2 ? 'bid' : 'ask', round);
    playOut(room);
  }
  await saved();
  assert.equal(new Set(records.map(r => r.sessionId)).size, 1);
  assert.deepEqual(records.map(r => [r.round, r.rounds]), [1, 2, 3, 4, 5].map(n => [n, 5]));
  // The session's id has no use in the browser, so it isn't sent.
  assert.equal(JSON.stringify(asha.received).includes(records[0].sessionId), false);

  const { sessions, rounds } = await profileOf(db, ASHA);
  assert.deepEqual([rounds, sessions.full, sessions.unfinished, sessions.history.length], [5, 1, 0, 1]);
  assertClose(sessions.pnl, sum(asha.results.map(r => r.pnl)));
  assertClose(sessions.edge, sum(asha.results.map(r => r.edge)));
  assert.equal(sessions.inProfit, sessions.pnl > 0 ? 1 : 0);
  assert.equal(sessions.history[0].units, 1 + 2 + 3 + 4 + 5);
  assert.equal(sessions.history[0].solo, true);
  assert.equal(Date.parse(sessions.history[0].settledAt), Date.parse(records[4].settledAt));
  console.log(`  On screen:  PnL ${signed(sum(asha.results.map(r => r.pnl)))}, edge ${signed(sum(asha.results.map(r => r.edge)))}`);
  console.log(`  On record:  PnL ${signed(sessions.pnl)}, edge ${signed(sessions.edge)}, as 1 full session`);

  asha.start(); // the next session is a separate one
  playOut(room);
  await saved();
  assert.notEqual(records[5].sessionId, records[0].sessionId);
  assert.equal(records[5].round, 1);
}

async function testWhoCounts(db: PGlite): Promise<void> {
  section('SCENARIO 2 — Six friends, one session');
  const { room, saved } = savingRoom(db, false);
  const ben = new Tab(room, 'Ben', BEN);
  let cara = new Tab(room, 'Cara', CARA);
  const dev = new Tab(room, 'Dev', null);
  const fay = new Tab(room, 'Fay', FAY);
  let gus = new Tab(room, 'Gus', GUS);

  ben.start(); // round 1
  new Tab(room, 'Eve', EVE); // too late for this one
  playOut(room);
  new Tab(room, 'Dev', DEV, dev.member.token); // was a guest until now

  ben.start(); // round 2
  gus.drop(); // a dropped connection in the middle of a round
  gus = new Tab(room, 'Gus', GUS);
  playOut(room);

  cara.drop();
  ben.start(); // round 3 starts without Cara
  cara = new Tab(room, 'Cara', CARA);
  playOut(room);
  ben.start(); // round 4
  playOut(room);
  ben.start(); // round 5
  fay.drop(); // gone for good, but she was dealt in
  playOut(room);
  await saved();

  const stories: [string, string, number, number][] = [
    ['Ben', BEN, 5, 1], ['Gus', GUS, 5, 1], ['Fay', FAY, 5, 1],
    ['Cara', CARA, 4, 0], ['Dev', DEV, 4, 0], ['Eve', EVE, 4, 0],
  ];
  const why = {
    Ben: 'played throughout', Gus: 'dropped out in round 2 and came back',
    Fay: 'left during round 5', Cara: 'was away when round 3 started',
    Dev: 'signed in after round 1', Eve: 'arrived during round 1',
  } as Record<string, string>;
  for (const [name, id, rounds, full] of stories) {
    const p = await profileOf(db, id);
    console.log(`  ${name.padEnd(5)}${why[name].padEnd(38)}${p.rounds} rounds   ${p.sessions.full ? 'full' : 'not full'}`);
    assert.deepEqual([p.rounds, p.sessions.full, p.sessions.unfinished], [rounds, full, 1 - full]);
    assert.equal(p.sessions.history.every(s => !s.solo), true);
  }
}

async function testQuitting(db: PGlite): Promise<void> {
  section('SCENARIO 3 — Leaving while behind');
  const before = await profileOf(db, ASHA);
  const { room, records, saved } = savingRoom(db, true);
  const asha = new Tab(room, 'Asha', ASHA);
  asha.start();
  playOut(room);
  asha.start();
  asha.market('bid', 20);
  asha.drop();
  playOut(room);
  for (let s = 0; s < 100; s++) room.tick(); // nobody left, so no third round
  await saved();
  assert.equal(records.length, 2);
  const lost = sum(records.map(r => r.traders[0].pnl));
  const after = await profileOf(db, ASHA);
  assertClose(after.pnl, before.pnl + lost);
  assert.equal(after.rounds, before.rounds + 2);
  assert.deepEqual(after.sessions, { ...before.sessions, unfinished: before.sessions.unfinished + 1 });
  console.log(`  Her last round made ${signed(lost)}. It is in her total PnL and by target, but not in the`);
  console.log(`  session stats, which show ${after.sessions.full} full and ${after.sessions.unfinished} unfinished`);
}

async function testDelivery(): Promise<void> {
  section('SCENARIO 4 — Rounds that arrive twice, out of order, or never');
  const db = await openDatabase();
  const [one, two, three, four, five] = botSession();
  const full = async () => (await profileOf(db, ASHA)).sessions.full;
  for (const record of [five, three, one, one, two]) await saveAs(db, 'service_role', record);
  assert.equal(await full(), 0);
  console.log('  Round 4 still missing:     not a full session');
  await saveAs(db, 'service_role', four);
  await saveAs(db, 'service_role', four);
  assert.equal(await full(), 1);
  console.log('  Round 4 arrives, twice:    one full session');
  await assert.rejects(
    saveAs(db, 'service_role', { ...botSession()[0], sessionId: one.sessionId }), /games_session_id_round_key/);
  assert.equal((await profileOf(db, ASHA)).rounds, 5);
  console.log('  A second, different round 1: refused');
  await db.close();
}

async function testTargets(): Promise<void> {
  section('SCENARIO 5 — The record by target');
  const db = await openDatabase();
  const games = Array.from({ length: 20 }, botSession).flat();
  for (const g of games) await saveAs(db, 'service_role', g);
  const p = await profileOf(db, ASHA);
  assert.deepEqual([p.rounds, p.sessions.full, p.sessions.unfinished], [100, 20, 0]);
  assert.deepEqual(p.targets.map(t => t.target).sort(), Object.keys(TARGETS).sort());
  for (const key of ['pnl', 'edge', 'units', 'rounds'] as const) {
    assertClose(sum(p.targets.map(t => t[key])), p[key]);
  }
  assertClose(p.sessions.pnl, p.pnl); // every session was full
  assertClose(p.sessions.edge, p.edge);
  assert.equal(p.sessions.inProfit, p.sessions.history.filter(s => s.pnl > 0).length);

  console.log(`  ${''.padEnd(16)}rounds   units      edge   per unit       PnL`);
  for (const t of p.targets) {
    const mine = games.filter(g => g.target === t.target).map(g => g.traders[0]);
    assertClose(t.pnl, sum(mine.map(m => m.pnl)));
    assertClose(t.edge, sum(mine.map(m => m.edge)));
    console.log(`  ${t.target.padEnd(16)}${String(t.rounds).padStart(6)}${String(t.units).padStart(8)}`
      + `${signed(t.edge).padStart(10)}${signed(t.edge / t.units).padStart(11)}${signed(t.pnl).padStart(10)}`);
  }
  const perUnit = p.targets.map(t => t.edge / t.units);
  assert.deepEqual(perUnit, [...perUnit].sort((a, b) => b - a)); // best prices first
  console.log('  Always buying at market costs edge on every target: that is the spread');
  await db.close();
}

async function main(): Promise<void> {
  const db = await openDatabase();
  for (const id of [CARA, DEV, EVE, FAY, GUS]) await db.query('insert into auth.users values ($1)', [id]);
  await testFullSession(db);
  await testWhoCounts(db);
  await testQuitting(db);
  await db.close();
  await testDelivery();
  await testTargets();
}

main().then(
  () => console.log(`\n${'='.repeat(60)}\n Chunk 18 complete. All assertions passed.\n${'='.repeat(60)}`),
  err => { console.error(err); process.exit(1); },
);
