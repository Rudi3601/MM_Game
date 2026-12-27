// The signed-in player's own record. It comes straight from the database, which
// works out whose record to send from the sign-in (server/db/002_profile.sql).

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

export interface SavedGame extends Score {
  id: string;
  settledAt: string;
  solo: boolean;
}

export interface PlayerRecord extends Score {
  games: number;
  opponents: Opponent[]; // best first
  history: SavedGame[];  // newest first, at most 200
}

export async function loadProfile(): Promise<PlayerRecord> {
  await getAccessToken(); // renews the sign-in if needed, or gives up quickly
  const { data, error } = await supabase!
    .rpc('my_profile').abortSignal(AbortSignal.timeout(TIMEOUT_MS));
  if (error) throw new Error(error.message);
  return data;
}
