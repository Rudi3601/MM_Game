// =============================================================================
// server/src/server/auth.ts
//
// Checks who a player is.
//
// HOW SIGN-IN WORKS:
//   1. The browser sends the player to Google, by way of Supabase.
//   2. Google confirms who they are, and Supabase gives the browser an access
//      token: a signed, short-lived pass.
//   3. The browser sends us that token when joining a room.
//   4. We ask Supabase whose it is. The answer is an account id we can trust.
//
//   The browser never tells us "I am user X", because anyone can type that. We
//   never see a password, and the only thing we use is the account id.
// =============================================================================

import { createClient } from '@supabase/supabase-js';
import { RequestError } from './protocol';

const TIMEOUT_MS = 5000;

/** Returns the account id for an access token, or throws a RequestError. */
export type VerifyUser = (accessToken: string) => Promise<string>;

/** Used when Supabase isn't set up. Guests can still play. */
export const signInUnavailable: VerifyUser = async () => {
  throw new RequestError('Sign-in is not set up on this server');
};

export function supabaseVerifier(url: string, publishableKey: string): VerifyUser {
  const supabase = createClient(url, publishableKey, {
    // This client only checks other people's tokens. It has no session itself.
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) }),
    },
  });

  return async accessToken => {
    // Asks Supabase every time. Checking the signature here would be faster, but
    // would accept a deleted account until its token ran out. Joining is rare
    // enough that the extra request doesn't matter.
    const { data, error } = await supabase.auth.getUser(accessToken);
    if (data.user) return data.user.id;
    if (error?.status === 401 || error?.status === 403) {
      throw new RequestError('Your sign-in has expired. Please sign in again');
    }
    console.error('[auth] could not check a sign-in:', error?.message);
    throw new RequestError('Could not check your sign-in. Please try again');
  };
}
