// =============================================================================
// server/src/demo_chunk6.ts
//
// Chunk 6 verification — the inventory-skew market-making bot.
//
// Run with:  cd server && npm run demo:chunk6
//
// SCENARIOS TESTED (all asserted):
//   1. The pricing rule: flat, long, short, and at the position limit
//   2. Live: you keep buying, and the bot's quotes climb away from you
//   3. An unchanged quote is left alone; a reveal re-centres the quotes
//   4. Simulation: the same bot with and without skew over many games
//   5. The full table: three makers, a deep book, limits, and no crossed prices
// =============================================================================

import { strict as assert } from 'assert';
import { Card, Side } from '@click-trading/shared';
import { computeQuotes, MarketMakerBot } from './bots/MarketMakerBot';
import { createMakers } from './bots/roster';
import { createDeck } from './game/deck';
import { CardGame } from './game/CardGame';
import { TARGETS } from './game/targets';
import { PLAYER_ID, TestClient } from './TestClient';

function section(title: string): void {
  console.log(`\n${'─'.repeat(60)}\n ${title}\n${'─'.repeat(60)}`);
}

section('SCENARIO 1 — The pricing rule at EV 35');
{
  const config = { halfSpread: 1, skewPerUnit: 0.1, quoteSize: 5, maxPosition: 20, levels: 1 };
  const cases: [number, string][] = [
    // position, expected "bid x size / ask x size"
    [0, '34x5 / 36x5'],
    [10, '33x5 / 35x5'],   // long: both quotes drop
    [-10, '35x5 / 37x5'],  // short: both quotes rise
    [18, '32x2 / 35x5'],   // near the limit: bid shrinks
    [20, 'none / 34x5'],   // at the limit: stops bidding
  ];
  for (const [position, expected] of cases) {
    const quotes = computeQuotes(35, position, config, TARGETS.sum.contract);
    const show = (side: Side) => {
      const quote = quotes.find(q => q.side === side);
      return quote ? `${quote.price}x${quote.size}` : 'none';
    };
    const actual = `${show('bid')} / ${show('ask')}`;
    console.log(`  bot position ${String(position).padStart(3)}:  ${actual}`);
    assert.equal(actual, expected);
  }
}

const deck = createDeck();
const pick = (rank: Card['rank']) => deck.find(c => c.rank === rank)!;
const deal = [pick('K'), pick('3'), pick('7'), pick('A'), pick('8')];

section('SCENARIO 2 — You buy 5 every second');
const client = TestClient.solo([new MarketMakerBot()], () => new CardGame(deal));
{
  assert.equal(client.bestBid(), null); // no quotes before the game starts
  client.session.startGame();
  const asksPaid: number[] = [];
  while (client.bestAsk() !== null) {
    asksPaid.push(client.bestAsk()!);
    console.log(`  bot quotes ${client.bestBid()} / ${client.bestAsk()}   you buy 5 @ ${client.bestAsk()}`);
    client.market('bid', 5);
    client.session.tick(); // the bot re-quotes
  }
  console.log(`  bot quotes ${client.bestBid()} / none  it is short 20, its limit`);
  assert.deepEqual(asksPaid, [36, 37, 37, 38]);
  assert.equal(client.position, 20);
}

section('SCENARIO 3 — Quiet market, then a reveal');
{
  const before = client.deltas;
  for (let i = 0; i < 5; i++) client.session.tick();
  assert.equal(client.deltas, before);
  console.log('  5 quiet seconds: the bot sent no order changes');

  client.market('ask', 20); // sells what the bot will take at one price
  client.session.tick();
  client.session.fastForward();
  assert.equal(client.bestBid(), null);
  assert.equal(client.bestAsk(), null);
  client.session.fastForward();
  const botPosition = -client.position;
  const centre = client.ev - 0.1 * botPosition;
  assert.equal(client.bestBid(), Math.floor(centre - 1));
  assert.equal(client.bestAsk(), Math.ceil(centre + 1));
  console.log(`  King revealed, EV ${client.ev.toFixed(2)}, bot position ${botPosition}: ` +
    `quotes ${client.bestBid()} / ${client.bestAsk()}`);
}

