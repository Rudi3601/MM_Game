// =============================================================================
// server/src/demo_chunk12.ts
//
// Chunk 12 verification — rooms, hosts, watchers and reconnecting.
//
// Run with:  cd server && npm run demo:chunk12
//
// SCENARIOS TESTED (all asserted):
//   1. Creating and joining: codes, names, solo rooms, who may start
//   2. A late arrival watches, then plays the next game
//   3. Reconnecting with a seat token, and opening the same seat twice
//   4. The host drops out and comes back
//   5. Results at settlement
//   6. Full rooms and empty rooms
//   7. Two friends over real WebSockets
// =============================================================================

import { strict as assert } from 'assert';
import { AddressInfo } from 'net';
import { WebSocket } from 'ws';
import { ClientMessage, RoomPlayer, ServerMessage, Side } from '@click-trading/shared';
import { CardGame } from './game/CardGame';
import { startServer } from './server/GameServer';
import { MAX_PLAYERS, Member, Room } from './server/Room';
import { EMPTY_ROOM_SECONDS, RoomManager } from './server/RoomManager';

type Msg<T extends ServerMessage['type']> = Extract<ServerMessage, { type: T }>;

// One round per session, with a random deck, always trading the sum.
const dealSum = () => [new CardGame()];

function section(title: string): void {
  console.log(`\n${'─'.repeat(60)}\n ${title}\n${'─'.repeat(60)}`);
}

/** One browser tab, without the network. */
class Tab {
  received: ServerMessage[] = [];
  closed = false;
  readonly member: Member;
  private readonly connection = {
    send: (m: ServerMessage) => { this.received.push(m); },
    close: () => { this.closed = true; },
  };

  constructor(readonly room: Room, name: string, seatToken: string | null = null) {
    this.member = room.join(name, { seatToken, userId: null }, this.connection);
  }

  last<T extends ServerMessage['type']>(type: T): Msg<T> {
    return this.received.filter(m => m.type === type).pop() as Msg<T>;
  }
  send = (msg: Parameters<Room['handle']>[1]) => this.room.handle(this.member, msg);
  market = (side: Side, size: number) =>
    this.send({ type: 'PlaceOrder', side, orderType: 'market', price: null, size });
  limit = (side: Side, price: number, size: number) =>
    this.send({ type: 'PlaceOrder', side, orderType: 'limit', price, size });
  drop = () => this.room.disconnect(this.member, this.connection);
  player = (name: string): RoomPlayer => this.last('RoomState').players.find(p => p.name === name)!;
  get token() { return this.last('RoomJoined').seatToken; }
}

function refused(action: () => unknown, reason: string): void {
  assert.throws(action, (err: Error) => err.message === reason);
  console.log(`  refused: ${reason}`);
}

