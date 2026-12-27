// =============================================================================
// server/src/demo_chunk9.ts
//
// Chunk 9 verification — the noise and informed takers.
//
// Run with:  cd server && npm run demo:chunk9
//
// SCENARIOS TESTED (all asserted):
//   1. When each taker trades, and when it stays out
//   2. Simulation at the full table: you quote well, then you quote badly
// =============================================================================

import { strict as assert } from 'assert';
import { DepthLevel, Side } from '@click-trading/shared';
import { Bot } from './bots/Bot';
import { createBots } from './bots/roster';
import { InformedTaker, NoiseTaker } from './bots/TakerBots';
import { PLAYER_ID, TestClient } from './TestClient';

function section(title: string): void {
  console.log(`\n${'─'.repeat(60)}\n ${title}\n${'─'.repeat(60)}`);
}

section('SCENARIO 1 — Who trades with a quote, when the EV is 35');
{
  /** Show a bot one market and return what it does, e.g. "bid 10". */
  function reaction(bot: Bot, bid: number, ask: number, position = 0, size = 20): string {
    const level = (price: number): DepthLevel => ({ price, totalSize: size, orderCount: 1 });
    let action = 'nothing';
    bot.act({
      currentEV: 35,
      minPrice: 6,
      maxPrice: 64,
      getBestLevel: side => level(side === 'bid' ? bid : ask),
      getPosition: () => position,
      getOpenOrders: () => [],
      placeOrder: o => { action = `${o.side} ${o.size}`; },
      cancelOrder: () => {},
    });
    return action;
  }
  /** Returns the given numbers in turn, in place of Math.random. */
  const fixed = (...values: number[]) => () => values.shift()!;
  const informed = () => new InformedTaker('i', fixed(0));
  // Noise draws: active?, guess (0 → EV-4, 1 → EV+4), size.
  const noise = (guess: number) => new NoiseTaker('n', fixed(0, guess, 0.45));

  const check = (what: string, actual: string, expected: string) => {
    console.log(`  ${what.padEnd(48)} ${actual}`);
    assert.equal(actual, expected);
  };
  check('Informed, fair quote 34 / 36', reaction(informed(), 34, 36), 'nothing');
  check('Informed, ask too low 32 / 34', reaction(informed(), 32, 34), 'bid 10');
  check('Informed, bid too high 36 / 38', reaction(informed(), 36, 38), 'ask 10');
  check('Informed, only 3 on offer at 34', reaction(informed(), 32, 34, 0, 3), 'bid 3');
  check('Informed, long 48 of its 50 limit', reaction(informed(), 32, 34, 48), 'bid 2');
  check('Informed, looking away', reaction(new InformedTaker('i', fixed(0.9)), 32, 34), 'nothing');
  check('Noise guessing 38, fair quote 34 / 36', reaction(noise(0.875), 34, 36), 'bid 5');
  check('Noise guessing 32, fair quote 34 / 36', reaction(noise(0.125), 34, 36), 'ask 5');
  check('Noise guessing 35, fair quote 34 / 36', reaction(noise(0.5), 34, 36), 'nothing');
}

section('SCENARIO 2 — 600 games: you quote 5 a side, 1 either side of your EV');
{
  function simulate(error: number) {
    const GAMES = 600;
    const profitFrom: Record<string, number> = {}; // your profit, by counterparty
    let units = 0;
    let total = 0;
    for (let g = 0; g < GAMES; g++) {
      const c = TestClient.solo(createBots());
      c.session.startGame();
      while (c.phase !== 'settlement') {
        for (let s = 0; s < 30 && c.phase === 'trading'; s++) {
          // Re-quote every 5 seconds, roughly what a person can manage.
          if (s % 5 === 0) {
            c.cancelMine();
            const myEV = c.ev + error;
            const quote = (side: Side, price: number) => c.session.placeOrder(
              PLAYER_ID, { side, orderType: 'limit', price, size: 5 });
            quote('bid', Math.floor(myEV - 1));
            quote('ask', Math.ceil(myEV + 1));
          }
          c.session.tick();
        }
        c.session.fastForward();
      }
      const trueSum = c.ev; // every card is shown now
      for (const t of c.trades) {
        const youAggressed = t.aggressorId === PLAYER_ID;
        if (!youAggressed && t.passiveId !== PLAYER_ID) continue;
        const youBought = youAggressed === (t.aggressorSide === 'bid');
        const profit = t.size * (trueSum - t.price) * (youBought ? 1 : -1);
        const id = youAggressed ? t.passiveId : t.aggressorId;
        const who = id === 'bot_noise' || id === 'bot_informed' ? id : 'makers';
        profitFrom[who] = (profitFrom[who] ?? 0) + profit / GAMES;
        units += t.size / GAMES;
      }
      total += c.totalPnL! / GAMES;
    }
    const f = (who: string) => (profitFrom[who] ?? 0).toFixed(1).padStart(8);
    console.log(`  ${error === 0 ? 'Right EV   ' : `EV off by ${error}`}  total ${total.toFixed(1).padStart(7)}` +
      `   noise ${f('bot_noise')}   informed ${f('bot_informed')}   makers ${f('makers')}` +
      `   units ${units.toFixed(0)}`);
    const parts = Object.values(profitFrom).reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(parts - total) < 1e-6, 'profit by counterparty must add up to total PnL');
    return { total, profitFrom };
  }

  console.log('  Average profit per game, by who you traded with:');
  const good = simulate(0);
  const bad = simulate(3);
  assert.ok(good.total > 0);
  assert.ok(good.profitFrom.bot_noise > 0);
  assert.ok(bad.total < 0);
  assert.ok(bad.profitFrom.bot_informed < 0);
}

console.log(`\n${'='.repeat(60)}\n Chunk 9 complete. All assertions passed.\n${'='.repeat(60)}`);