section('SCENARIO 4 — 1,000 games each: does skew help?');
{
  /** Traders with a rough idea of fair value, buying if cheap, selling if dear. */
  function simulate(skewPerUnit: number) {
    const pnls: number[] = [];
    let inventory = 0;
    for (let g = 0; g < 1000; g++) {
      const c = TestClient.solo([new MarketMakerBot('bot_mm', { skewPerUnit })]);
      c.session.startGame();
      while (c.phase !== 'settlement') {
        for (let s = 0; s < 10 && c.phase === 'trading'; s++) {
          const estimate = c.ev + (Math.random() - 0.5) * 8; // EV ± 4
          const size = 1 + Math.floor(Math.random() * 5);
          const bid = c.bestBid();
          const ask = c.bestAsk();
          if (ask !== null && estimate > ask) c.market('bid', size);
          else if (bid !== null && estimate < bid) c.market('ask', size);
          assert.ok(Math.abs(c.position) <= 20, 'bot broke its position limit');
          c.session.tick();
        }
        c.session.fastForward();
      }
      inventory += Math.abs(c.position);
      pnls.push(-c.totalPnL!); // zero-sum: the bot made what the traders lost
    }
    const mean = pnls.reduce((a, b) => a + b, 0) / pnls.length;
    const variance = pnls.reduce((a, b) => a + (b - mean) ** 2, 0) / pnls.length;
    return { mean, sd: Math.sqrt(variance), inventory: inventory / pnls.length };
  }

  const fixed = simulate(0);
  const skewed = simulate(0.1);
  const row = (name: string, r: typeof fixed) => console.log(
    `  ${name.padEnd(9)} average PnL ${r.mean.toFixed(1).padStart(6)}   ` +
    `PnL swing (sd) ${r.sd.toFixed(1).padStart(5)}   final inventory ${r.inventory.toFixed(1).padStart(4)}`);
  row('No skew', fixed);
  row('Skew 0.1', skewed);
  assert.ok(skewed.inventory < fixed.inventory);
  assert.ok(skewed.sd < fixed.sd);
}

section('SCENARIO 5 — The full table of three makers');
{
  const c = TestClient.solo(createMakers(), () => new CardGame(deal));
  c.session.startGame();
  const levels = (side: Map<number, number>, best: number) =>
    [...side].sort((a, b) => Math.abs(a[0] - best) - Math.abs(b[0] - best));
  const show = () => {
    const text = (side: Map<number, number>, best: number) =>
      levels(side, best).map(([price, size]) => `${price}x${size}`).join('  ');
    console.log(`  bids  ${text(c.bids, c.bestBid()!)}   |   asks  ${text(c.asks, c.bestAsk()!)}`);
  };
  show();
  assert.deepEqual(levels(c.bids, 34), [[34, 8], [33, 10], [32, 10], [31, 10]]);
  assert.deepEqual(levels(c.asks, 36), [[36, 8], [37, 10], [38, 10], [39, 10]]);

  c.market('bid', 25);
  const mine = c.trades.map(t => `${t.size}@${t.price}`).join(', ');
  console.log(`  You market-buy 25: ${mine}  (walking the book)`);
  assert.equal(c.position, 25);

  // Makers now hold different inventories, so their prices differ, and those
  // short the most may buy from the others. This has to settle, not loop.
  const yours = c.trades.length;
  for (let i = 0; i < 20; i++) c.session.tick();
  show();
  const between = c.trades.length;
  const before = c.deltas;
  for (let i = 0; i < 5; i++) c.session.tick();
  console.log(`  Trades between bots before settling: ${between - yours}`);
  assert.equal(c.trades.length, between);
  assert.equal(c.deltas, before);
}

// Random orders over many games: limits hold and the book never crosses.
{
  const limits: Record<string, number> = { bot_tight: 10, bot_mm: 20, bot_deep: 60 };
  let botTrades = 0;
  for (let g = 0; g < 300; g++) {
    const c = TestClient.solo(createMakers());
    const held: Record<string, number> = {};
    let seen = 0;
    c.session.startGame();
    while (c.phase !== 'settlement') {
      for (let s = 0; s < 10 && c.phase === 'trading'; s++) {
        c.market(Math.random() < 0.5 ? 'bid' : 'ask', 1 + Math.floor(Math.random() * 25));
        c.session.tick();
        for (; seen < c.trades.length; seen++) {
          const t = c.trades[seen];
          const signed = t.aggressorSide === 'bid' ? t.size : -t.size;
          held[t.aggressorId] = (held[t.aggressorId] ?? 0) + signed;
          held[t.passiveId] = (held[t.passiveId] ?? 0) - signed;
          if (t.aggressorId !== PLAYER_ID) botTrades++;
          for (const id in limits) assert.ok(Math.abs(held[id] ?? 0) <= limits[id], `${id} broke its limit`);
        }
        const [bid, ask] = [c.bestBid(), c.bestAsk()];
        assert.ok(bid === null || ask === null || bid < ask, 'crossed book');
      }
      c.session.fastForward();
    }
  }
  console.log(`  300 random games: limits held, book never crossed, ` +
    `${(botTrades / 300).toFixed(1)} trades between bots per game`);
}

console.log(`\n${'='.repeat(60)}\n Chunk 6 complete. All assertions passed.\n${'='.repeat(60)}`);
