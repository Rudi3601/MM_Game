// =============================================================================
// server/src/server/GameServer.ts
//
// The network layer: accepts WebSocket connections and moves messages between
// each socket and its own GameSession. No trading logic lives here.
//
// ONE GAME PER CONNECTION (Decision 13):
//   Every connection gets a private table. Disconnecting ends that game.
//
// NO LOCKS NEEDED:
//   Node runs one callback at a time. An order and a clock tick can never
//   interleave, so the matching engine always sees a consistent book. Many real
//   matching engines are single-threaded for this reason: strict sequencing.
// =============================================================================

import { WebSocketServer, WebSocket } from 'ws';
import { ClientMessage } from '@click-trading/shared';
import { GameSession, PLAYER_ID } from './GameSession';
import { parseClientMessage } from './protocol';
import { createBots } from '../bots/roster';

const HEARTBEAT_MS = 30_000;

/** Start listening on this machine only. Port 0 picks any free port. */
export function startServer(port: number): WebSocketServer {
  const server = new WebSocketServer({ host: '127.0.0.1', port, maxPayload: 4096 });
  server.on('connection', handleConnection);
  return server;
}

function handleConnection(socket: WebSocket): void {
  const session = new GameSession(
    msg => {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(msg));
    },
    undefined, // a normal shuffled game
    createBots(),
  );

  const clock = setInterval(() => session.tick(), 1000);

  // Heartbeat: a dropped network can leave a socket looking open forever.
  // Ping regularly; if the last ping was never answered, end the connection.
  // Browsers answer pings automatically.
  let alive = true;
  socket.on('pong', () => { alive = true; });
  const heartbeat = setInterval(() => {
    if (!alive) return socket.terminate();
    alive = false;
    socket.ping();
  }, HEARTBEAT_MS);

  socket.on('message', data => {
    let msg: ClientMessage;
    try {
      msg = parseClientMessage(data.toString());
    } catch (err) {
      socket.send(JSON.stringify({ type: 'Rejected', reason: (err as Error).message }));
      return;
    }
    route(session, msg);
  });

  socket.on('error', err => console.error('[GameServer] socket error:', err.message));
  socket.on('close', () => {
    clearInterval(clock);
    clearInterval(heartbeat);
  });

  session.sendFullState();
}

function route(session: GameSession, msg: ClientMessage): void {
  switch (msg.type) {
    case 'StartGame':   return session.startGame();
    case 'FastForward': return session.fastForward();
    case 'PlaceOrder':  return session.placeOrder(PLAYER_ID, msg);
    case 'CancelOrder': return session.cancelOrder(PLAYER_ID, msg.orderId);
  }
}
