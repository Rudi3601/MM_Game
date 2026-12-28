// =============================================================================
// server/src/demo_chunk5.ts
//
// Chunk 5 verification — the game session and WebSocket server.
//
// Run with:  cd server && npm run demo:chunk5
//
// SCENARIOS TESTED (all asserted):
//   1. A bot trades with the player: every message, in order
//   2. A reveal cancels resting orders; the next window's book is empty
//   3. Unfilled market orders, cancelling someone else's order, self-trades
//   4. Settlement at the true sum, then a new game
//   5. Over a real WebSocket: connect, trade, cancel, bad input, clock
// =============================================================================

import { strict as assert } from 'assert';
import { AddressInfo } from 'net';
import { WebSocket } from 'ws';
import { Card, ClientMessage, ServerMessage } from '@click-trading/shared';
import { createDeck } from './game/deck';
import { CardGame } from './game/CardGame';
import { GameSession } from './server/GameSession';
import { startServer } from './server/GameServer';

const PLAYER_ID = 'player';

type Msg<T extends ServerMessage['type']> = Extract<ServerMessage, { type: T }>;

function section(title: string): void {
  console.log(`\n${'─'.repeat(60)}\n ${title}\n${'─'.repeat(60)}`);
}

function assertClose(actual: number, expected: number): void {
  assert.ok(Math.abs(actual - expected) < 1e-9, `expected ${expected}, got ${actual}`);
}

function describe(m: ServerMessage): string {
  switch (m.type) {
    case 'OrderBookSnapshot': return `${m.bids.length} bid levels, ${m.asks.length} ask levels`;
    case 'OrderBookDelta':    return `${m.side} ${m.price}: ${m.totalSize} units`;
    case 'TradeExecuted':     return `${m.trade.size} @ ${m.trade.price}, you: ${m.yourSide ?? 'not involved'}`;
    case 'OrderUpdate':       return `${m.order.id} ${m.order.status} ${m.order.filled}/${m.order.size}`;
    case 'GameStateUpdate':   return `${m.phase}, ${m.revealedCards.length} shown, ${m.timerSeconds}s, true value ${m.trueValue ?? 'hidden'}`;
    case 'PositionUpdate':    return `position ${m.position}, total PnL ${m.totalPnL?.toFixed(2) ?? 'unknown'}`;
    case 'Rejected':          return m.reason;
    case 'RoomJoined':        return `${m.name} in room ${m.code}`;
    case 'RoomState':         return `${m.players.length} players`;
    case 'SessionUpdate':     return `round ${m.round} of ${m.rounds}`;
    case 'MyResults':         return `${m.results.length} rounds`;
    case 'Replaced':          return 'opened elsewhere';
  }
}

// ---------------------------------------------------------------------------
// Scenarios 1–4: the session on its own, no network
// ---------------------------------------------------------------------------

