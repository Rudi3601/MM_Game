// The signed-in player's own record. It comes straight from the database, which
// works out whose record to send from the sign-in (server/db/002_profile.sql).

import type { TargetId } from '@click-trading/shared';
import { getAccessToken, supabase } from './auth';

const TIMEOUT_MS = 10_000;

export interface Score {
  pnl: number;
  edge: number;
  units: number; // total size traded
}

export interface Opponent extends Score {
  name: string | null; // a bot, or null for all the other people together
}

export interface TargetRecord extends Score {
  target: TargetId;
  rounds: number;
}

export interface SavedSession extends Score {
  id: string;
  settledAt: string;
  solo: boolean;
}

/** Totals over the sessions played from start to finish (Decision 28). */
export interface SessionStats {
  full: number;
  unfinished: number; // left out of everything else here
  inProfit: number;
  pnl: number;
  edge: number;
  history: SavedSession[]; // newest first, at most 50
}

/** Everything except `sessions` covers every round, finished session or not. */
export interface PlayerRecord extends Score {
  rounds: number;
  targets: TargetRecord[]; // best edge per unit first
  opponents: Opponent[];   // best PnL first
  history: Pick<Score, 'pnl' | 'edge'>[]; // one per round, newest first, at most 200
  sessions: SessionStats;
}

export async function loadProfile(): Promise<PlayerRecord> {
  await getAccessToken(); // renews the sign-in if needed, or gives up quickly
  const { data, error } = await supabase!
    .rpc('my_profile').abortSignal(AbortSignal.timeout(TIMEOUT_MS));
  if (error) throw new Error(error.message);
  return data;
}
