// =============================================================================
// server/src/server/GameSession.ts
//
// One table: any number of players and bots trading the same cards in one book.
// Wires the game, book, matching engine and PnL together. It plays one game, which
// is one round, at a time. Room strings five of them into a session.
//
// This class knows nothing about WebSockets. It takes method calls in and
// pushes ServerMessages out through each player's `send` callback, so it can be
// tested without a network, and bots can trade by calling placeOrder() directly.
//
// PUBLIC AND PRIVATE FEEDS (Decision 21):
//   Everyone receives the same book, trades and cards (market data).
//   Only the owner receives their order updates, positions and rejections.
//   Trades don't say who was involved, as on a real exchange feed.
//
// THE EMPTY-BOOK RULE (Decision 12):
//   When a trading window closes, every resting order is cancelled. Orders are
//   only accepted while trading is open, so each window starts with an empty
//   book. Positions and PnL carry over until the game settles.
//
// UNITS:
//   The game deals in card values, and trading deals in price steps. This class
//   is where the two meet: price = value / step (see targets.ts).
// =============================================================================

import { Card, Contract, MsgPlaceOrder, Order, ServerMessage, Side, Trade } from '@click-trading/shared';
import { OrderBook } from '../engine/OrderBook';
import { MatchingEngine } from '../engine/MatchingEngine';
import { PositionTracker } from '../engine/PositionTracker';
import { CardGame } from '../game/CardGame';
import { Bot } from '../bots/Bot';

type Send = (msg: ServerMessage) => void;

/** A trade, plus how many cards were showing. That fixes the EV at the time. */
export interface RecordedTrade extends Trade {
  cardsShown: number;
}

/**
 * A finished game, with everything needed to score and save it. The true value,
 * the EVs and the trade prices are all in price steps.
 */
export interface SettledGame {
  contract: Contract;
  cards: Card[];
  trueValue: number;
  evs: number[]; // while 0, 1, 2... cards were showing
  trades: readonly RecordedTrade[];
  botIds: string[];
}

export class GameSession {
  private readonly book = new OrderBook();
  private readonly engine = new MatchingEngine(this.book);
  private tracker = new PositionTracker();
  private game: CardGame;
  private orderCounter = 0;

  /** Connected players, and how to reach each one. */
  private readonly players: Map<string, Send> = new Map();

  // Every order this window. The engine updates these same objects, so after a
  // fill we can report the new status even though the book has already
  // forgotten the order.
  private readonly windowOrders: Map<string, Order> = new Map();

  // Every trade this game, with both owners. Never sent to players.
  private trades: RecordedTrade[] = [];

  /**
   * @param dealGame  Creates each new game. Tests pass one with known cards.
   * @param bots      The bots at this table, acting in the order given. None
   *                  means a humans-only table.
   */
  constructor(
    private readonly dealGame: () => CardGame = () => new CardGame(),
    private bots: Bot[] = [],
  ) {
    this.game = this.dealGame();
  }

  /** True from the first trading window until settlement. */
  get inProgress(): boolean {
    const { phase } = this.game.getState();
    return phase === 'trading' || phase === 'revealing';
  }

  /** Change the bots. Only between games, or their old quotes would be stuck. */
  setBots(bots: Bot[]): void {
    if (this.inProgress) throw new Error('Cannot change bots during a game');
    this.bots = bots;
  }

  /** One trader's result, or null until the game has settled. */
  getFinalPnL(ownerId: string): number | null {
    const { trueValue, contract } = this.game.getState();
    if (trueValue === null) return null;
    return this.tracker.getSnapshot(ownerId, trueValue / contract.step).totalPnL;
  }

  /**
   * Seat a player and send them the complete current state. Works mid-game: a
   * newcomer starts flat, and a returning player gets their position back.
   */
  addPlayer(playerId: string, send: Send): void {
    if (this.players.has(playerId) || this.bots.some(bot => bot.id === playerId)) {
      throw new Error(`${playerId} is already at this table`);
    }
    this.players.set(playerId, send);
    send(this.snapshotMessage());
    send(this.gameStateMessage());
    send(this.positionMessage(playerId));
  }

