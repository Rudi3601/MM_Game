// Used by the demos only: a real Postgres that runs inside this process (PGlite),
// set up like Supabase, and some games to put in it.

import { strict as assert } from 'assert';
import { readdirSync, readFileSync } from 'fs';
import { join, resolve } from 'path';
import { PGlite } from '@electric-sql/pglite';
import { createBots } from './bots/roster';
import { CardGame } from './game/CardGame';
import { Target } from './game/targets';
import { GameSession } from './server/GameSession';
import { buildRecord, GameRecord } from './server/records';

export const ASHA = '11111111-1111-4111-8111-111111111111';
export const BEN = '22222222-2222-4222-8222-222222222222';

const SQL_FOLDER = resolve(__dirname, '../db');

/** An empty database with the parts of Supabase that our SQL relies on. */
export async function openDatabase(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth;
    create table auth.users (id uuid primary key);
    insert into auth.users values ('${ASHA}'), ('${BEN}');
    create function auth.uid() returns uuid language sql stable as $$
      select (nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub')::uuid
    $$;
    -- Older Supabase projects give browsers access to everything new by default.
    alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant execute on functions to anon, authenticated;
  `);
  for (const file of readdirSync(SQL_FOLDER).sort()) {
    await db.exec(readFileSync(join(SQL_FOLDER, file), 'utf8'));
  }
  return db;
}

/** Run something as one of Supabase's roles. */
export async function as<T>(db: PGlite, role: string, action: () => Promise<T>): Promise<T> {
  await db.exec(`set role ${role}`);
  try { return await action(); } finally { await db.exec('reset role'); }
}
export const saveAs = (db: PGlite, role: string, game: GameRecord) =>
  as(db, role, () => db.query('select public.save_game($1::jsonb)', [JSON.stringify(game)]));

/**
 * A game against the bots, by a player who buys 1 at market in each window.
 * Trades the sum unless told otherwise.
 */
export function botGame({ quick, target }: { quick: boolean; target?: Target }): GameRecord {
  const session = new GameSession(() => new CardGame(undefined, target), createBots());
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
  for (const t of record.traders) assert.ok(Math.abs(t.pnl - session.getFinalPnL(t.trader)!) < 1e-6);
  return record;
}
