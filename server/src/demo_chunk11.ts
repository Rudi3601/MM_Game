// =============================================================================
// server/src/demo_chunk11.ts
//
// Chunk 11 verification — many players at one table.
//
// Run with:  cd server && npm run demo:chunk11
//
// SCENARIOS TESTED (all asserted):
//   1. Humans only: who is told what when two players trade
//   2. Players can't touch each other's orders
//   3. Disconnecting, coming back, and joining late
//   4. Settlement: with no bots, the players' PnL sums to zero
//   5. 100 players plus the bots: same book for all, nobody identified
// =============================================================================

import { strict as assert } from 'assert';
import { Card, ServerMessage } from '@click-trading/shared';
import { createBots } from './bots/roster';
import { createDeck } from './game/deck';
import { CardGame } from './game/CardGame';
import { GameSession } from './server/GameSession';
import { TestClient } from './TestClient';

function section(title: string): void {
  console.log(`\n${'─'.repeat(60)}\n ${title}\n${'─'.repeat(60)}`);
}

const last = <T extends ServerMessage['type']>(client: TestClient, type: T) =>
  client.received.filter(m => m.type === type).pop() as
    Extract<ServerMessage, { type: T }> | undefined;

const deck = createDeck();
const pick = (rank: Card['rank']) => deck.find(c => c.rank === rank)!;
const deal = [pick('K'), pick('3'), pick('7'), pick('A'), pick('8')]; // sum 32

const table = new GameSession(() => new CardGame(deal)); // no bots
const alice = new TestClient(table, 'alice');
const bob = new TestClient(table, 'bob');
const carol = new TestClient(table, 'carol');

section('SCENARIO 1 — Alice bids 34 x10, Bob sells 4 into it, Carol watches');
{
  assert.equal(table.startGame(), true);
  assert.equal(table.startGame(), false); // already running
  assert.equal(alice.bids.size + alice.asks.size, 0); // no bots, so no quotes

  alice.limit('bid', 34, 10);
  bob.market('ask', 4);
  for (const player of [alice, bob, carol]) {
    const print = last(player, 'TradeExecuted')!;
    console.log(`  ${player.id.padEnd(6)} sees ${print.trade.size} @ ${print.trade.price}` +
      `   own side: ${(print.yourSide ?? '-').padEnd(4)} position ${String(player.position).padStart(2)}` +
      `   bids at 34: ${player.bids.get(34)}`);
    assert.equal(player.bids.get(34), 6); // public: the same for everyone
  }
  assert.deepEqual([alice, bob, carol].map(p => last(p, 'TradeExecuted')!.yourSide), ['bid', 'ask', null]);
  assert.deepEqual([alice, bob, carol].map(p => p.position), [4, -4, 0]);
  assert.equal(last(alice, 'OrderUpdate')!.order.filled, 4);
  assert.equal(last(carol, 'OrderUpdate'), undefined); // private: owners only
}

section('SCENARIO 2 — Orders belong to their owner');
{
  const [aliceOrder] = alice.orderIds;
  table.cancelOrder('bob', aliceOrder);
  console.log(`  Bob cancels Alice's bid:    ${last(bob, 'Rejected')!.reason}`);
  assert.equal(alice.bids.get(34), 6);
  assert.equal(last(alice, 'Rejected'), undefined); // Bob's mistake, not hers

  alice.market('ask', 1);
  console.log(`  Alice sells into her bid:   ${last(alice, 'Rejected')!.reason}`);
  assert.equal(alice.position, 4);
}

section('SCENARIO 3 — Alice drops out and returns; Dave joins late');
let aliceAgain: TestClient;
let dave: TestClient;
{
  table.removePlayer('alice');
  console.log(`  Alice disconnects: bids at 34 are now ${bob.bids.get(34) ?? 0}`);
  assert.equal(bob.bids.size, 0);

  bob.limit('ask', 37, 5);
  aliceAgain = new TestClient(table, 'alice');
  dave = new TestClient(table, 'dave');
  console.log(`  Alice returns: position ${aliceAgain.position}.  Dave joins: position ${dave.position}, ` +
    `sees ask ${dave.bestAsk()} x${dave.asks.get(37)}`);
  assert.equal(aliceAgain.position, 4);
  assert.equal(dave.position, 0);
  assert.equal(dave.asks.get(37), 5);
  assert.throws(() => new TestClient(table, 'dave')); // one seat each
  dave.market('bid', 5);
}