  /**
   * A player has disconnected. Their quotes are pulled, because they can no
   * longer manage them. Their position stays, and settles with the game.
   */
  removePlayer(playerId: string): void {
    this.players.delete(playerId);
    for (const { id } of this.book.getOrdersByOwner(playerId)) {
      this.cancelOrder(playerId, id);
    }
  }

  /** Every trade this game, including who was on each side. Server use only. */
  getTrades(): readonly RecordedTrade[] {
    return this.trades;
  }

  /** The finished game, or null before settlement. Server use only. */
  getSettledGame(): SettledGame | null {
    const { contract, revealedCards, trueValue } = this.game.getState();
    const evs = this.game.getEVHistory();
    if (trueValue === null || evs === null) return null;
    return {
      contract,
      cards: revealedCards,
      trueValue: trueValue / contract.step,
      evs: evs.map(ev => ev / contract.step),
      trades: this.trades,
      botIds: this.bots.map(b => b.id),
    };
  }

  /**
   * Start the game, or deal a new one (with PnL reset) after settlement.
   * Returns false, changing nothing, if a game is already in progress.
   */
  startGame(): boolean {
    if (this.inProgress) return false;
    if (this.game.getState().phase === 'settlement') {
      this.game = this.dealGame();
      this.tracker = new PositionTracker();
      this.trades = [];
    }
    this.game.start();
    this.broadcast(this.gameStateMessage());
    this.sendPositions();
    this.runBots();
    return true;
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
    const { phase, contract, revealedCards } = this.game.getState();
    if (phase !== 'trading') {
      this.reject(ownerId, 'Trading is closed');
      return;
    }
    const { minPrice, maxPrice, step } = contract;
    if (request.price !== null && (request.price < minPrice || request.price > maxPrice)) {
      this.reject(ownerId, `Price must be from ${minPrice * step} to ${maxPrice * step}`);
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
      this.reject(ownerId, 'Order would trade against your own order');
      return;
    }
    this.windowOrders.set(order.id, order);

    const trades = this.engine.processOrder(order);

    // A market order never rests, so whatever didn't fill is cancelled.
    if (order.type === 'market' && order.filled < order.size) {
      order.status = 'cancelled';
    }

    // Send the trades, then the owners' order updates, then the book.
    const changedOrders = new Set([order.id]);
    const changedPrices = new Set<number>();
    for (const trade of trades) {
      this.trades.push({ ...trade, cardsShown: revealedCards.length });
      this.tracker.applyTrade(trade);
      this.sendTrade(trade);
      changedOrders.add(trade.passiveOrderId);
      changedPrices.add(trade.price);
    }
    changedOrders.forEach(id => this.sendOrderUpdate(id));

    const passiveSide: Side = order.side === 'bid' ? 'ask' : 'bid';
    changedPrices.forEach(price => this.sendDelta(passiveSide, price));
    if (this.book.getOrderById(order.id)) this.sendDelta(order.side, order.price!);

    // Sent even without a trade: a new quote moves the mid, which moves
    // everyone's unrealized PnL.
    this.sendPositions();
  }

