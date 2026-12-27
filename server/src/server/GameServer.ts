// =============================================================================
// server/src/server/GameServer.ts
//
// The network layer: accepts WebSocket connections and moves messages between
// each socket and the room it has joined. No game or trading logic lives here.
//
// NO LOCKS NEEDED:
//   Node runs one callback at a time. An order and a clock tick can never
//   interleave, so the matching engine always sees a consistent book. Many real
//   matching engines are single-threaded for this reason: strict sequencing.
//   The one place that waits is checking a sign-in, before anyone is seated.
// =============================================================================

import { WebSocketServer, WebSocket } from 'ws';
import { ClientMessage, MsgCreateRoom, MsgJoinRoom } from '@click-trading/shared';
import { CardGame } from '../game/CardGame';
import { signInUnavailable, VerifyUser } from './auth';
import { parseClientMessage, RequestError } from './protocol';
import { SaveGame } from './records';
import { Connection, Member, Room } from './Room';
import { RoomManager } from './RoomManager';

const HEARTBEAT_MS = 30_000;

/**
 * Start listening on this machine only. Port 0 picks any free port.
 * @param verifyUser  Checks sign-ins. Without it, everyone plays as a guest.
 * @param saveGame    Stores finished games. Without it, nothing is kept.
 * @param dealGame    Creates each game. Tests pass one with a known target.
 */
export function startServer(
  port: number, verifyUser: VerifyUser = signInUnavailable, saveGame: SaveGame | null = null,
  dealGame?: () => CardGame,
): WebSocketServer {
  // 8 KB leaves plenty of room for an access token, the largest thing we accept.
  const server = new WebSocketServer({ host: '127.0.0.1', port, maxPayload: 8192 });
  const rooms = new RoomManager(saveGame, dealGame);
  const clock = setInterval(() => rooms.tick(), 1000);
  server.on('close', () => clearInterval(clock));
  server.on('connection', socket => handleConnection(socket, rooms, verifyUser));
  return server;
}

function handleConnection(socket: WebSocket, rooms: RoomManager, verifyUser: VerifyUser): void {
  const connection: Connection = {
    send: msg => {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(msg));
    },
    close: () => socket.close(),
  };
  let seat: { room: Room; member: Member } | null = null;
  let joining = false;

  async function join(msg: MsgCreateRoom | MsgJoinRoom): Promise<void> {
    if (seat || joining) throw new RequestError('You are already in a room');
    joining = true;
    try {
      const userId = msg.accessToken === null ? null : await verifyUser(msg.accessToken);
      // That took a moment. If they left meanwhile, seating them would leave a
      // ghost in the room that never disconnects.
      if (socket.readyState !== WebSocket.OPEN) return;

      const room = msg.type === 'CreateRoom' ? rooms.create(msg.solo) : rooms.find(msg.code);
      const seatToken = msg.type === 'JoinRoom' ? msg.seatToken : null;
      seat = { room, member: room.join(msg.name, { seatToken, userId }, connection) };
    } finally {
      joining = false;
    }
  }

  /** Act on one message. Throws a RequestError if it isn't allowed. */
  async function handle(raw: string): Promise<void> {
    const msg: ClientMessage = parseClientMessage(raw);
    if (msg.type === 'CreateRoom' || msg.type === 'JoinRoom') return join(msg);
    if (!seat) throw new RequestError('Join a room first');
    seat.room.handle(seat.member, msg);
  }

  socket.on('message', data => {
    handle(data.toString()).catch(err => {
      if (!(err instanceof RequestError)) throw err; // a bug, not a bad request
      connection.send({ type: 'Rejected', reason: err.message });
    });
  });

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

  socket.on('error', err => console.error('[GameServer] socket error:', err.message));
  socket.on('close', () => {
    clearInterval(heartbeat);
    seat?.room.disconnect(seat.member, connection);
  });
}