function testSession(): void {
  const deck = createDeck();
  const pick = (rank: Card['rank']) => deck.find(c => c.rank === rank)!;
  const deal = [pick('K'), pick('3'), pick('7'), pick('A'), pick('8')]; // sum 32

  let inbox: ServerMessage[] = [];
  const session = new GameSession(() => new CardGame(deal));
  session.addPlayer(PLAYER_ID, m => inbox.push(m));

  /** Take everything received so far, print it, and return it. */
  const drain = () => {
    const messages = inbox;
    inbox = [];
    messages.forEach(m => console.log(`  ← ${m.type.padEnd(17)} ${describe(m)}`));
    return messages;
  };
  const last = <T extends ServerMessage['type']>(messages: ServerMessage[], type: T) =>
    messages.filter(m => m.type === type).pop() as Msg<T>;

  section('SCENARIO 1 — Player bids 32 ×10, bot sells 4 into it');
  session.placeOrder(PLAYER_ID, { side: 'bid', orderType: 'limit', price: 32, size: 10 });
  assert.equal(last(drain(), 'Rejected').reason, 'Trading is closed');
  session.startGame();
  session.placeOrder(PLAYER_ID, { side: 'bid', orderType: 'limit', price: 32, size: 10 });
  const playerOrder = last(drain(), 'OrderUpdate').order;
  assert.equal(playerOrder.status, 'open');

  session.placeOrder('bot', { side: 'ask', orderType: 'market', price: null, size: 4 });
  let got = drain();
  assert.deepEqual(got.map(m => m.type),
    ['TradeExecuted', 'OrderUpdate', 'OrderBookDelta', 'PositionUpdate']);
  assert.equal(last(got, 'OrderUpdate').order.id, playerOrder.id);
  assert.equal(last(got, 'OrderUpdate').order.filled, 4);
  assert.equal(last(got, 'OrderBookDelta').totalSize, 6);
  assert.equal(last(got, 'PositionUpdate').position, 4);

  section('SCENARIO 2 — The reveal cancels everything');
  session.placeOrder('bot', { side: 'ask', orderType: 'limit', price: 35, size: 5 });
  drain();
  session.fastForward(); // trading → revealing
  got = drain();
  assert.equal(last(got, 'OrderUpdate').order.status, 'cancelled');
  assert.deepEqual(last(got, 'OrderBookSnapshot').bids, []);
  assert.deepEqual(last(got, 'OrderBookSnapshot').asks, []);
  assert.equal(last(got, 'GameStateUpdate').phase, 'revealing');
  assert.equal(last(got, 'PositionUpdate').position, 4); // position survives
  // Empty book, so there is no fair way to value it without leaking the EV.
  assert.equal(last(got, 'PositionUpdate').unrealizedPnL, null);
  assert.equal(last(got, 'PositionUpdate').averagePrice, 32);

  session.placeOrder(PLAYER_ID, { side: 'bid', orderType: 'limit', price: 35, size: 1 });
  assert.equal(last(drain(), 'Rejected').reason, 'Trading is closed');

  session.fastForward(); // revealing → trading, book still empty
  assert.equal(last(drain(), 'GameStateUpdate').phase, 'trading');

  section('SCENARIO 3 — Unfilled market order; cancelling a bot\'s order');
  session.placeOrder(PLAYER_ID, { side: 'bid', orderType: 'market', price: null, size: 5 });
  assert.equal(last(drain(), 'OrderUpdate').order.status, 'cancelled');
  session.placeOrder('bot', { side: 'ask', orderType: 'limit', price: 40, size: 5 });
  drain();
  const botOrderId = `ord_${Number(playerOrder.id.slice(4)) + 4}`;
  session.cancelOrder(PLAYER_ID, botOrderId);
  assert.equal(last(drain(), 'Rejected').reason, `No open order ${botOrderId}`);
  session.placeOrder(PLAYER_ID, { side: 'bid', orderType: 'market', price: null, size: 1 });
  got = drain();
  assert.equal(session.getTrades().at(-1)!.passiveOrderId, botOrderId); // it was live
  // Overpaying at 40 must not show up as a profit.
  assert.equal(last(got, 'PositionUpdate').totalPnL, null);

  console.log('\n  Book: bot asks 4 @ 40, then the player asks 5 @ 41');
  const selfTrade = 'Order would trade against your own order';
  session.placeOrder(PLAYER_ID, { side: 'ask', orderType: 'limit', price: 41, size: 5 });
  session.placeOrder(PLAYER_ID, { side: 'bid', orderType: 'market', price: null, size: 5 });
  got = drain();
  assert.equal(last(got, 'Rejected').reason, selfTrade); // 5 would reach 41
  assert.equal(got.some(m => m.type === 'TradeExecuted'), false); // nothing partly filled
  session.placeOrder(PLAYER_ID, { side: 'bid', orderType: 'limit', price: 41, size: 5 });
  assert.equal(last(drain(), 'Rejected').reason, selfTrade);
  session.placeOrder(PLAYER_ID, { side: 'bid', orderType: 'limit', price: 41, size: 4 });
  assert.equal(last(drain(), 'TradeExecuted').trade.size, 4); // 4 stops at 40: allowed

  section('SCENARIO 4 — Settle at the true sum of 32, then a new game');
  for (let i = 0; i < 8; i++) session.fastForward();
  got = drain();
  // The EV and true sum stay hidden in every message before settlement.
  for (const m of got.slice(0, -2)) {
    if (m.type === 'GameStateUpdate') assert.ok(m.trueValue === null && m.evHistory === null);
    assert.equal(JSON.stringify(m).includes('currentEV'), false);
  }
  const settled = last(got, 'GameStateUpdate');
  assert.equal(settled.phase, 'settlement');
  assert.equal(settled.trueValue, 32);
  assert.deepEqual(settled.evHistory!.map(ev => ev.toFixed(2)),
    ['35.00', '40.53', '36.88', '36.92', '31.08']);
  // Long 4 @ 32 and 5 @ 40, worth 32 each: 4 × 0 + 5 × -8 = -40
  assertClose(last(got, 'PositionUpdate').totalPnL!, -40);
  session.startGame();
  got = drain();
  assert.equal(last(got, 'GameStateUpdate').revealedCards.length, 0);
  assert.equal(last(got, 'PositionUpdate').position, 0);
}

