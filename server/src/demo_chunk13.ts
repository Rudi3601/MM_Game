// =============================================================================
// server/src/demo_chunk13.ts
//
// Chunk 13 verification — accounts.
//
// Run with:  cd server && npm run demo:chunk13
//
// Uses a stand-in for Supabase on this machine, so it needs no account and no
// internet. It can't check your real Supabase and Google settings.
//
// SCENARIOS TESTED (all asserted):
//   1. Which access tokens are accepted
//   2. Whose seat is it: accounts, guests, and stolen seat tokens
//   3. Over real WebSockets: another device, refusals, leaving mid-check
// =============================================================================

import { strict as assert } from 'assert';
import { createServer } from 'http';
import { AddressInfo } from 'net';
import { WebSocket } from 'ws';
import { ClientMessage, ServerMessage } from '@click-trading/shared';
import { supabaseVerifier, VerifyUser } from './server/auth';
import { startServer } from './server/GameServer';
import { Proof, Room } from './server/Room';

type Msg<T extends ServerMessage['type']> = Extract<ServerMessage, { type: T }>;

function section(title: string): void {
  console.log(`\n${'─'.repeat(60)}\n ${title}\n${'─'.repeat(60)}`);
}

const EXPIRED = 'Your sign-in has expired. Please sign in again';
const UNREACHABLE = 'Could not check your sign-in. Please try again';

