// Entry point. Run with:  npm start

import { existsSync } from 'fs';
import { resolve } from 'path';
import { signInUnavailable, supabaseVerifier } from './server/auth';
import { startServer } from './server/GameServer';
import { supabaseSaver } from './server/records';

// The website reads the same file, so there is one place to configure.
const ENV_FILE = resolve(__dirname, '../../.env');
if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);

const PORT = Number(process.env.PORT ?? 8080);

const {
  VITE_SUPABASE_URL: url, VITE_SUPABASE_PUBLISHABLE_KEY: key, SUPABASE_SECRET_KEY: secretKey,
} = process.env;

const server = startServer(
  PORT,
  url && key ? supabaseVerifier(url, key) : signInUnavailable,
  url && secretKey ? supabaseSaver(url, secretKey) : null,
);
server.on('listening', () => {
  console.log(`Click Trading server on ws://localhost:${PORT}`);
  console.log(`Google sign-in: ${url && key ? 'on' : 'off, everyone plays as a guest (see .env.example)'}`);
  console.log(`Saving games: ${url && secretKey ? 'on, for signed-in players' : 'off (see .env.example)'}`);
});
server.on('error', err => {
  console.error(`Could not start the server: ${err.message}`);
  process.exit(1);
});
