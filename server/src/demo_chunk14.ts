// =============================================================================
// server/src/demo_chunk14.ts
//
// Chunk 14 verification — edge, luck, and saving finished games.
//
// Run with:  cd server && npm run demo:chunk14
//
// The database here is a real Postgres that runs inside this process (PGlite),
// set up with the same 001_games.sql you run in Supabase. It needs no account
// and disappears afterwards. It can't check your real Supabase settings.
//
// SCENARIOS TESTED (all asserted):
//   1. A good trade that loses money
//   2. 200 games against the bots: the books balance, and who has the edge
//   3. Which games count for whom, and what each player is told
//   4. The database: permissions, all-or-nothing, deleted accounts
//   5. A bad connection: retrying never saves a game twice
// =============================================================================

import { strict as assert } from 'assert';
import { readFileSync } from 'fs';
import { createServer } from 'http';
import { AddressInfo } from 'net';
import { resolve } from 'path';
import { PGlite } from '@electric-sql/pglite';
import { Card, MsgGameResult, ServerMessage, Side } from '@click-trading/shared';
import { createBots } from './bots/roster';
import { attributePnL } from './engine/attribution';
import { CardGame } from './game/CardGame';
import { createDeck } from './game/deck';
import { GameSession } from './server/GameSession';
import { buildRecord, GameRecord, SaveGame, supabaseSaver } from './server/records';
import { Room } from './server/Room';
import { EMPTY_ROOM_SECONDS, RoomManager } from './server/RoomManager';

const ASHA = '11111111-1111-4111-8111-111111111111';
const BEN = '22222222-2222-4222-8222-222222222222';

function section(title: string): void {
  console.log(`\n${'─'.repeat(60)}\n ${title}\n${'─'.repeat(60)}`);
}
function assertClose(actual: number, expected: number): void {
  assert.ok(Math.abs(actual - expected) < 1e-6, `expected ${expected}, got ${actual}`);
}
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const signed = (x: number) => (x > 0 ? '+' : '') + x.toFixed(2);

const pick = (rank: Card['rank']) => createDeck().find(c => c.rank === rank)!;
const deal = () => new CardGame([pick('K'), pick('3'), pick('7'), pick('A'), pick('8')]); // 32

/** One browser tab, without the network. */
class Tab {
  received: ServerMessage[] = [];
  private readonly connection = {
    send: (m: ServerMessage) => { this.received.push(m); }, close: () => {},
  };
  readonly member;
  constructor(readonly room: Room, name: string, userId: string | null = null, seatToken: string | null = null) {
    this.member = room.join(name, { seatToken, userId }, this.connection);
  }
  get result() {
    return this.received.filter(m => m.type === 'GameResult').pop() as MsgGameResult | undefined;
  }
  start = () => this.room.handle(this.member, { type: 'StartGame' });
  trade = (side: Side, orderType: 'limit' | 'market', price: number | null, size: number) =>
    this.room.handle(this.member, { type: 'PlaceOrder', side, orderType, price, size });
  leave = () => this.room.disconnect(this.member, this.connection);
}

/** Let the clock run until the game settles. */
function playOut(room: Room): void {
  while (room.inProgress) room.tick();
}
const settled = () => new Promise(r => setTimeout(r, 5)); // let background saves finish

/** A game against the bots, by a player who buys 1 at market in each window. */
function botGame({ quick }: { quick: boolean }): GameRecord {
  const session = new GameSession(undefined, createBots());
  session.addPlayer('player_1', () => {});
  session.startGame();
  while (session.inProgress) {
    session.placeOrder('player_1', { side: 'bid', orderType: 'market', price: null, size: 1 });
    // Trading, then the reveal: skip both, or let all 33 seconds run.
    for (let i = 0; i < (quick ? 2 : 33); i++) {
      if (quick) session.fastForward();
      else session.tick();
    }
  }
  const record = buildRecord(session.getSettledGame()!,
    [{ trader: 'player_1', userId: ASHA, name: 'Asha' }], true, new Date());
  // Reconcile with the live PnL, which was worked out another way (average cost).
  for (const t of record.traders) assertClose(t.pnl, session.getFinalPnL(t.trader)!);
  return record;
}