// ---------------------------------------------------------------------------
// Scenario 5: the same thing over a real socket
// ---------------------------------------------------------------------------

async function testSocket(): Promise<void> {
  section('SCENARIO 5 — Over a real WebSocket');
  const server = startServer(0, undefined, null, () => [new CardGame()]); // trading the sum
  await new Promise(resolve => server.once('listening', resolve));
  const socket = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}`);

  // Buffer everything, so no message is missed between waits.
  const inbox: ServerMessage[] = [];
  let wake = () => {};
  socket.on('message', data => { inbox.push(JSON.parse(data.toString())); wake(); });

  /** Wait for the next message of a type, skipping others. */
  async function next<T extends ServerMessage['type']>(type: T): Promise<Msg<T>> {
    const deadline = Date.now() + 5000;
    while (true) {
      while (inbox.length > 0) {
        const msg = inbox.shift()!;
        if (msg.type === type) {
          console.log(`  ← ${msg.type.padEnd(17)} ${describe(msg)}`);
          return msg as Msg<T>;
        }
      }
      assert.ok(Date.now() < deadline, `timed out waiting for ${type}`);
      await new Promise<void>(resolve => { wake = resolve; setTimeout(resolve, 100); });
    }
  }
  const send = (msg: ClientMessage) => socket.send(JSON.stringify(msg));

  try {
    await new Promise(resolve => socket.once('open', resolve));
    send({ type: 'StartGame' });
    assert.equal((await next('Rejected')).reason, 'Join a room first');
    send({ type: 'CreateRoom', name: 'Player', solo: true, accessToken: null });
    assert.equal((await next('OrderBookSnapshot')).mid, null);
    assert.equal((await next('GameStateUpdate')).phase, 'waiting');

    send({ type: 'StartGame' });
    assert.equal((await next('GameStateUpdate')).timerSeconds, 30);

    // 20 is far below every bot's quote, so this level holds only our order.
    send({ type: 'PlaceOrder', side: 'bid', orderType: 'limit', price: 20, size: 3 });
    const { order } = await next('OrderUpdate');
    assert.equal((await next('OrderBookDelta')).totalSize, 3);

    send({ type: 'CancelOrder', orderId: order.id });
    assert.equal((await next('OrderUpdate')).order.status, 'cancelled');
    assert.equal((await next('OrderBookDelta')).totalSize, 0);

    const badInputs = [
      'not json',
      'null',
      '{"type":"Hack"}',
      '{"type":"CreateRoom","name":"Second","solo":true,"accessToken":null}',
      '{"type":"JoinRoom","code":5,"name":"A","seatToken":null,"accessToken":null}',
      '{"type":"SetBots","enabled":"no"}',
      '{"type":"JoinRoom","code":"ABC234","name":"A","seatToken":null,"accessToken":""}',
      '{"type":"JoinRoom","code":"ABC234","name":"A","seatToken":null}',
      '{"type":"PlaceOrder","side":"bid","orderType":"limit","price":"abc","size":1}',
      '{"type":"PlaceOrder","side":"bid","orderType":"limit","price":32.5,"size":1}',
      '{"type":"PlaceOrder","side":"bid","orderType":"limit","price":5,"size":1}',
      '{"type":"PlaceOrder","side":"bid","orderType":"limit","price":65,"size":1}',
      '{"type":"PlaceOrder","side":"bid","orderType":"limit","price":32,"size":-5}',
      '{"type":"PlaceOrder","side":"bid","orderType":"market","price":32,"size":1}',
    ];
    for (const bad of badInputs) {
      socket.send(bad);
      await next('Rejected');
    }

    // The server's own clock is running: the timer falls without any input.
    const first = await next('GameStateUpdate');
    const second = await next('GameStateUpdate');
    assert.equal(second.timerSeconds, first.timerSeconds - 1);
  } finally {
    socket.terminate();
    server.close();
  }
}

testSession();
testSocket().then(
  () => console.log(`\n${'='.repeat(60)}\n Chunk 5 complete. All assertions passed.\n${'='.repeat(60)}`),
  err => { console.error(err); process.exit(1); },
);
