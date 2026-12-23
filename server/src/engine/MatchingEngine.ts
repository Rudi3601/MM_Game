// =============================================================================
// server/src/engine/MatchingEngine.ts
//
// The Matching Engine — decides when orders trade and produces Trade records.
//
// WHAT THIS FILE IS:
//   The matching engine is the beating heart of any exchange. It receives
//   incoming orders and answers: "does this order cross with anything resting
//   in the book? If so, at what price, for how much, and in what order?"
//
// WHAT THIS FILE IS NOT:
//   It does not store orders (that's OrderBook). It does not communicate with
//   clients (that's the WebSocket server, Chunk 5). It does not track PnL
//   (that's PositionTracker, Chunk 3). It only produces Trade objects.
//
// THE MATCHING RULE: PRICE-TIME PRIORITY
//   The matching engine enforces two rules simultaneously:
//
//   1. PRICE PRIORITY: Better-priced orders fill first.
//      A resting ask at 33 fills before a resting ask at 35. The matching
//      engine always starts at the best available price and walks outward.
//
//   2. TIME PRIORITY: At the same price, earlier orders fill first.
//      If two asks are both at 35, the one that arrived first fills first.
//      This is enforced by the FIFO queue in OrderBook — index 0 is always
//      the earliest order at that price level.
//
//   Together: price-time priority. This is the rule at NYSE, Nasdaq, CME,
//   and virtually every major electronic exchange in the world.
//
// THE PASSIVE PRICING RULE:
//   Every trade executes at the RESTING order's price, not the incoming order's.
//
//   Example: resting ask at 33. Incoming bid at 36 (willing to pay up to 36).
//   Trade executes at 33 — the passive (resting) order's price.
//   The aggressive bidder pays 33 even though they offered 36.
//   This "price improvement" for the aggressor is the reward for providing
//   resting liquidity — it makes the passive side's pricing competitive.
//
//   Why? Because the resting order was there first. The exchange honours
//   the price they specified. The aggressor benefits (pays less than expected).
//   This incentive structure is why market makers bother to post quotes at all.
//
// WHAT processOrder() RETURNS:
//   An array of Trade objects — one per individual fill event. A single large
//   incoming order can produce multiple trades if it sweeps across multiple
//   resting orders or multiple price levels.
//
//   The caller (game server) broadcasts each Trade to all clients, updates
//   positions, and recomputes PnL.
// =============================================================================

import { Order, Trade, Side } from '@click-trading/shared';
import { OrderBook } from './OrderBook';

// ---------------------------------------------------------------------------
// Trade ID generator
// In production you'd use a UUID library. Here we use a simple counter.
// ---------------------------------------------------------------------------
let tradeCounter = 0;
function newTradeId(): string {
  tradeCounter++;
  return `trd_${String(tradeCounter).padStart(4, '0')}`;
}

export class MatchingEngine {

  // The matching engine holds a reference to the order book.
  // It reads from it (getOrdersAtLevel, getBestBid/Ask) and
  // writes to it (removeFulfilledOrder) as orders are filled.
  //
  // Dependency injection: we pass the book in rather than creating it here.
  // This means tests can supply a known book state and verify the output.
  // It also means one book can theoretically be used with different matching
  // rule engines (FIFO vs pro-rata) without changing the book itself.
  private book: OrderBook;

  constructor(book: OrderBook) {
    this.book = book;
  }


  // ===========================================================================
  // processOrder — the main entry point
  // ===========================================================================

  /**
   * Process an incoming order. Matches it against resting orders where
   * possible, then (for limit orders) inserts any unfilled remainder.
   *
   * DECISION: What happens to a crossing limit order's remainder?
   *   If a limit bid at 36 sweeps through asks at 33, 34, 35 but only
   *   partially fills (say 7 of 10 units), the remaining 3 units rest in
   *   the book as a bid at 36. This is standard exchange behaviour.
   *   (The alternative — cancel the remainder — is called IOC: Immediate
   *   or Cancel. We decided against IOC in Decision 4.)
   *
   * @param order  The incoming order (not yet in the book)
   * @returns      All Trade objects produced by this order's matching
   */
  processOrder(order: Order): Trade[] {
    if (order.type === 'market') {
      return this.matchMarketOrder(order);
    } else {
      return this.matchLimitOrder(order);
    }
  }


  /**
   * Would this order trade against a resting order from the same owner?
   *
   * Walks the opposite side exactly as matching would, but changes nothing.
   * It stops where the order would be filled, so an order that is used up by
   * other people's quotes before reaching your own is still allowed.
   *
   * Exchanges call this "self-match prevention". Trading with yourself prints
   * volume and a price without any real change of ownership (a "wash trade"),
   * which is illegal in real markets.
   */
  wouldSelfTrade(order: Order): boolean {
    const oppositeSide: Side = order.side === 'bid' ? 'ask' : 'bid';
    let remaining = order.size - order.filled;

    for (const { price } of this.book.getDepth(oppositeSide, Infinity)) {
      const crosses = order.price === null // market orders cross everything
        || (order.side === 'bid' ? order.price >= price : order.price <= price);
      if (!crosses) return false;

      for (const resting of this.book.getOrdersAtLevel(oppositeSide, price)) {
        if (resting.ownerId === order.ownerId) return true;
        remaining -= resting.size - resting.filled;
        if (remaining <= 0) return false;
      }
    }
    return false;
  }