function testAttribution(): void {
  section('SCENARIO 1 — A good trade that loses money');
  const evs = [35, 40.53, 37.4, 37.7, 32.1];
  const result = attributePnL(
    [{ buyer: 'asha', seller: 'ben', price: 33, size: 10, cardsShown: 0 }], evs, 32);
  for (const [name, { pnl, edge }] of result) {
    console.log(`  ${name.padEnd(5)} edge ${signed(edge)}   luck ${signed(pnl - edge)}   PnL ${signed(pnl)}`);
  }
  assert.deepEqual(result.get('asha'), { pnl: -10, edge: 20, units: 10 });
  assert.deepEqual(result.get('ben'), { pnl: 10, edge: -20, units: 10 });
  console.log('  Asha bought at 33 when it was worth 35. The cards then came in low.');
}

function testManyGames(): void {
  section('SCENARIO 2 — 200 full games against the bots');
  const games = Array.from({ length: 200 }, () => botGame({ quick: false }));
  for (const g of games) {
    assert.equal(sum(g.traders.map(t => t.pnl)), 0);
    assertClose(sum(g.traders.map(t => t.edge)), 0);
  }
  console.log('  Every game: PnL and edge both sum to zero, and match the live PnL');
  console.log(`\n  ${'average per game'.padEnd(18)}${'edge'.padStart(8)}${'luck'.padStart(8)}${'PnL'.padStart(8)}`
    + '   luck in one game');
  for (const id of games[0].traders.filter(t => t.isBot).map(t => t.trader)) {
    const rows = games.map(g => g.traders.find(t => t.trader === id)!);
    const [edge, pnl] = [sum(rows.map(r => r.edge)) / 200, sum(rows.map(r => r.pnl)) / 200];
    const swing = Math.sqrt(sum(rows.map(r => (r.pnl - r.edge) ** 2)) / 200);
    console.log(`  ${id.padEnd(18)}${[edge, pnl - edge, pnl].map(x => signed(x).padStart(8)).join('')}`
      + `   typically ±${swing.toFixed(0)}`);
  }
  const counts = games.map(g => g.trades.length);
  console.log(`\n  Trades per game: ${Math.round(sum(counts) / 200)} on average, ${Math.max(...counts)} at most`);
}

async function testRooms(): Promise<void> {
  section('SCENARIO 3 — Which games count, and for whom');
  const saved: GameRecord[] = [];
  const save: SaveGame = async r => { saved.push(r); };

  const guests = new Room('GUESTS', true, save);
  const guest = new Tab(guests, 'Guest');
  guest.start();
  playOut(guests);
  assert.equal(guest.result!.record, 'guest');
  assert.equal(saved.length, 0);
  console.log('  Only guests playing:                 not saved');

  // Ben is a guest who signs in partway. Asha is losing, and leaves.
  const room = new Room('FRIEND', false, save, deal);
  const asha = new Tab(room, 'Asha', ASHA);
  const ben = new Tab(room, 'Ben');
  room.handle(asha.member, { type: 'SetBots', enabled: false });
  asha.start();
  asha.trade('bid', 'limit', 33, 10);
  ben.trade('ask', 'market', null, 10);
  asha.leave();
  const benSignedIn = new Tab(room, 'Ben', BEN, ben.member.token);
  const watcher = new Tab(room, 'Cara', '33333333-3333-4333-8333-333333333333');
  assert.equal(benSignedIn.result, undefined); // nothing about edge before the end
  playOut(room);
  await settled();
  const record = saved.pop()!;
  assert.deepEqual(record.traders.map(t => [t.name, t.userId, t.pnl, t.edge]),
    [['Asha', ASHA, -10, 20], ['Ben', null, 10, -20]]);
  assert.deepEqual(record.trades.map(t => [t.seq, t.buyer, t.seller, t.aggressorSide, t.cardsShown]),
    [[1, 'player_1', 'player_2', 'ask', 0]]);
  console.log('  Asha leaves while losing:            still on her record');
  assert.equal(benSignedIn.result!.record, 'guest');
  console.log('  Ben signs in once he is ahead:       doesn\'t count for him');
  assert.equal(watcher.result, undefined);

  const back = new Tab(room, 'Asha', ASHA); // returns after the end
  assert.deepEqual(back.result, { type: 'GameResult', pnl: -10, edge: 20, record: 'saved' });
  assert.equal(benSignedIn.received.some(m => m.type === 'GameResult' && m.edge === 20), false);
  console.log('  Each player is sent only their own edge');

  // Everyone has gone: the room must stay open until the game is over.
  const manager = new RoomManager(save);
  const empty = manager.create(true);
  const leaver = new Tab(empty, 'Leaver', ASHA);
  leaver.start();
  leaver.trade('bid', 'market', null, 1);
  leaver.leave();
  for (let s = 0; s < 5 * 33; s++) manager.tick();
  assert.equal(saved.pop()!.traders[0].pnl !== undefined, true);
  assert.throws(() => manager.find(empty.code)); // then it closes
  assert.ok(5 * 33 > EMPTY_ROOM_SECONDS);
  console.log('  Closing the tab in single player:    the game plays out and is saved');

  // A slow save must not touch the next game's result.
  let finish = () => {};
  const slow = new Room('SLOWDB', true, () => new Promise<void>(r => { finish = r; }));
  const sam = new Tab(slow, 'Sam', ASHA);
  sam.start();
  playOut(slow);
  assert.equal(sam.result!.record, 'saving');
  sam.start();
  finish();
  await settled();
  assert.equal(sam.result!.record, 'saving'); // no late message
  assert.equal(sam.member.result, null);

  const logged = console.error;
  console.error = () => {}; // failures are logged on purpose; keep this output tidy
  const broken = new Room('BROKEN', true, async () => { throw new Error('no database'); });
  const kim = new Tab(broken, 'Kim', ASHA);
  kim.start();
  playOut(broken);
  await settled();
  console.error = logged;
  assert.equal(kim.result!.record, 'failed');
  kim.start(); // and they can carry on playing
  console.log('  The database is down:                the player is told, play continues');

  const off = new Room('NOSAVE', true);
  const lee = new Tab(off, 'Lee', ASHA);
  lee.start();
  playOut(off);
  assert.equal(lee.result!.record, 'off');
}

