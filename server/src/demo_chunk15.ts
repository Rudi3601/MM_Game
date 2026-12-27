// =============================================================================
// server/src/demo_chunk15.ts
//
// Chunk 15 verification — a player's own record.
//
// Run with:  cd server && npm run demo:chunk15
//
// Uses a real Postgres inside this process, as in Chunk 14.
//
// SCENARIOS TESTED (all asserted):
//   1. The record adds up, and the breakdown by opponent does too
//   2. You can see your own record and nobody else's
//   3. It stays quick with 1,000 games
// =============================================================================

import { strict as assert } from 'assert';
import { randomUUID } from 'crypto';
import { PGlite } from '@electric-sql/pglite';
import { ServerMessage } from '@click-trading/shared';
import { CardGame } from './game/CardGame';
import { GameRecord } from './server/records';
import { Room } from './server/Room';
import { as, ASHA, BEN, botGame, openDatabase, saveAs } from './TestDatabase';

interface Score { pnl: number; edge: number; units: number }
interface Profile extends Score {
  games: number;
  opponents: (Score & { name: string | null })[];
  history: (Score & { id: string; settledAt: string; solo: boolean })[];
}

function section(title: string): void {
  console.log(`\n${'─'.repeat(60)}\n ${title}\n${'─'.repeat(60)}`);
}
function assertClose(actual: number, expected: number): void {
  assert.ok(Math.abs(actual - expected) < 1e-6, `expected ${expected}, got ${actual}`);
}
const signed = (x: number) => (x > 0 ? '+' : '') + x.toFixed(2);

/** Ask for a record the way a signed-in browser does. */
async function profileOf(db: PGlite, userId: string): Promise<Profile> {
  await db.query(`select set_config('request.jwt.claims', $1, false)`, [JSON.stringify({ sub: userId })]);
  const { rows } = await as(db, 'authenticated',
    () => db.query<{ p: Profile }>('select public.my_profile() as p'));
  return rows[0].p;
}

/** A room where Ben sells 4 to Asha at 33, with the bots watching. */
async function friendGame(): Promise<GameRecord> {
  let record: GameRecord;
  const room = new Room('FRIEND', false, async r => { record = r; }, () => new CardGame());
  const line = () => ({ send: (_: ServerMessage) => {}, close: () => {} });
  const asha = room.join('Asha', { seatToken: null, userId: ASHA }, line());
  const ben = room.join('Ben', { seatToken: null, userId: BEN }, line());
  room.handle(asha, { type: 'SetBots', enabled: false });
  room.handle(asha, { type: 'StartGame' });
  room.handle(asha, { type: 'PlaceOrder', side: 'bid', orderType: 'limit', price: 33, size: 4 });
  room.handle(ben, { type: 'PlaceOrder', side: 'ask', orderType: 'market', price: null, size: 4 });
  while (room.inProgress) room.tick();
  return record!;
}

async function main(): Promise<void> {
  const db = await openDatabase();

  section('SCENARIO 1 — Asha\'s record');
  const games = Array.from({ length: 20 }, () => botGame({ quick: false }));
  games.push(await friendGame());
  for (const g of games) await saveAs(db, 'service_role', g);

  const p = await profileOf(db, ASHA);
  const mine = games.map(g => g.traders.find(t => t.userId === ASHA)!);
  const total = (rows: Score[], key: keyof Score) => rows.reduce((sum, r) => sum + r[key], 0);
  assert.equal(p.games, 21);
  for (const key of ['pnl', 'edge', 'units'] as const) {
    assertClose(p[key], total(mine, key));        // matches what the server worked out
    assertClose(p[key], total(p.opponents, key)); // and the breakdown accounts for all of it
    assertClose(p[key], total(p.history, key));
  }
  console.log(`  ${p.games} games   PnL ${signed(p.pnl)}   edge ${signed(p.edge)}   per unit ${signed(p.edge / p.units)}\n`);
  for (const o of p.opponents) {
    console.log(`  ${(o.name ?? 'other people').padEnd(14)} PnL ${signed(o.pnl).padStart(8)}   edge ${signed(o.edge).padStart(8)}`);
  }
  const people = p.opponents.find(o => o.name === null)!;
  assert.deepEqual([people.units, people.edge], [4, 8]); // bought 4 at 33, worth 35

  const times = p.history.map(g => Date.parse(g.settledAt));
  assert.deepEqual(times, [...times].sort((a, b) => b - a)); // newest first

  section('SCENARIO 2 — Nobody else\'s');
  const ben = await profileOf(db, BEN);
  assert.deepEqual([ben.games, ben.edge, ben.opponents.length], [1, -8, 1]);
  console.log('  Ben sees his one game, not Asha\'s 21');
  for (const [name, seen] of [['Ben', p], ['Asha', ben]] as const) {
    assert.equal(JSON.stringify(seen).includes(name), false);
  }
  assert.equal(JSON.stringify(p).includes(BEN), false);
  console.log('  Neither can see the other\'s name or account');

  const nobody = await profileOf(db, randomUUID());
  assert.deepEqual(nobody, { games: 0, pnl: 0, edge: 0, units: 0, opponents: [], history: [] });
  console.log('  A new player gets an empty record');

  await assert.rejects(as(db, 'anon', () => db.query('select public.my_profile()')), /permission denied/);
  await assert.rejects(as(db, 'authenticated', () => db.query('select * from public.trades')), /permission denied/);
  console.log('  A guest is refused, and the tables themselves are still closed');

  section('SCENARIO 3 — 1,000 games');
  for (let i = 0; i < 980; i++) {
    await saveAs(db, 'service_role', { ...games[i % 20], id: randomUUID() });
  }
  const start = Date.now();
  const big = await profileOf(db, ASHA);
  const ms = Date.now() - start;
  assert.equal(big.games, 1001);
  assert.equal(big.history.length, 200); // the totals still cover every game
  console.log(`  Loaded in ${ms} ms, ${(JSON.stringify(big).length / 1024).toFixed(0)} KB`);
  assert.ok(ms < 4000, 'half of the 8 seconds Supabase allows');
  await db.close();
}

main().then(
  () => console.log(`\n${'='.repeat(60)}\n Chunk 15 complete. All assertions passed.\n${'='.repeat(60)}`),
  err => { console.error(err); process.exit(1); },
);
