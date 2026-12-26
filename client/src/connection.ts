// =============================================================================
// client/src/connection.ts
//
// Owns the WebSocket. Incoming messages go to the store; components call send().
// It lives outside React because a connection should not depend on what happens
// to be on screen.
//
// COMING BACK TO A ROOM:
//   The room code is kept in the address (?room=ABC234), so the address doubles
//   as the invite link. The secret seat token is kept in sessionStorage, which
//   survives a refresh but is separate for each tab. That is why two tabs can be
//   two players, and why an invite link never gives away your own seat.
//   Signed-in players don't need it: the server recognises their account.
// =============================================================================

import type { ClientMessage, ServerMessage } from '@click-trading/shared';
import { getAccessToken } from './auth';
import { applyMessage, INITIAL, setConnected, useStore } from './store';

const URL_SERVER = import.meta.env.VITE_SERVER_URL ?? 'ws://127.0.0.1:8080';
const RETRY_MS = 2000;

let socket: WebSocket | null = null;

/** The room code in the address, or '' if there is none. */
export const roomInAddress = () =>
  new URLSearchParams(window.location.search).get('room') ?? '';

export function setRoomInAddress(code: string | null): void {
  // Change only this part: after a sign-in, Supabase has its own part to read.
  const url = new URL(window.location.href);
  if (code) url.searchParams.set('room', code);
  else url.searchParams.delete('room');
  window.history.replaceState(null, '', url);
}

const seatKey = (code: string) => `seat:${code}`;

export function connect(): void {
  const ws = new WebSocket(URL_SERVER);
  socket = ws;

  ws.onopen = () => {
    setConnected(true);
    // Had a seat in this room? Take it back without asking.
    const code = roomInAddress();
    if (sessionStorage.getItem(seatKey(code))) joinRoom(code, '');
  };

  ws.onmessage = event => {
    if (socket !== ws) return; // late messages from a room we have left
    const msg: ServerMessage = JSON.parse(event.data);
    if (msg.type === 'RoomJoined') {
      const { code, name, seatToken } = msg;
      sessionStorage.setItem(seatKey(code), JSON.stringify({ name, seatToken }));
      setRoomInAddress(code);
    }
    applyMessage(msg);
  };

  // Also fires when the first attempt fails, so this covers "server not up yet".
  ws.onclose = () => {
    if (socket !== ws) return; // we left on purpose and already reconnected
    setConnected(false);
    // If another tab took this seat, reconnecting would only take it back.
    if (!useStore.getState().replaced) setTimeout(connect, RETRY_MS);
  };
}

export function send(msg: ClientMessage): void {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(msg));
}

/** Send a request that says who we are. */
async function sendSigned(request: (accessToken: string | null) => ClientMessage): Promise<void> {
  try {
    send(request(await getAccessToken()));
  } catch {
    // "Refresh", not "try again": after a failure the sign-in library waits a
    // minute before it will retry, and a refresh clears that.
    useStore.setState({
      notice: 'Could not renew your sign-in. Refresh the page, or sign out to play as a guest',
    });
  }
}

export function createRoom(name: string, solo: boolean): Promise<void> {
  return sendSigned(accessToken => ({ type: 'CreateRoom', name, solo, accessToken }));
}

/** Join a room, taking back this tab's own seat there if it has one. */
export function joinRoom(code: string, name: string): Promise<void> {
  const saved = sessionStorage.getItem(seatKey(code));
  const seat = saved ? JSON.parse(saved) : { name, seatToken: null };
  return sendSigned(accessToken => ({ type: 'JoinRoom', code, ...seat, accessToken }));
}

/** Go back to the lobby. The server treats it like a lost connection. */
export function leaveRoom(): void {
  const old = socket;
  setRoomInAddress(null);
  useStore.setState(INITIAL);
  connect();
  old?.close();
}
