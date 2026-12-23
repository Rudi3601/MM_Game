// =============================================================================
// server/src/server/GameSession.ts
//
// One player's table: wires the game, book, matching engine and PnL together.
//
// This class knows nothing about WebSockets. It takes method calls in and
// pushes ServerMessages out through a `send` callback, so it can be tested
// without a network, and bots can trade by calling placeOrder() directly.
//
// THE EMPTY-BOOK RULE (Decision 12):
//   When a trading window closes, every resting order is cancelled. Orders are
//   only accepted while trading is open, so each window starts with an empty
//   book. Positions and PnL carry over until the game settles.
// =============================================================================

import { MsgPlaceOrder, Order, ServerMessage, Side } from '@click-trading/shared';
import { OrderBook } from '../engine/OrderBook';
import { MatchingEngine } from '../engine/MatchingEngine';
import { PositionTracker } from '../engine/PositionTracker';
import { CardGame } from '../game/CardGame';

export const PLAYER_ID = 'player';

export class GameSession {
  private readonly book = new OrderBook();
  private readonly engine = new MatchingEngine(this.book);
  private tracker = new PositionTracker();
  private game: CardGame;
  private orderCounter = 0;

  // The player's own orders this window. The engine updates these same objects,
  // so after a fill we can report the new status even though the book has
  // already forgotten the order.
  private playerOrders: Map<string, Order> = new Map();

  /**
   * @param send      Delivers a message to the player.
   * @param dealGame  Creates each new game. Tests pass one with known cards.
   */
  constructor(
    private readonly send: (msg: ServerMessage) => void,
    private readonly dealGame: () => CardGame = () => new CardGame(),
  ) {
    this.game = this.dealGame();
  }

  /** Send the complete current state. Called once, when the player connects. */
  sendFullState(): void {
    this.sendSnapshot();
    this.sendGameState();
    this.sendPosition();
  }

  /** Start the game, or deal a new one (with PnL reset) after settlement. */
  startGame(): void {
    const { phase } = this.game.getState();
    if (phase === 'trading' || phase === 'revealing') {
      this.reject('A game is already in progress');
      return;
    }
    if (phase === 'settlement') {
      this.game = this.dealGame();
      this.tracker = new PositionTracker();
    }
    this.game.start();
    this.sendGameState();
    this.sendPosition();
  }

  /** Advance the clock one second. */
  tick(): void {
    this.moveClock(() => this.game.tick());
  }

  /** Skip the rest of the current phase. */
  fastForward(): void {
    this.moveClock(() => this.game.fastForward());
  }

  /** Place an order for the player or a bot. Fields must already be valid. */
  placeOrder(ownerId: string, request: Omit<MsgPlaceOrder, 'type'>): void {
    if (this.game.getState().phase !== 'trading') {
      if (ownerId === PLAYER_ID) this.reject('Trading is closed');
      return;
    }

    this.orderCounter++;
    const order: Order = {
      id: `ord_${this.orderCounter}`,
      side: request.side,
      type: request.orderType,
      price: request.price,
      size: request.size,
      filled: 0,
      ownerId,
      timestamp: Date.now(),
      status: 'open',
    };
    if (this.engine.wouldSelfTrade(order)) {
      if (ownerId === PLAYER_ID) this.reject('Order would trade against your own order');
      return;
    }
    if (ownerId === PLAYER_ID) this.playerOrders.set(order.id, order);

    const trades = this.engine.processOrder(order);

    // A market order never rests, so whatever didn't fill is cancelled.
    if (order.type === 'market' && order.filled < order.size) {
      order.status = 'cancelled';
    }

    // Tell the player about the prints, then their orders, then the book.
    const changedOrders = new Set([order.id]);
    const changedPrices = new Set<number>();
    for (const trade of trades) {
      this.tracker.applyTrade(trade);
      this.send({ type: 'TradeExecuted', trade });
      changedOrders.add(trade.passiveOrderId);
      changedPrices.add(trade.price);
    }
    changedOrders.forEach(id => this.sendOrderUpdate(id));

    const passiveSide: Side = order.side === 'bid' ? 'ask' : 'bid';
    changedPrices.forEach(price => this.sendDelta(passiveSide, price));
    if (this.book.getOrderById(order.id)) this.sendDelta(order.side, order.price!);

    // Sent even without a trade: a new quote moves the mid, which moves
    // unrealized PnL.
    this.sendPosition();
  }

  /** Cancel a resting order. Owners can only cancel their own. */
  cancelOrder(ownerId: string, orderId: string): void {
    const order = this.book.getOrderById(orderId);
    if (!order || order.ownerId !== ownerId) {
      if (ownerId === PLAYER_ID) this.reject(`No open order ${orderId}`);
      return;
    }
    this.book.cancelOrder(orderId);
    this.sendOrderUpdate(orderId);
    this.sendDelta(order.side, order.price!);
    this.sendPosition();
  }

  // ---------------------------------------------------------------------------
  // Private helpers
  // ---------------------------------------------------------------------------

  /** Run a clock action, and clear the book if it closed the trading window. */
  private moveClock(action: () => void): void {
    const before = this.game.getState().phase;
    if (before === 'waiting' || before === 'settlement') return; // clock stopped

    action();

    const after = this.game.getState().phase;
    if (before === 'trading' && after !== 'trading') {
      for (const order of this.book.cancelAll()) this.sendOrderUpdate(order.id);
      this.playerOrders.clear();
      this.sendSnapshot(); // one empty snapshot beats a delta per level
    }
    this.sendGameState();
    if (before !== after) this.sendPosition();
  }

  private sendSnapshot(): void {
    // Full depth: a client applying deltas must start from every level.
    this.send({ type: 'OrderBookSnapshot', ...this.book.getSnapshot(Infinity) });
  }

  private sendDelta(side: Side, price: number): void {
    const orders = this.book.getOrdersAtLevel(side, price);
    this.send({
      type: 'OrderBookDelta',
      side,
      price,
      totalSize: orders.reduce((sum, o) => sum + o.size - o.filled, 0),
      orderCount: orders.length,
    });
  }

  /** Report an order's state, but only if it belongs to the player. */
  private sendOrderUpdate(orderId: string): void {
    const order = this.playerOrders.get(orderId);
    // Send a copy: the engine keeps changing the original.
    if (order) this.send({ type: 'OrderUpdate', order: { ...order } });
  }

  private sendGameState(): void {
    const { phase, revealedCards, hiddenCount, currentEV, timerSeconds } = this.game.getState();
    this.send({
      type: 'GameStateUpdate',
      phase, revealedCards, hiddenCount, currentEV, timerSeconds,
    });
  }

  private sendPosition(): void {
    // Best available estimate of what a unit is worth, in order:
    //   1. The true sum, once the game has settled.
    //   2. The mid, while the book has both sides.
    //   3. The EV. Not the last trade price: overpaying in an empty book would
    //      then raise the mark and show a loss as a profit.
    const { trueSum, currentEV } = this.game.getState();
    const mark = trueSum ?? this.book.getMid() ?? currentEV;
    this.send({ type: 'PositionUpdate', ...this.tracker.getSnapshot(PLAYER_ID, mark) });
  }

  private reject(reason: string): void {
    this.send({ type: 'Rejected', reason });
  }
}
