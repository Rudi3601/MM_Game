// =============================================================================
// server/src/bots/Bot.ts
//
// What every bot is, and what a bot is allowed to see and do.
//
// FAIRNESS:
//   A bot gets only public information (the EV and best quotes) and its own private state (its
//   position and orders), the same as the player. It has no access to hidden
//   cards, the player's position, or the book's internals.
// =============================================================================

import { Contract, DepthLevel, MsgPlaceOrder, Order, Side } from '@click-trading/shared';

/** The lowest and highest price allowed. */
export type PriceLimits = Pick<Contract, 'minPrice' | 'maxPrice'>;

/**
 * A bot's window onto the market, supplied by GameSession. The EV and all prices
 * are in price steps, so a bot doesn't need to know what is being traded.
 */
export interface MarketAccess extends PriceLimits {
  /** Expected result, given the revealed cards. */
  readonly currentEV: number;
  /** Best price on one side and the size there, or null if that side is empty. */
  getBestLevel(side: Side): DepthLevel | null;
  /** This bot's position right now: + = long, - = short. */
  getPosition(): number;
  /** This bot's resting orders. */
  getOpenOrders(): readonly Readonly<Order>[];
  placeOrder(request: Omit<MsgPlaceOrder, 'type'>): void;
  cancelOrder(orderId: string): void;
}

export interface Bot {
  /** Unique owner id, used to attribute its orders and PnL. */
  readonly id: string;
  /** Called when a trading window opens, then once a second while it is open. */
  act(market: MarketAccess): void;
}