async function testVerifier(): Promise<void> {
  section('SCENARIO 1 — Which access tokens are accepted');
  const supabase = createServer((req, res) => {
    const reply = (status: number, body: object) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.url !== '/auth/v1/user' || req.headers.apikey !== 'public-key') return reply(404, {});
    switch (req.headers.authorization) {
      case 'Bearer asha-token': return reply(200, { id: 'asha-account', email: 'asha@example.com' });
      case 'Bearer outage':     return reply(503, { msg: 'down for maintenance' });
      default:                  return reply(403, { code: 'bad_jwt', msg: 'invalid JWT' });
    }
  });
  await new Promise<void>(resolve => supabase.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(supabase.address() as AddressInfo).port}`;
  const verify = supabaseVerifier(url, 'public-key');

  assert.equal(await verify('asha-token'), 'asha-account');
  console.log('  valid token     → asha-account');

  const logged = console.error;
  console.error = () => {}; // outages are logged on purpose; keep this output tidy
  try {
    for (const [token, reason] of [['forged', EXPIRED], ['outage', UNREACHABLE]]) {
      await assert.rejects(verify(token), (e: Error) => e.message === reason);
      console.log(`  ${token.padEnd(15)} → ${reason}`);
    }
    supabase.close();
    supabase.closeAllConnections();
    await assert.rejects(verify('asha-token'), (e: Error) => e.message === UNREACHABLE);
    console.log(`  no connection   → ${UNREACHABLE}`);
  } finally {
    console.error = logged;
  }
}

function testSeats(): void {
  section('SCENARIO 2 — Whose seat is it?');
  const room = new Room('TEST22', false);
  const received: ServerMessage[] = [];
  const connect = () => ({ send: (m: ServerMessage) => { received.push(m); }, close: () => {} });
  const guest: Proof = { seatToken: null, userId: null };

  const asha = room.join('Asha', { seatToken: null, userId: 'asha-account' }, connect());
  const ben = room.join('Ben', guest, connect());

  // No seat token needed: the account is the proof.
  assert.equal(room.join('Whatever', { seatToken: null, userId: 'asha-account' }, connect()), asha);
  console.log('  Asha on another device, signed in:         same seat');

  assert.notEqual(room.join('Thief', { seatToken: asha.token, userId: null }, connect()), asha);
  assert.notEqual(room.join('Thief2', { seatToken: asha.token, userId: 'thief' }, connect()), asha);
  console.log('  Someone else with Asha\'s seat token:       a new seat');

  assert.equal(room.join('Ben', { seatToken: ben.token, userId: 'ben-account' }, connect()), ben);
  assert.equal(ben.userId, 'ben-account');
  assert.notEqual(room.join('Ben2', { seatToken: ben.token, userId: null }, connect()), ben);
  console.log('  Ben, a guest, signs in:                    same seat, now his account\'s');

  assert.equal(JSON.stringify(received).includes('-account'), false);
  console.log('  Account ids are never sent to anyone');
}

async function testSockets(): Promise<void> {
  section('SCENARIO 3 — Over real WebSockets');
  let finishSlowCheck = () => {};
  const verify: VerifyUser = token => (token === 'slow'
    ? new Promise(resolve => { finishSlowCheck = () => resolve('slow-account'); })
    : Promise.resolve(`${token}-account`));
  const server = startServer(0, verify);
  const guestsOnly = startServer(0);
  await Promise.all([server, guestsOnly].map(s => new Promise(r => s.once('listening', r))));

  async function open(to = server) {
    const socket = new WebSocket(`ws://127.0.0.1:${(to.address() as AddressInfo).port}`);
    const inbox: ServerMessage[] = [];
    socket.on('message', data => inbox.push(JSON.parse(data.toString())));
    await new Promise(resolve => socket.once('open', resolve));
    async function next<T extends ServerMessage['type']>(type: T): Promise<Msg<T>> {
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        const at = inbox.findIndex(m => m.type === type);
        if (at >= 0) return inbox.splice(0, at + 1).pop() as Msg<T>;
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      throw new Error(`timed out waiting for ${type}`);
    }
    return { socket, next, send: (msg: ClientMessage) => socket.send(JSON.stringify(msg)) };
  }

  try {
    const laptop = await open();
    laptop.send({ type: 'CreateRoom', name: 'Asha', solo: true, accessToken: 'asha' });
    const { code } = await laptop.next('RoomJoined');
    const phone = await open();
    phone.send({ type: 'JoinRoom', code, name: 'Asha', seatToken: null, accessToken: 'asha' });
    assert.equal((await phone.next('RoomJoined')).name, 'Asha');
    await laptop.next('Replaced');
    console.log('  Asha moves her solo game from laptop to phone');

    const stranger = await open();
    stranger.send({ type: 'JoinRoom', code, name: 'S', seatToken: null, accessToken: 'stranger' });
    assert.equal((await stranger.next('Rejected')).reason, 'No room with that code');

    // Two joins at once must not give one connection two seats.
    const eager = await open();
    eager.send({ type: 'CreateRoom', name: 'E', solo: false, accessToken: 'slow' });
    eager.send({ type: 'CreateRoom', name: 'E', solo: false, accessToken: null });
    assert.equal((await eager.next('Rejected')).reason, 'You are already in a room');
    finishSlowCheck();
    const shared = (await eager.next('RoomJoined')).code;

    // Leaving while the check is running must not leave a ghost in the room.
    const leaver = await open();
    leaver.send({ type: 'JoinRoom', code: shared, name: 'L', seatToken: null, accessToken: 'slow' });
    await new Promise(resolve => setTimeout(resolve, 50));
    leaver.socket.terminate();
    await new Promise(resolve => setTimeout(resolve, 50));
    finishSlowCheck();
    const late = await open();
    late.send({ type: 'JoinRoom', code: shared, name: 'Late', seatToken: null, accessToken: null });
    assert.deepEqual((await late.next('RoomState')).players.map(p => p.name), ['E', 'Late']);
    console.log('  Leaving during the sign-in check leaves nobody behind');

    const guest = await open(guestsOnly);
    guest.send({ type: 'CreateRoom', name: 'G', solo: true, accessToken: 'asha' });
    assert.equal((await guest.next('Rejected')).reason, 'Sign-in is not set up on this server');
    guest.send({ type: 'CreateRoom', name: 'G', solo: true, accessToken: null });
    await guest.next('RoomJoined');
    console.log('  Without Supabase set up, guests can still play');
  } finally {
    for (const s of [server, guestsOnly]) {
      s.clients.forEach(c => c.terminate());
      s.close();
    }
  }
}

async function main(): Promise<void> {
  await testVerifier();
  testSeats();
  await testSockets();
}

main().then(
  () => console.log(`\n${'='.repeat(60)}\n Chunk 13 complete. All assertions passed.\n${'='.repeat(60)}`),
  err => { console.error(err); process.exit(1); },
);
