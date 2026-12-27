// =============================================================================
// client/src/auth.ts
//
// Google sign-in, through Supabase. Optional: without the two settings in .env,
// the button is hidden and everyone plays as a guest.
//
// Supabase's library keeps the sign-in in localStorage, renews it before it
// expires, and finishes the sign-in when Google sends the player back here. We
// only ask it for the current access token, which the game server checks itself.
// Nothing on this page is trusted by the server.
// =============================================================================

import { createClient } from '@supabase/supabase-js';
import { create } from 'zustand';

const url = import.meta.env.VITE_SUPABASE_URL;
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

// PKCE: Google's answer comes back as a one-time code that only this browser can
// exchange, so no token ever appears in the address bar or browser history.
export const supabase = url && key ? createClient(url, key, { auth: { flowType: 'pkce' } }) : null;

const RETURN_KEY = 'returnToRoom';
const RENEW_TIMEOUT_MS = 5000;

interface Account {
  available: boolean;
  signedIn: boolean;
  name: string | null; // as given by Google
  problem: string | null;
}

export const useAccount = create<Account>()(() => ({
  available: supabase !== null, signedIn: false, name: null, problem: null,
}));

/** Watch for sign-ins, and finish one if we have just come back from Google. */
export async function startAuth(): Promise<void> {
  if (!supabase) return;
  supabase.auth.onAuthStateChange((_event, session) => {
    const { full_name, name } = session?.user.user_metadata ?? {};
    useAccount.setState({ signedIn: session !== null, name: full_name ?? name ?? null });
  });

  const { error } = await supabase.auth.initialize();
  if (error) {
    useAccount.setState({ problem: `Could not sign in: ${error.message}` });
    // Clear the failed attempt, or a refresh would report it again.
    const address = new URL(window.location.href);
    for (const part of ['code', 'error', 'error_code', 'error_description']) {
      address.searchParams.delete(part);
    }
    address.hash = '';
    window.history.replaceState(null, '', address);
  }
}

export async function signIn(room: string): Promise<void> {
  // The return address must match Supabase's allow list exactly, so an invite's
  // room code waits in this tab instead of travelling in the address.
  sessionStorage.setItem(RETURN_KEY, room);
  const { error } = await supabase!.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo: window.location.origin,
      queryParams: { prompt: 'select_account' }, // shared computers: always ask who
    },
  });
  if (error) useAccount.setState({ problem: `Could not sign in: ${error.message}` });
}

/** The room to go back to after signing in. Can be read once. */
export function takeReturnRoom(): string {
  const room = sessionStorage.getItem(RETURN_KEY) ?? '';
  sessionStorage.removeItem(RETURN_KEY);
  return room;
}

export async function signOut(): Promise<void> {
  await supabase!.auth.signOut({ scope: 'local' }); // this browser only
}

/**
 * Proof of who this is, for the game server. Null for a guest. Throws if they
 * are signed in but it can't be renewed: quietly making them a guest would lose
 * their result.
 */
export async function getAccessToken(): Promise<string | null> {
  if (!supabase) return null;
  // Renews the token if needed. During an outage the library keeps retrying for
  // about half a minute, which is too long to leave a button doing nothing.
  const { data, error } = await Promise.race([
    supabase.auth.getSession(),
    new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error('Timed out')), RENEW_TIMEOUT_MS);
    }),
  ]);
  if (error) throw error;
  return data.session?.access_token ?? null;
}