  /** Cancel a resting order. Owners can only cancel their own. */
  cancelOrder(ownerId: string, orderId: string): void {
    const order = this.book.getOrderById(orderId);
    if (!order || order.ownerId !== ownerId) {
      this.reject(ownerId, `No open order ${orderId}`);
      return;
    }
    this.book.cancelOrder(orderId);
    this.sendOrderUpdate(orderId);
    this.sendDelta(order.side, order.price!);
    this.sendPositions();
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
      this.windowOrders.clear();
      this.broadcast(this.snapshotMessage()); // one empty snapshot beats a delta per level
    }
    this.broadcast(this.gameStateMessage());
    if (before !== after) this.sendPositions();
    if (after === 'trading') this.runBots();
  }

  /**
   * Let each bot act once. Bots run on the clock rather than reacting to every
   * event, so a human has up to a second to hit a quote before it moves.
   */
  private runBots(): void {
    const { contract, currentEV: value } = this.game.getState();
    const currentEV = value / contract.step;
    for (const bot of this.bots) {
      bot.act({
        currentEV,
        minPrice: contract.minPrice,
        maxPrice: contract.maxPrice,
        getBestLevel: side => this.book.getDepth(side, 1)[0] ?? null,
        getPosition: () => this.tracker.getSnapshot(bot.id, currentEV).position,
        getOpenOrders: () => this.book.getOrdersByOwner(bot.id),
        placeOrder: request => this.placeOrder(bot.id, request),
        cancelOrder: orderId => this.cancelOrder(bot.id, orderId),
      });
    }
  }

  private broadcast(msg: ServerMessage): void {
    this.players.forEach(send => send(msg));
  }

  /** Send to one owner. Does nothing for bots and disconnected players. */
  private sendTo(ownerId: string, msg: ServerMessage): void {
    this.players.get(ownerId)?.(msg);
  }

  /** Everyone sees the trade, but each player is told only their own side. */
  private sendTrade(trade: Trade): void {
    const { id, price, size, aggressorSide, timestamp, aggressorId, passiveId } = trade;
    const passiveSide: Side = aggressorSide === 'bid' ? 'ask' : 'bid';
    this.players.forEach((send, playerId) => send({
      type: 'TradeExecuted',
      // Built field by field, so an owner's id can't slip through.
      trade: { id, price, size, aggressorSide, timestamp },
      yourSide: playerId === aggressorId ? aggressorSide
        : playerId === passiveId ? passiveSide
        : null,
    }));
  }

  private sendDelta(side: Side, price: number): void {
    const orders = this.book.getOrdersAtLevel(side, price);
    this.broadcast({
      type: 'OrderBookDelta',
      side,
      price,
      totalSize: orders.reduce((sum, o) => sum + o.size - o.filled, 0),
      orderCount: orders.length,
    });
  }

  /** Report an order's state to its owner. */
  private sendOrderUpdate(orderId: string): void {
    const order = this.windowOrders.get(orderId);
    // Send a copy: the engine keeps changing the original.
    if (order) this.sendTo(order.ownerId, { type: 'OrderUpdate', order: { ...order } });
  }

  private sendPositions(): void {
    this.players.forEach((send, playerId) => send(this.positionMessage(playerId)));
  }

  private reject(ownerId: string, reason: string): void {
    this.sendTo(ownerId, { type: 'Rejected', reason });
  }

  private snapshotMessage(): ServerMessage {
    // Full depth: a client applying deltas must start from every level.
    return { type: 'OrderBookSnapshot', ...this.book.getSnapshot(Infinity) };
  }

  private gameStateMessage(): ServerMessage {
    // currentEV stays on the server: the players have to work it out.
    const { currentEV, ...shown } = this.game.getState();
    return {
      type: 'GameStateUpdate',
      ...shown,
      evHistory: this.game.getEVHistory(),
    };
  }

  private positionMessage(playerId: string): ServerMessage {
    // Value the position at the true value once settled, otherwise at the mid.
    const { trueValue, contract } = this.game.getState();
    const mark = trueValue === null ? this.book.getMid() : trueValue / contract.step;
    const { position, realizedPnL, unrealizedPnL, totalPnL } =
      this.tracker.getSnapshot(playerId, mark ?? 0);

    // With no mark, an open position has no value we can show without giving
    // the EV away. A flat position is worth 0 whatever the mark is.
    const canValue = mark !== null || position === 0;
    return {
      type: 'PositionUpdate',
      position,
      averagePrice: this.tracker.getAveragePrice(playerId),
      realizedPnL,
      unrealizedPnL: canValue ? unrealizedPnL : null,
      totalPnL: canValue ? totalPnL : null,
    };
  }
}
