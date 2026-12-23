// Used by the demos only: a stand-in for the browser, without a network.

import { ServerMessage, Side, Trade } from '@click-trading/shared';
import { Bot } from './bots/Bot';
import { CardGame } from './game/CardGame';
import { expectedSum } from './game/EVCalculator';
import { GameSession, PLAYER_ID } from './server/GameSession';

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
  trades: Trade[] = [];
  orderIds = new Set<string>();
  readonly session: GameSession;

  constructor(bots: Bot[], dealGame?: () => CardGame) {
    this.session = new GameSession(m => this.receive(m), dealGame, bots);
    this.session.sendFullState();
  }

  private receive(m: ServerMessage): void {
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
      case 'TradeExecuted':
        this.trades.push(m.trade);
        break;
      case 'OrderUpdate':
        if (m.order.status === 'open' || m.order.status === 'partial') this.orderIds.add(m.order.id);
        else this.orderIds.delete(m.order.id);
        break;
      case 'PositionUpdate':
        this.position = m.position;
        this.totalPnL = m.totalPnL;
        break;
      case 'GameStateUpdate':
        this.ev = expectedSum(m.revealedCards, m.hiddenCount); // not sent: work it out
        this.phase = m.phase;
        break;
    }
  }

  bestBid = () => (this.bids.size ? Math.max(...this.bids.keys()) : null);
  bestAsk = () => (this.asks.size ? Math.min(...this.asks.keys()) : null);
  market = (side: Side, size: number) =>
    this.session.placeOrder(PLAYER_ID, { side, orderType: 'market', price: null, size });
  cancelMine = () =>
    [...this.orderIds].forEach(id => this.session.cancelOrder(PLAYER_ID, id));
}