/** An empty database with the parts of Supabase that our SQL relies on. */
async function openDatabase(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth;
    create table auth.users (id uuid primary key);
    insert into auth.users values ('${ASHA}'), ('${BEN}');
    -- Older Supabase projects give browsers access to everything new by default.
    alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant execute on functions to anon, authenticated;
  `);
  await db.exec(readFileSync(resolve(__dirname, '../db/001_games.sql'), 'utf8'));
  return db;
}

/** Run something as one of Supabase's roles. */
async function as<T>(db: PGlite, role: string, action: () => Promise<T>): Promise<T> {
  await db.exec(`set role ${role}`);
  try { return await action(); } finally { await db.exec('reset role'); }
}
const saveAs = (db: PGlite, role: string, game: GameRecord) =>
  as(db, role, () => db.query('select public.save_game($1::jsonb)', [JSON.stringify(game)]));
const count = async (db: PGlite, table: string) =>
  (await db.query<{ n: number }>(`select count(*)::int as n from public.${table}`)).rows[0].n;

async function testDatabase(db: PGlite): Promise<void> {
  section('SCENARIO 4 — The database');
  const game = botGame({ quick: true });
  for (const role of ['anon', 'authenticated']) {
    await assert.rejects(saveAs(db, role, game), /permission denied for function save_game/);
    for (const table of ['games', 'game_traders', 'trades']) {
      await assert.rejects(as(db, role, () => db.query(`select * from public.${table}`)), /permission denied/);
      await assert.rejects(as(db, role, () => db.query(`delete from public.${table}`)), /permission denied/);
    }
  }
  console.log('  From a browser, signed in or not:    can\'t read, write or delete');

  await saveAs(db, 'service_role', game);
  await saveAs(db, 'service_role', game);
  assert.equal(await count(db, 'games'), 1);
  assert.equal(await count(db, 'game_traders'), 6); // a player and five bots
  assert.equal(await count(db, 'trades'), game.trades.length);
  console.log(`  The same game sent twice:            stored once, with ${game.trades.length} trades`);

  // The trades are the source: every result can be worked out again from them.
  const { rows } = await db.query<Record<string, number>>(`
    with fills as (
      select game_id, buyer as trader, size as signed, price, cards_shown from public.trades
      union all
      select game_id, seller, -size, price, cards_shown from public.trades
    )
    select t.pnl, t.edge, t.units,
      sum(f.signed * (g.true_sum - f.price))::float8 as pnl2,
      sum(f.signed * ((g.evs->>f.cards_shown)::float8 - f.price)) as edge2,
      sum(abs(f.signed))::int as units2
    from public.game_traders t
    join public.games g on g.id = t.game_id
    join fills f on f.game_id = t.game_id and f.trader = t.trader
    group by g.id, t.game_id, t.trader`);
  assert.ok(rows.length >= 2);
  for (const r of rows) {
    assert.equal(r.pnl, r.pnl2);
    assertClose(r.edge, r.edge2);
    assert.equal(r.units, r.units2);
  }
  console.log('  Results recomputed from the trades:  identical');

  const bad = botGame({ quick: true });
  bad.trades.push({ ...bad.trades[0], seq: bad.trades.length + 1, buyer: 'nobody' });
  await assert.rejects(saveAs(db, 'service_role', bad), /foreign key/);
  assert.equal(await count(db, 'games'), 1);
  console.log('  A game that fails partway:           nothing is stored');

  const ghost = botGame({ quick: true });
  ghost.traders[0].userId = '99999999-9999-4999-8999-999999999999';
  await saveAs(db, 'service_role', ghost);
  await db.query('delete from auth.users where id = $1', [ASHA]);
  const owners = await db.query('select user_id from public.game_traders where not is_bot');
  assert.deepEqual(owners.rows, [{ user_id: null }, { user_id: null }]);
  await db.query('insert into auth.users values ($1)', [ASHA]);
  console.log('  An account deleted before or after:  the game stays, without the link');

  const before = await count(db, 'games');
  for (let i = 0; i < 100; i++) await saveAs(db, 'service_role', botGame({ quick: false }));
  const size = await db.query<{ bytes: number }>(`select sum(pg_total_relation_size(t))::int as bytes
    from unnest(array['public.games', 'public.game_traders', 'public.trades']::regclass[]) t`);
  const kb = size.rows[0].bytes / 1024 / (before + 100);
  console.log(`  Storage: about ${kb.toFixed(0)} KB per single-player game`);
}

async function testRetries(db: PGlite): Promise<void> {
  section('SCENARIO 5 — A bad connection');
  // What Supabase does with each request in turn.
  let script: ('refuse' | 'save, then lose the reply' | 'save')[] = [];
  const supabase = createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', async () => {
      const step = script.shift()!;
      const reply = (status: number, content: object) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(content));
      };
      if (req.url !== '/rest/v1/rpc/save_game' || req.headers.apikey !== 'sb_secret_test') {
        return reply(401, { message: 'wrong address or key' });
      }
      if (step === 'refuse') return reply(503, { message: 'down for maintenance' });
      await saveAs(db, 'service_role', JSON.parse(body).game);
      console.log(`    ${step}`);
      if (step === 'save, then lose the reply') return void req.socket.destroy();
      res.writeHead(204).end();
    });
  });
  await new Promise<void>(r => supabase.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(supabase.address() as AddressInfo).port}`;
  const save = supabaseSaver(url, 'sb_secret_test', [10, 10]);

  try {
    const before = await count(db, 'games');
    script = ['refuse', 'save, then lose the reply', 'save'];
    await save(botGame({ quick: true }));
    assert.equal(script.length, 0);
    assert.equal(await count(db, 'games'), before + 1);
    console.log('  Sent three times, stored once');

    script = ['refuse', 'refuse', 'refuse'];
    await assert.rejects(save(botGame({ quick: true })), /down for maintenance/);
    assert.equal(await count(db, 'games'), before + 1);
    console.log('  Still down after three tries: gives up and reports it');
  } finally {
    supabase.close();
    supabase.closeAllConnections();
  }
}

async function main(): Promise<void> {
  testAttribution();
  testManyGames();
  await testRooms();
  const db = await openDatabase();
  await testDatabase(db);
  await testRetries(db);
  await db.close();
}

main().then(
  () => console.log(`\n${'='.repeat(60)}\n Chunk 14 complete. All assertions passed.\n${'='.repeat(60)}`),
  err => { console.error(err); process.exit(1); },
);
