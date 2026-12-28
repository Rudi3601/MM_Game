// =============================================================================
// client/src/store.ts
//
// The client's copy of server state, held in a Zustand store (Decision 7).
//
// SNAPSHOT + DELTA:
//   The server sends the whole book once, then only the levels that change.
//   applyMessage() replays those changes. It is a pure "message in, new state
//   out" function: the same shape as a Redux reducer, or as a feed handler
//   rebuilding a book from Nasdaq ITCH.
//
// SELECTORS:
//   Components read one slice, e.g. useStore(s => s.position). A component
//   re-renders only when its slice changes, so a book update doesn't redraw
//   the cards. That relies on creating new objects only for what changed.
// =============================================================================

import { create } from 'zustand';
import type {
  DepthLevel, MsgGameStateUpdate, MsgPositionUpdate, MsgRoomState, MsgSessionUpdate,
  MsgTradeExecuted, Order, RoundResult, ServerMessage,
} from '@click-trading/shared';

const TAPE_LENGTH = 50;

/** price → total size. A missing price means nothing is resting there. */
type BookSide = Record<number, number>;

interface State {
  connected: boolean;
  replaced: boolean;             // another tab took over this seat
  myName: string | null;         // unique within the room
  room: MsgRoomState | null;     // null in the lobby
  bids: BookSide;
  asks: BookSide;
  session: MsgSessionUpdate | null;
  game: MsgGameStateUpdate | null; // the current round
  position: MsgPositionUpdate | null;
  orders: Record<string, Order>; // the player's resting orders, by id
  tape: MsgTradeExecuted[];      // newest first
  results: RoundResult[];        // this session, one per round the player finished
  notice: string | null;         // last rejection
  /** The player's own EV guesses, by number of cards shown. Never sent. */
  estimates: Record<number, string>;
}

export const INITIAL: State = {
  connected: false,
  replaced: false,
  myName: null,
  room: null,
  bids: {},
  asks: {},
  session: null,
  game: null,
  position: null,
  orders: {},
  tape: [],
  results: [],
  notice: null,
  estimates: {},
};

export const useStore = create<State>()(() => INITIAL);

/** The player's own entry in the room. */
export const useMe = () => useStore(s => s.room?.players.find(p => p.name === s.myName));

/** Is a round under way? */
export const useRunning = () =>
  useStore(s => s.game?.phase === 'trading' || s.game?.phase === 'revealing');

/** Trading is open, and the player is in this round rather than watching it. */
export function useCanTrade(): boolean {
  const open = useStore(s => s.game?.phase === 'trading');
  const playing = useMe()?.playing ?? false;
  return open && playing;
}

export function setConnected(connected: boolean): void {
  // The server resends everything on joining, so start from a clean slate. Only
  // the EV guesses are kept, because the server never had them, and the session,
  // to know which round they were for.
  useStore.setState(({ replaced, estimates, session }) =>
    ({ ...INITIAL, connected, replaced, estimates, session }));
}

export function setEstimate(cardsShown: number, value: string): void {
  useStore.setState(s => ({ estimates: { ...s.estimates, [cardsShown]: value } }));
}

export function applyMessage(msg: ServerMessage): void {
  useStore.setState(state => reduce(state, msg));
}

const toSide = (levels: DepthLevel[]): BookSide =>
  Object.fromEntries(levels.map(l => [l.price, l.totalSize]));

function reduce(state: State, msg: ServerMessage): Partial<State> {
  switch (msg.type) {
    case 'OrderBookSnapshot':
      return { bids: toSide(msg.bids), asks: toSide(msg.asks) };

    case 'OrderBookDelta': {
      const key = msg.side === 'bid' ? 'bids' : 'asks';
      const side = { ...state[key] };
      if (msg.totalSize === 0) delete side[msg.price];
      else side[msg.price] = msg.totalSize;
      return { [key]: side };
    }

    case 'TradeExecuted':
      return { tape: [msg, ...state.tape].slice(0, TAPE_LENGTH) };

    case 'OrderUpdate': {
      const { order } = msg;
      const orders = { ...state.orders };
      if (order.status === 'open' || order.status === 'partial') orders[order.id] = order;
      else delete orders[order.id];
      return { orders, notice: null };
    }

    case 'SessionUpdate':
      // A new round may have started while we were disconnected.
      return msg.round === state.session?.round
        ? { session: msg } : { session: msg, estimates: {} };

    case 'GameStateUpdate': {
      // No earlier state means we just rejoined, not that a round just began.
      const newRound = state.game !== null && state.game.phase !== 'trading'
        && msg.phase === 'trading' && msg.revealedCards.length === 0;
      return newRound
        ? { game: msg, tape: [], estimates: {}, notice: null }
        : { game: msg };
    }

    case 'PositionUpdate':
      return { position: msg };

    case 'RoomJoined':
      return { myName: msg.name, notice: null };

    case 'RoomState':
      return { room: msg };

    case 'MyResults':
      return { results: msg.results };

    case 'Replaced':
      return { replaced: true };

    case 'Rejected':
      return { notice: msg.reason };
  }
}
