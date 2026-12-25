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
  DepthLevel, MsgGameStateUpdate, MsgPositionUpdate, MsgTradeExecuted, Order, ServerMessage,
} from '@click-trading/shared';

const TAPE_LENGTH = 50;

/** price → total size. A missing price means nothing is resting there. */
type BookSide = Record<number, number>;

interface State {
  connected: boolean;
  bids: BookSide;
  asks: BookSide;
  game: MsgGameStateUpdate | null;
  position: MsgPositionUpdate | null;
  orders: Record<string, Order>; // the player's resting orders, by id
  tape: MsgTradeExecuted[];      // newest first
  notice: string | null;         // last rejection
  /** The player's own EV guesses, by number of cards shown. Never sent. */
  estimates: Record<number, string>;
}

const INITIAL: State = {
  connected: false,
  bids: {},
  asks: {},
  game: null,
  position: null,
  orders: {},
  tape: [],
  notice: null,
  estimates: {},
};

export const useStore = create<State>()(() => INITIAL);

export function setConnected(connected: boolean): void {
  // Every connection is a new game (Decision 13), so start from a clean slate.
  useStore.setState({ ...INITIAL, connected });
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

    case 'GameStateUpdate': {
      const newGame = msg.phase === 'trading' && state.game?.phase !== 'trading'
        && msg.revealedCards.length === 0;
      return newGame
        ? { game: msg, tape: [], estimates: {}, notice: null }
        : { game: msg };
    }

    case 'PositionUpdate':
      return { position: msg };

    case 'Rejected':
      return { notice: msg.reason };
  }
}