function testRooms(): void {
  const manager = new RoomManager(null, dealSum);

  section('SCENARIO 1 — Creating and joining');
  const room = manager.create(false);
  console.log(`  Invite code: ${room.code}`);
  assert.match(room.code, /^[A-HJKMNP-Z2-9]{6}$/);
  assert.equal(manager.find(room.code), room);
  refused(() => manager.find('NOROOM'), 'No room with that code');

  const asha = new Tab(room, 'Asha');
  const ben = new Tab(room, 'Ben');
  refused(() => new Tab(room, 'ben'), 'Someone in this room already has that name');
  refused(() => ben.send({ type: 'StartGame' }), 'Only the host can do that');
  refused(() => ben.send({ type: 'SetBots', enabled: false }), 'Only the host can do that');
  assert.equal(asha.last('RoomState').botsEnabled, true); // on by default
  assert.deepEqual(asha.last('RoomState').players.map(p => p.name), ['Asha', 'Ben']);
  assert.equal(asha.player('Asha').isHost, true);

  const solo = manager.create(true);
  new Tab(solo, 'Me');
  refused(() => new Tab(solo, 'Stranger'), 'No room with that code');

  section('SCENARIO 2 — Cara arrives mid-game');
  asha.send({ type: 'SetBots', enabled: false });
  asha.send({ type: 'StartGame' });
  assert.deepEqual(asha.last('OrderBookSnapshot').bids, []); // humans only
  assert.equal(asha.received.some(m => m.type === 'OrderBookDelta'), false);
  asha.limit('bid', 34, 10);
  ben.market('ask', 4);

  const cara = new Tab(room, 'Cara');
  assert.equal(cara.player('Cara').playing, false);
  assert.deepEqual(cara.last('OrderBookSnapshot').bids, [{ price: 34, totalSize: 6, orderCount: 1 }]);
  refused(() => cara.market('ask', 1), 'You are watching. You can trade from the next round');
  refused(() => ben.send({ type: 'FastForward' }), 'Only the host can do that');
  refused(() => asha.send({ type: 'SetBots', enabled: true }), 'Bots can only be changed between rounds');
  refused(() => asha.send({ type: 'StartGame' }), 'A round is already in progress');

  section('SCENARIO 3 — Ben loses his connection');
  ben.drop();
  assert.equal(asha.player('Ben').connected, false);
  refused(() => new Tab(room, 'Ben'), 'Someone in this room already has that name');
  refused(() => new Tab(room, 'Ben', 'a-guessed-token'), 'Someone in this room already has that name');
  const benAgain = new Tab(room, 'Ben', ben.token);
  console.log(`  Ben returns with his token: position ${benAgain.last('PositionUpdate').position}`);
  assert.equal(benAgain.last('PositionUpdate').position, -4);
  assert.equal(benAgain.player('Ben').playing, true); // still in this game

  const benTwice = new Tab(room, 'Ben', ben.token);
  assert.equal(benAgain.closed, true);
  assert.equal(benAgain.last('Replaced').type, 'Replaced');
  benAgain.drop(); // the old tab closing must not unseat the new one
  assert.equal(asha.player('Ben').connected, true);
  assert.equal(asha.last('RoomState').players.length, 3);
  console.log('  Same seat in a second tab: the first tab is closed');

  section('SCENARIO 4 — The host drops out');
  asha.drop();
  assert.equal(benTwice.player('Ben').isHost, true);
  assert.equal(benTwice.player('Asha').isHost, false);
  benTwice.send({ type: 'FastForward' }); // the game isn't stuck without Asha
  const ashaAgain = new Tab(room, 'Asha', asha.token);
  assert.equal(ashaAgain.player('Asha').isHost, true);
  assert.equal(ashaAgain.player('Ben').isHost, false);
  assert.equal(ashaAgain.last('PositionUpdate').position, 4);
  console.log('  Ben takes over; Asha returns and is host again, still long 4');

  section('SCENARIO 5 — Results, then a game that includes Cara');
  const pnls = () => ashaAgain.last('RoomState').players.map(p => p.finalPnL);
  assert.deepEqual(pnls(), [null, null, null]); // hidden until settlement
  while (ashaAgain.last('GameStateUpdate').phase !== 'settlement') ashaAgain.send({ type: 'FastForward' });
  const sum = ashaAgain.last('GameStateUpdate').trueValue!;
  const edge = 4 * (sum - 34);
  for (const p of ashaAgain.last('RoomState').players) {
    console.log(`  ${p.name.padEnd(5)} ${p.finalPnL === null ? 'watched' : p.finalPnL.toFixed(0)}`);
  }
  assert.ok(pnls().every((x, i) => x === [edge, -edge, null][i]));

  benTwice.drop(); // gone before the next game, so his seat is given up
  ashaAgain.send({ type: 'SetBots', enabled: true });
  ashaAgain.send({ type: 'StartGame' });
  assert.deepEqual(cara.last('RoomState').players.map(p => [p.name, p.playing]),
    [['Asha', true], ['Cara', true]]);
  cara.market('bid', 1);
  assert.equal(cara.last('PositionUpdate').position, 1); // bots are quoting
  console.log('  Next game: bots on, and Cara buys 1');

  // Nothing Cara received may contain someone else's token or internal id.
  const seen = JSON.stringify(cara.received);
  for (const other of [asha, ben]) {
    assert.equal(seen.includes(other.token), false);
    assert.equal(seen.includes(`"${other.member.id}"`), false);
  }

  section('SCENARIO 6 — Full and empty rooms');
  const big = manager.create(false);
  const crowd = Array.from({ length: MAX_PLAYERS }, (_, i) => new Tab(big, `Player ${i}`));
  refused(() => new Tab(big, 'One too many'), 'This room is full');
  crowd[5].drop();
  crowd[5] = new Tab(big, 'Player 5'); // reopened the invite without a token
  crowd.forEach(t => t.drop());
  for (let s = 0; s < EMPTY_ROOM_SECONDS - 1; s++) manager.tick();
  assert.equal(manager.find(big.code), big); // someone could still come back
  manager.tick();
  refused(() => manager.find(big.code), 'No room with that code');
  assert.equal(manager.find(room.code), room); // people are still in this one
}

async function testSockets(): Promise<void> {
  section('SCENARIO 7 — Two friends over real WebSockets');
  const server = startServer(0, undefined, null, dealSum);
  await new Promise(resolve => server.once('listening', resolve));
  const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;

  async function open() {
    const socket = new WebSocket(url);
    const inbox: ServerMessage[] = [];
    socket.on('message', data => inbox.push(JSON.parse(data.toString())));
    await new Promise(resolve => socket.once('open', resolve));
    /** Wait until a message passes the test. */
    async function until<T extends ServerMessage['type']>(
      type: T, test: (m: Msg<T>) => boolean = () => true,
    ): Promise<Msg<T>> {
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        const found = inbox.find(m => m.type === type && test(m as Msg<T>));
        if (found) return found as Msg<T>;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      throw new Error(`timed out waiting for ${type}`);
    }
    return { socket, until, send: (msg: ClientMessage) => socket.send(JSON.stringify(msg)) };
  }

  const [a, b] = [await open(), await open()];
  try {
    a.send({ type: 'CreateRoom', name: 'Asha', solo: false, accessToken: null });
    const { code } = await a.until('RoomJoined');
    b.send({ type: 'JoinRoom', code: ` ${code.toLowerCase()} `, name: 'Ben', seatToken: null, accessToken: null });
    await a.until('RoomState', m => m.players.length === 2);

    a.send({ type: 'StartGame' });
    await b.until('GameStateUpdate', m => m.phase === 'trading');
    // 20 is far below the bots, so this level holds only Asha's order.
    a.send({ type: 'PlaceOrder', side: 'bid', orderType: 'limit', price: 20, size: 3 });
    await b.until('OrderBookDelta', m => m.price === 20 && m.totalSize === 3);
    console.log('  Ben sees Asha\'s bid of 3 at 20');
    a.socket.terminate();
    await b.until('OrderBookDelta', m => m.price === 20 && m.totalSize === 0);
    await b.until('RoomState', m => m.players.some(p => p.name === 'Ben' && p.isHost));
    console.log('  Asha\'s connection drops: her bid is pulled and Ben is host');
  } finally {
    a.socket.terminate();
    b.socket.terminate();
    server.close();
  }
}

testRooms();
testSockets().then(
  () => console.log(`\n${'='.repeat(60)}\n Chunk 12 complete. All assertions passed.\n${'='.repeat(60)}`),
  err => { console.error(err); process.exit(1); },
);