  // ===========================================================================
  // LIMIT ORDER MATCHING
  // ===========================================================================

  /**
   * Match a limit order against the book.
   *
   * A limit order "crosses the spread" when:
   *   Incoming BID price >= bestAsk  (willing to pay at least as much as
   *                                   the cheapest seller is asking)
   *   Incoming ASK price <= bestBid  (willing to sell for at most as much
   *                                   as the highest buyer is bidding)
   *
   * When crossing occurs, the matching engine fills the order against resting
   * orders, level by level, until:
   *   (a) the incoming order is fully filled, OR
   *   (b) the next level would no longer cross the incoming order's price
   *
   * Any remaining unfilled size is inserted into the book as a resting order.
   */
  private matchLimitOrder(order: Order): Trade[] {
    const trades: Trade[] = [];

    // Determine which side of the book to sweep against.
    // If we're buying (bid), we sweep the ask side (sellers).
    // If we're selling (ask), we sweep the bid side (buyers).
    const oppositeSide: Side = order.side === 'bid' ? 'ask' : 'bid';

    // Walk through the opposite side level by level, from best price outward.
    // We stop when:
    //   - The order is fully filled (order.filled === order.size)
    //   - The next level price no longer crosses our limit price
    //   - There are no more resting orders on that side
    while (order.filled < order.size) {
      const bestOppositePrice = oppositeSide === 'ask'
        ? this.book.getBestAsk()
        : this.book.getBestBid();

      // No liquidity left on the opposite side — stop matching.
      if (bestOppositePrice === null) break;

      // Check if the current best price still crosses our limit.
      // For a bid: we only fill against asks at or below our limit price.
      // For an ask: we only fill against bids at or above our limit price.
      const doesCross = order.side === 'bid'
        ? order.price! >= bestOppositePrice   // bid limit >= ask price
        : order.price! <= bestOppositePrice;  // ask limit <= bid price

      if (!doesCross) break;

      // Sweep this price level — fill as many resting orders as possible.
      const levelTrades = this.sweepLevel(order, oppositeSide, bestOppositePrice);
      trades.push(...levelTrades);
    }

    // If the order has remaining unfilled size, insert it as a resting order.
    // Update status to reflect partial fill before insertion.
    const remaining = order.size - order.filled;
    if (remaining > 0) {
      if (order.filled > 0) {
        // Partially filled — update status before it rests in the book.
        order.status = 'partial';
      }
      // insertOrder sets status to 'open' implicitly (the order already has
      // status: 'open' from creation, or 'partial' if partially filled).
      // Either way, it now becomes a resting order.
      this.book.insertOrder(order);
    }

    return trades;
  }


  // ===========================================================================
  // MARKET ORDER MATCHING
  // ===========================================================================

  /**
   * Execute a market order immediately against the best available prices.
   *
   * A market order has no price limit — it takes whatever is available.
   * It sweeps through the opposite side level by level until:
   *   (a) fully filled, OR
   *   (b) the book on that side is exhausted (no more resting orders)
   *
   * RISK: MARKET ORDER IN A THIN BOOK
   *   If the book has very little liquidity, a market order will fill at
   *   increasingly bad prices as it sweeps through levels. In an extreme
   *   case (book fully exhausted), it leaves a partial fill with no
   *   remaining liquidity.
   *
   *   On real exchanges, some allow "market orders with a price cap" to
   *   protect against this. We don't implement this — market orders here
   *   fill at any price.
   *
   * Market orders DO NOT rest in the book — if unfilled size remains after
   * sweeping all available levels, the remainder is simply lost (not inserted).
   * The status is set to 'partial' if partially filled, 'filled' if complete.
   */
  private matchMarketOrder(order: Order): Trade[] {
    const trades: Trade[] = [];
    const oppositeSide: Side = order.side === 'bid' ? 'ask' : 'bid';

    while (order.filled < order.size) {
      const bestOppositePrice = oppositeSide === 'ask'
        ? this.book.getBestAsk()
        : this.book.getBestBid();

      // Book exhausted — market order partially filled (or not at all).
      if (bestOppositePrice === null) break;

      const levelTrades = this.sweepLevel(order, oppositeSide, bestOppositePrice);
      trades.push(...levelTrades);
    }

    // Update final status. Market orders never rest in the book.
    if (order.filled === order.size) {
      order.status = 'filled';
    } else if (order.filled > 0) {
      order.status = 'partial';
      // In a real system we might log a warning here: market order could not
      // be fully filled due to insufficient liquidity.
    }
    // If order.filled === 0 (no liquidity at all), status stays 'open'.
    // The caller can check order.filled to detect this case.

    return trades;
  }


