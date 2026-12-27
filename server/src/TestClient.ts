// Used by the demos only: a stand-in for the browser, without a network.

import { ServerMessage, Side } from '@click-trading/shared';
import { Bot } from './bots/Bot';
import { CardGame } from './game/CardGame';
import { TARGETS } from './game/targets';
import { GameSession } from './server/GameSession';

export const PLAYER_ID = 'player';

/**
 * A minimal client. It sees only the messages a real client would, and rebuilds
 * the book from the snapshot and deltas. The React app does the same.
 */
export class TestClient {
  bids = new Map<number, number>();
  asks = new Map<number, number>();
  position = 0;
  totalPnL: number | null = 0;
  ev = 0;
  phase = 'waiting';
  deltas = 0;
  received: ServerMessage[] = [];
  orderIds = new Set<string>();

  /** Take a seat at a table. */
  constructor(readonly session: GameSession, readonly id: string = PLAYER_ID) {
    session.addPlayer(id, m => this.receive(m));
  }

  /** A new table with one player, as in the single-player game. */
  static solo(bots: Bot[], dealGame?: () => CardGame): TestClient {
    return new TestClient(new GameSession(dealGame, bots));
  }

  /** The server's own record, with owners. A real client can't see this. */
  get trades() {
    return this.session.getTrades();
  }

  private receive(m: ServerMessage): void {
    this.received.push(m);
    switch (m.type) {
      case 'OrderBookSnapshot':
        this.bids = new Map(m.bids.map(l => [l.price, l.totalSize]));
        this.asks = new Map(m.asks.map(l => [l.price, l.totalSize]));
        break;
      case 'OrderBookDelta': {
        this.deltas++;
        const side = m.side === 'bid' ? this.bids : this.asks;
        if (m.totalSize === 0) side.delete(m.price);
        else side.set(m.price, m.totalSize);
        break;
      }
      case 'OrderUpdate':
        if (m.order.status === 'open' || m.order.status === 'partial') this.orderIds.add(m.order.id);
        else this.orderIds.delete(m.order.id);
        break;
      case 'PositionUpdate':
        this.position = m.position;
        this.totalPnL = m.totalPnL;
        break;
      case 'GameStateUpdate':
        // Not sent, so work it out. In price steps, like every price.
        this.ev = TARGETS[m.contract.id].ev(m.revealedCards) / m.contract.step;
        this.phase = m.phase;
        break;
    }
  }

  bestBid = () => (this.bids.size ? Math.max(...this.bids.keys()) : null);
  bestAsk = () => (this.asks.size ? Math.min(...this.asks.keys()) : null);
  market = (side: Side, size: number) =>
    this.session.placeOrder(this.id, { side, orderType: 'market', price: null, size });
  limit = (side: Side, price: number, size: number) =>
    this.session.placeOrder(this.id, { side, orderType: 'limit', price, size });
  cancelMine = () =>
    [...this.orderIds].forEach(id => this.session.cancelOrder(this.id, id));
}
