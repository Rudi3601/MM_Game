// =============================================================================
// server/src/server/records.ts
//
// The permanent record of a finished game, and how it reaches the database.
// The tables are in server/db/001_games.sql.
//
// SAVED EXACTLY ONCE:
//   If a save times out, we can't tell whether it arrived. Trying again might
//   save the game twice; giving up might lose it. So every game gets an id here,
//   before it is sent, and the database ignores an id it already has. That makes
//   trying again always safe. The word for this is "idempotent", and trading
//   systems use it the same way: a client order id stops a resent order from
//   being filled twice.
// =============================================================================

import { randomUUID } from 'crypto';
import { createClient } from '@supabase/supabase-js';
import { Card, Side, TargetId } from '@click-trading/shared';
import { attributePnL, Fill, Performance } from '../engine/attribution';
import { SettledGame } from './GameSession';

const TIMEOUT_MS = 10_000;
const RETRY_DELAYS_MS = [2_000, 10_000];

export interface TraderRecord extends Performance {
  trader: string;        // unique within the game
  userId: string | null; // null for bots and guests
  name: string;
  isBot: boolean;
}

export interface TradeRecord extends Fill {
  seq: number; // 1, 2, 3... in the order they happened
  aggressorSide: Side;
  tradedAt: string;
}

/** Which round this was, and of which session. */
export interface RoundInfo {
  sessionId: string; // shared by the rounds of one session
  round: number;     // 1, 2, 3...
  rounds: number;    // how many the whole session has
  solo: boolean;
  startedAt: Date;
}

/**
 * The field names are read by save_game() in 001_games.sql. The true value, the
 * EVs and the trade prices are in price steps.
 */
export interface GameRecord extends Omit<RoundInfo, 'startedAt'> {
  id: string;
  startedAt: string;
  settledAt: string;
  target: TargetId;
  step: number;  // one price step, as a card value
  cards: Card[]; // in the order they were shown
  trueValue: number;
  evs: number[]; // one per trading window, so while 0, 1, 2... cards were showing
  traders: TraderRecord[];
  trades: TradeRecord[];
}

/** Resolves once the game is stored. Rejects if it could not be. */
export type SaveGame = (record: GameRecord) => Promise<void>;

export function buildRecord(
  game: SettledGame,
  players: Pick<TraderRecord, 'trader' | 'userId' | 'name'>[],
  info: RoundInfo,
): GameRecord {
  const { contract, cards, trueValue, evs } = game;
  const trades = game.trades.map((t, i): TradeRecord => ({
    seq: i + 1,
    cardsShown: t.cardsShown,
    price: t.price,
    size: t.size,
    buyer: t.aggressorSide === 'bid' ? t.aggressorId : t.passiveId,
    seller: t.aggressorSide === 'bid' ? t.passiveId : t.aggressorId,
    aggressorSide: t.aggressorSide,
    tradedAt: new Date(t.timestamp).toISOString(),
  }));

  const results = attributePnL(trades, evs, trueValue);
  const traders = [
    ...players.map(p => ({ ...p, isBot: false })),
    ...game.botIds.map(id => ({ trader: id, userId: null, name: id, isBot: true })),
  ].map(t => ({ ...t, ...(results.get(t.trader) ?? { pnl: 0, edge: 0, units: 0 }) }));

  return {
    id: randomUUID(),
    ...info,
    startedAt: info.startedAt.toISOString(),
    settledAt: new Date().toISOString(),
    target: contract.id,
    step: contract.step,
    cards, trueValue, evs, traders, trades,
  };
}

/** @param secretKey  Skips every access rule, so it must never leave the server. */
export function supabaseSaver(
  url: string, secretKey: string, retryDelays: number[] = RETRY_DELAYS_MS,
): SaveGame {
  const supabase = createClient(url, secretKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) }),
    },
  });

  return async record => {
    for (let attempt = 0; ; attempt++) {
      // One call saves the whole game, so it is stored completely or not at all.
      const { error } = await supabase.rpc('save_game', { game: record });
      if (!error) return;
      if (attempt === retryDelays.length) throw new Error(error.message);
      await new Promise(resolve => setTimeout(resolve, retryDelays[attempt]));
    }
  };
}