section('SCENARIO 4 — Settle at 32 with no bots');
{
  const players = [aliceAgain, bob, carol, dave];
  while (bob.phase !== 'settlement') table.fastForward();
  for (const p of players) {
    console.log(`  ${p.id.padEnd(6)} position ${String(p.position).padStart(3)}   PnL ${p.totalPnL!.toFixed(0).padStart(4)}`);
  }
  // Alice: 4 bought @ 34. Dave: 5 bought @ 37. Bob took the other side of both.
  // Rounded because average prices are fractions, so PnL can be off by 1e-14.
  assert.deepEqual(players.map(p => Math.round(p.totalPnL!)), [-8, 33, 0, -25]);
}

section('SCENARIO 5 — 100 players and all five bots, one full game');
{
  const room = new GameSession(undefined, createBots());
  const players = Array.from({ length: 100 }, (_, i) => new TestClient(room, `user_${i}`));
  room.startGame();
  const warmUp = players.reduce((sum, p) => sum + p.received.length, 0);

  let orders = 0;
  const started = process.hrtime.bigint();
  while (players[0].phase !== 'settlement') {
    for (let s = 0; s < 20 && players[0].phase === 'trading'; s++) {
      for (const p of players) {
        if (Math.random() > 0.5) continue;
        const side = Math.random() < 0.5 ? 'bid' : 'ask';
        const size = 1 + Math.floor(Math.random() * 10);
        if (Math.random() < 0.3) p.market(side, size);
        else p.limit(side, Math.round(p.ev + (side === 'bid' ? -1 : 1) + (Math.random() - 0.5) * 6), size);
        orders++;
      }
      room.tick();
      // Everyone's rebuilt book must match a fresh snapshot.
      const fresh = new TestClient(room, 'observer');
      for (const p of players) {
        assert.deepEqual([...p.bids].sort(), [...fresh.bids].sort());
        assert.deepEqual([...p.asks].sort(), [...fresh.asks].sort());
      }
      room.removePlayer('observer');
    }
    room.fastForward();
  }
  const ms = Number(process.hrtime.bigint() - started) / 1e6;

  // Each player's PnL must match the server's trade record.
  const trueSum = last(players[0], 'GameStateUpdate')!.trueValue!;
  const expected = new Map<string, number>();
  for (const t of room.getTrades()) {
    const profit = t.size * (trueSum - t.price) * (t.aggressorSide === 'bid' ? 1 : -1);
    expected.set(t.aggressorId, (expected.get(t.aggressorId) ?? 0) + profit);
    expected.set(t.passiveId, (expected.get(t.passiveId) ?? 0) - profit);
  }
  for (const p of players) assert.ok(Math.abs(p.totalPnL! - (expected.get(p.id) ?? 0)) < 1e-6);
  const humans = players.reduce((sum, p) => sum + p.totalPnL!, 0);

  // Nothing a player receives may name another player or a bot.
  for (const p of players) {
    for (const m of p.received) {
      const names = JSON.stringify(m).match(/user_\d+|bot_\w+/g) ?? [];
      assert.ok(names.every(name => name === p.id), `${p.id} was shown ${names}`);
    }
  }

  const messages = players.reduce((sum, p) => sum + p.received.length, 0) - warmUp;
  console.log(`  ${orders} player orders, ${room.getTrades().length} trades`);
  console.log(`  Players' PnL ${humans.toFixed(0)}, bots' PnL ${(-humans).toFixed(0)} (zero-sum)`);
  console.log(`  Books matched after every second; no message named another trader`);
  console.log(`  Outgoing messages: ${messages}, about ${Math.round(messages / orders)} per player order`);
  console.log(`  Time for the game and book checks, without a network: ${ms.toFixed(0)} ms`);
}

console.log(`\n${'='.repeat(60)}\n Chunk 11 complete. All assertions passed.\n${'='.repeat(60)}`);
