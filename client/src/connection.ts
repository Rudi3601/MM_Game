// =============================================================================
// client/src/connection.ts
//
// Owns the WebSocket. Incoming messages go to the store; components call send().
// It lives outside React because a connection should not depend on what happens
// to be on screen.
// =============================================================================

import type { ClientMessage } from '@click-trading/shared';
import { applyMessage, setConnected } from './store';

const URL = import.meta.env.VITE_SERVER_URL ?? 'ws://127.0.0.1:8080';
const RETRY_MS = 2000;

let socket: WebSocket | null = null;

export function connect(): void {
  socket = new WebSocket(URL);
  socket.onopen = () => setConnected(true);
  socket.onmessage = event => applyMessage(JSON.parse(event.data));
  // Also fires when the first attempt fails, so this covers "server not up yet".
  socket.onclose = () => {
    setConnected(false);
    setTimeout(connect, RETRY_MS);
  };
}

export function send(msg: ClientMessage): void {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(msg));
}