  // ===========================================================================
  // LEVEL SWEEP
  // ===========================================================================

  /**
   * Fill the incoming (aggressor) order against all resting orders at one
   * specific price level, in FIFO order (price-time priority).
   *
   * This is the innermost loop of the matching engine. It handles:
   *   - Multiple resting orders at the same price level (FIFO)
   *   - Partial fills on both the aggressor and passive sides
   *   - Cleanup of fully-filled resting orders
   *
   * THE PASSIVE PRICING RULE IN ACTION:
   *   The `price` parameter passed here is the RESTING order's price — the
   *   price at which the level sits in the book. All trades at this level
   *   execute at this price, regardless of what price the aggressor specified.
   *
   * @param aggressor     The incoming order being matched
   * @param passiveSide   Which side of the book to fill against
   * @param price         The price of this level (passive pricing)
   * @returns             All trades produced at this level
   */
  private sweepLevel(aggressor: Order, passiveSide: Side, price: number): Trade[] {
    const trades: Trade[] = [];

    // Get the FIFO queue at this price level.
    // This is a direct reference to the internal array in OrderBook.
    // We work through it front-to-back (index 0 first = time priority).
    const queue = this.book.getOrdersAtLevel(passiveSide, price);

    // Process orders in the queue until:
    //   - The aggressor is fully filled, OR
    //   - The queue at this level is exhausted
    //
    // We use a while loop with queue[0] rather than forEach because we
    // may remove elements from the front of the queue mid-iteration.
    while (queue.length > 0 && aggressor.filled < aggressor.size) {
      const passive = queue[0]; // earliest-arriving resting order

      // Skip orders that somehow ended up in the queue but are already terminal.
      // This shouldn't happen under normal operation but is a safety guard.
      if (passive.status === 'filled' || passive.status === 'cancelled') {
        queue.shift();
        continue;
      }

      // Fill size = minimum of what the aggressor still needs and what the
      // passive order still has available.
      //
      // This handles the case where:
      //   - The passive order is LARGER than what the aggressor needs:
      //     → aggressor fully fills, passive is partially filled and stays in queue
      //   - The aggressor is LARGER than the passive order:
      //     → passive fully fills and is removed, aggressor continues to next order
      //   - They're equal:
      //     → both fully fill simultaneously
      const passiveRemaining = passive.size - passive.filled;
      const aggressorRemaining = aggressor.size - aggressor.filled;
      const fillSize = Math.min(aggressorRemaining, passiveRemaining);

      // Create the trade record.
      // Price = the resting (passive) order's price. This is passive pricing.
      const trade = this.createTrade(aggressor, passive, price, fillSize);
      trades.push(trade);

      // Update filled amounts on both orders.
      aggressor.filled += fillSize;
      passive.filled += fillSize;

      // Update the aggressor's status.
      if (aggressor.filled === aggressor.size) {
        aggressor.status = 'filled';
      } else {
        aggressor.status = 'partial';
      }

      // Handle the passive order's new state.
      if (passive.filled === passive.size) {
        // Passive order fully filled — remove from the book entirely.
        passive.status = 'filled';

        // removeFulfilledOrder handles: remove from queue array, clean up
        // empty price level, update best price cache, remove from ordersById.
        // Note: since `queue` is a reference to the internal array, the splice
        // inside removeFulfilledOrder also updates our local `queue` reference.
        this.book.removeFulfilledOrder(passive.id);
        // queue[0] is now the next resting order (or queue is empty).
      } else {
        // Passive order partially filled — it stays at index 0 of the queue
        // with its updated `filled` amount. The next iteration of the outer
        // loop (sweeping the next level) will skip this level because the
        // aggressor is now fully filled.
        passive.status = 'partial';
        break; // aggressor must be fully filled to reach here (fillSize = aggressorRemaining)
      }
    }

    return trades;
  }


  // ===========================================================================
  // TRADE CREATION
  // ===========================================================================

  /**
   * Create a Trade record from a fill event.
   *
   * The Trade object is the permanent record of what happened.
   * It is what the PnL engine reads to compute realised profit.
   * It is what the UI displays in the "trade tape" (list of recent prints).
   * It is what compliance and risk systems audit.
   *
   * THE AGGRESSOR/PASSIVE SPLIT:
   *   We record BOTH sides explicitly. This allows the PnL engine to:
   *   - Credit the passive side with "earned spread" (maker PnL)
   *   - Charge the aggressive side with "paid spread" (taker cost)
   *   These two perspectives on the same trade are at the core of
   *   PnL attribution in market making.
   */
  private createTrade(
    aggressor: Order,
    passive: Order,
    price: number,
    size: number,
  ): Trade {
    return {
      id: newTradeId(),
      price,
      size,
      aggressorOrderId: aggressor.id,
      aggressorId: aggressor.ownerId,
      aggressorSide: aggressor.side,
      passiveOrderId: passive.id,
      passiveId: passive.ownerId,
      timestamp: Date.now(),
    };
  }
}
