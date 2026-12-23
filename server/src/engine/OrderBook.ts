// =============================================================================
// server/src/engine/OrderBook.ts
//
// The Order Book — the central data structure of any exchange.
//
// WHAT IS AN ORDER BOOK?
//   An order book is a real-time list of all outstanding buy and sell offers
//   for a single instrument (in our case, the "sum" of the card game).
//   It is the exchange's memory: every limit order that hasn't yet been
//   matched or cancelled is held here.
//
// WHAT THIS FILE IS NOT:
//   This file does NOT decide when orders match each other. That is the
//   MatchingEngine (Chunk 2). This file is pure storage + querying. The
//   separation of concerns is deliberate:
//     - OrderBook: answers "what orders exist and where?"
//     - MatchingEngine: answers "should these two orders trade?"
//   On real exchanges these are also separate subsystems.
//
// THE TWO-INDEX DESIGN:
//
//   PRIMARY INDEX — organized by price level:
//     bids: Map<price, Order[]>   (buy orders, price → FIFO queue)
//     asks: Map<price, Order[]>   (sell orders, price → FIFO queue)
//
//     Using a Map means O(log n) price-level lookup. Within each price
//     level, orders are stored in an array used as a FIFO queue — the
//     first order in the array is the first that will be filled.
//     This queue IS price-time priority for that level.
//
//   SECONDARY INDEX — organized by order ID:
//     ordersById: Map<orderId, Order>
//
//     Purpose: O(1) order lookup for cancellations. Without this, cancelling
//     an order would require scanning every price level to find the order —
//     O(n) where n is total orders. With the secondary index, it's O(1)
//     to find the order, then O(k) to remove it from its price-level queue
//     where k is the number of orders at that specific price.
//
//     This "secondary index" pattern is identical to a database index on a
//     non-primary-key column. It trades memory for speed.
//
// BEST BID / BEST ASK CACHING:
//   We maintain _bestBid and _bestAsk as separate variables rather than
//   computing them on every query. getBestBid() is called constantly —
//   by the matching engine, by bots, by the UI. If we scanned the entire
//   Map on every call, that's O(n) per call. With caching it's O(1).
//   We update the cache on every insert and cancel.
// =============================================================================

import { Order, Side, DepthLevel, OrderType } from '@click-trading/shared';

export class OrderBook {

  // ---------------------------------------------------------------------------
  // PRIMARY INDEX: price level → FIFO queue of orders
  //
  // Why Map<number, Order[]> and not a sorted array?
  //   - Map gives O(log n) price lookup vs O(log n) binary search in an array,
  //     but with O(1) amortised insert/delete of price levels.
  //   - The real reason: price levels are the natural unit of the order book.
  //     When a market data feed sends an update, it says "price 33 now has
  //     15 units" — not "order #xyz was placed." Our Map directly mirrors
  //     that abstraction.
  //
  // Why Order[] as a queue (not a Set or linked list)?
  //   - Array push/shift is O(1)/O(n), but our queues are typically very short
  //     (1–10 orders per level in this simulation). Array is fine.
  //   - A real exchange might use a doubly-linked list for O(1) cancel in the
  //     middle of the queue. We use the secondary index to find the element,
  //     then splice — O(k) where k = queue length at that level.
  // ---------------------------------------------------------------------------
  private bids: Map<number, Order[]> = new Map();
  private asks: Map<number, Order[]> = new Map();

  // ---------------------------------------------------------------------------
  // SECONDARY INDEX: O(1) lookup by order ID
  //
  // Stores a reference to the same Order object that lives in the primary index.
  // Mutating the Order through this reference mutates it everywhere — they
  // point to the same object in memory. This is intentional: when the matching
  // engine updates order.filled, both indexes reflect the change automatically.
  // ---------------------------------------------------------------------------
  private ordersById: Map<string, Order> = new Map();

  // ---------------------------------------------------------------------------
  // BEST PRICE CACHE
  //
  // _bestBid: the highest price with at least one open bid order.
  // _bestAsk: the lowest price with at least one open ask order.
  //
  // Updated on every insert and cancel. Never stale — we always update
  // synchronously before returning from insertOrder / cancelOrder.
  //
  // The spread = _bestAsk - _bestBid. If they cross (bestBid >= bestAsk),
  // that means two orders should have matched — the MatchingEngine's job.
  // ---------------------------------------------------------------------------
  private _bestBid: number | null = null;
  private _bestAsk: number | null = null;


  // ===========================================================================
  // INSERT ORDER
  // ===========================================================================

  /**
   * Add a new limit order to the book.
   *
   * ONLY limit orders are inserted. Market orders bypass the book entirely
   * and go straight to the MatchingEngine (Chunk 2). This distinction is
   * fundamental: the book holds RESTING orders (things people are willing
   * to trade IF someone meets their price). Market orders express "fill me
   * NOW at any price" — there is nothing to "rest."
   *
   * STEPS:
   *   1. Validate the order (limit order, valid price, not a duplicate ID)
   *   2. Get or create the price-level queue
   *   3. Push order to the back of the queue (FIFO → time priority)
   *   4. Register in secondary index
   *   5. Update best bid/ask cache
   *
   * TIME COMPLEXITY: O(1) amortised (Map lookup + array push + cache update)
   */
  insertOrder(order: Order): void {
    // Guard: market orders must not enter the book.
    // They will be handled by MatchingEngine.executeMarketOrder() in Chunk 2.
    if (order.type === 'market') {
      throw new Error(
        `[OrderBook] Cannot insert market order "${order.id}". ` +
        `Market orders must be passed to MatchingEngine — they execute ` +
        `immediately against resting limit orders rather than resting in the book.`
      );
    }

    // Guard: limit orders must have a price.
    if (order.price === null || order.price === undefined) {
      throw new Error(
        `[OrderBook] Limit order "${order.id}" has no price. ` +
        `Every limit order must specify the price at which it rests.`
      );
    }

    // Guard: no duplicate IDs. An order ID is a unique event in the system.
    if (this.ordersById.has(order.id)) {
      throw new Error(
        `[OrderBook] Order "${order.id}" already exists. Order IDs must be unique.`
      );
    }

    // Select the correct side of the book.
    const book = order.side === 'bid' ? this.bids : this.asks;

    // Get or create the price-level queue.
    // If no orders exist at this price yet, create a new empty array (queue).
    if (!book.has(order.price)) {
      book.set(order.price, []);
    }

    // Push to the BACK of the queue.
    // This enforces time priority: earlier orders are at index 0 and will be
    // filled first. Later orders are appended and wait their turn.
    book.get(order.price)!.push(order);

    // Register in the secondary index.
    this.ordersById.set(order.id, order);

    // Update the best price cache.
    this.updateBestPriceOnInsert(order.side, order.price);
  }


  // ===========================================================================
  // CANCEL ORDER
  // ===========================================================================

  /**
   * Remove a resting order from the book.
   *
   * Returns true if the cancel succeeded, false if the order wasn't found
   * or was already terminal (filled or cancelled).
   *
   * STEPS:
   *   1. Look up order by ID in secondary index — O(1)
   *   2. Validate it can be cancelled (not already filled/cancelled)
   *   3. Find and remove from the price-level queue — O(k) where k = queue length
   *   4. If price level is now empty, remove the level from the Map
   *   5. If the cancelled order was at the best price, recompute best price — O(m)
   *      where m = remaining price levels (rare: only happens at best price)
   *   6. Update order status
   *   7. Remove from secondary index
   *
   * TIME COMPLEXITY:
   *   O(1) lookup + O(k) removal from queue + O(m) best-price recompute (if at best)
   *   In practice: nearly O(1) because price-level queues are short.
   */
  cancelOrder(orderId: string): boolean {
    // Step 1: O(1) lookup via secondary index.
    const order = this.ordersById.get(orderId);

    // Not found — return false (idempotent, caller can ignore).
    if (!order) {
      return false;
    }

    // Already in a terminal state — nothing to cancel.
    if (order.status === 'filled' || order.status === 'cancelled') {
      return false;
    }

    // Limit orders must have a price (market orders can't be in the book).
    const price = order.price!;
    const book = order.side === 'bid' ? this.bids : this.asks;
    const queue = book.get(price);

    if (queue) {
      // Find the order's position in the queue and remove it.
      // splice(index, 1) removes exactly one element at that index.
      // This is O(k) where k = number of orders at this price level.
      const idx = queue.findIndex(o => o.id === orderId);
      if (idx !== -1) {
        queue.splice(idx, 1);
      }

      // If the price level is now empty, remove it entirely from the Map.
      // This keeps the Map clean — we never want empty queues lingering,
      // as they would pollute the depth snapshot and confuse best-price logic.
      if (queue.length === 0) {
        book.delete(price);

        // If we just emptied the best bid or ask level, recompute.
        // This is the one case where best-price update is O(m).
        this.recomputeBestPriceAfterLevelRemoved(order.side, price);
      }
    }

    // Mark the order as cancelled.
    order.status = 'cancelled';

    // Remove from secondary index — a cancelled order can't be cancelled again.
    this.ordersById.delete(orderId);

    return true;
  }


  /**
   * Cancel every resting order and return them. Leaves the book empty.
   * Used when a trading window closes (Decision 12). Exchanges call this a
   * "mass cancel".
   */
  cancelAll(): Order[] {
    const orders = Array.from(this.ordersById.values());
    orders.forEach(order => this.cancelOrder(order.id));
    return orders;
  }


  // ===========================================================================
  // QUERY METHODS
  // ===========================================================================

  /** The highest price a buyer is currently willing to pay. O(1). */
  getBestBid(): number | null {
    return this._bestBid;
  }

  /** The lowest price a seller is currently willing to accept. O(1). */
  getBestAsk(): number | null {
    return this._bestAsk;
  }

  /**
   * The bid-ask spread: bestAsk - bestBid.
   *
   * The spread is the market maker's theoretical profit per round-trip trade
   * (buy at the bid, sell at the ask). A tighter spread means more competition
   * between market makers. A wider spread means less liquidity.
   *
   * In a perfectly efficient market with no information asymmetry, the spread
   * converges toward zero. In practice, it reflects:
   *   1. Inventory risk (holding a position that might move against you)
   *   2. Adverse selection risk (trading against someone with better information)
   *   3. Fixed costs (exchange fees, operational costs)
   *
   * Returns null if either side of the book is empty.
   */
  getSpread(): number | null {
    if (this._bestBid === null || this._bestAsk === null) return null;
    return this._bestAsk - this._bestBid;
  }

  /**
   * The mid-price: (bestBid + bestAsk) / 2.
   *
   * The mid-price is the canonical "fair value" estimate when you have
   * no other information. Every market maker anchors their pricing around
   * the mid. Bots quote as: mid - halfSpread for bids, mid + halfSpread for asks.
   *
   * When a card is revealed, the bots will update their fair value estimate
   * (via EVCalculator) and then re-center their quotes around the new mid.
   *
   * Returns null if either side of the book is empty.
   */
  getMid(): number | null {
    if (this._bestBid === null || this._bestAsk === null) return null;
    return (this._bestBid + this._bestAsk) / 2;
  }

  /**
   * Returns the top N price levels for one side of the book, aggregated.
   *
   * "Top" means: for bids, the highest prices (most willing buyers first).
   *              for asks, the lowest prices (cheapest sellers first).
   *
   * This is what gets rendered as the order book ladder in the UI.
   * It's also what gets sent in OrderBookSnapshot and OrderBookDelta messages.
   *
   * WHY AGGREGATE?
   *   The raw book stores individual orders. The display (and market data)
   *   shows totals per price level. This hides individual order sizes
   *   (protecting trader privacy) and is more useful at a glance.
   *
   * TIME COMPLEXITY: O(m log m) where m = number of distinct price levels.
   *   We sort the price levels array each call. For our simulation (< 50 levels),
   *   this is negligible. A production system would maintain a sorted structure.
   *
   * @param side  'bid' or 'ask'
   * @param levels  How many price levels to return (e.g. 5 = top 5 levels)
   */
  getDepth(side: Side, levels: number): DepthLevel[] {
    const book = side === 'bid' ? this.bids : this.asks;

    // Extract all price levels as a number array.
    const prices = Array.from(book.keys());

    // Sort: bids descending (best = highest first), asks ascending (best = lowest first).
    if (side === 'bid') {
      prices.sort((a, b) => b - a);
    } else {
      prices.sort((a, b) => a - b);
    }

    // Take only the top `levels` prices, then map each to a DepthLevel.
    return prices.slice(0, levels).map(price => {
      const orders = book.get(price)!;

      // Total remaining (unfilled) size at this level.
      // We subtract `filled` because a partially-filled order still occupies
      // space in the queue — its remaining size is what the market sees.
      const totalSize = orders.reduce(
        (sum, o) => sum + (o.size - o.filled),
        0
      );

      return {
        price,
        totalSize,
        orderCount: orders.length,
      };
    });
  }

  /**
   * Returns the raw FIFO queue of orders at a specific price level.
   *
   * Used by the MatchingEngine to access resting orders for filling.
   * The array is ordered by arrival time — index 0 is filled first.
   *
   * Returns empty array if no orders exist at that price.
   */
  getOrdersAtLevel(side: Side, price: number): Order[] {
    const book = side === 'bid' ? this.bids : this.asks;
    return book.get(price) ?? [];
  }

  /**
   * Returns a full snapshot of both sides of the book.
   *
   * Used when a client first connects (to send MsgOrderBookSnapshot).
   * After this, only deltas (MsgOrderBookDelta) are sent — more efficient.
   *
   * @param levels  Depth of book to include (default 10 levels per side)
   */
  getSnapshot(levels: number = 10): {
    bids: DepthLevel[];
    asks: DepthLevel[];
    bestBid: number | null;
    bestAsk: number | null;
    spread: number | null;
    mid: number | null;
  } {
    return {
      bids: this.getDepth('bid', levels),
      asks: this.getDepth('ask', levels),
      bestBid: this._bestBid,
      bestAsk: this._bestAsk,
      spread: this.getSpread(),
      mid: this.getMid(),
    };
  }

  /**
   * Returns an order by ID (from secondary index).
   * Used by the MatchingEngine to update filled amounts after a trade.
   */
  getOrderById(orderId: string): Order | undefined {
    return this.ordersById.get(orderId);
  }

  /** All resting orders belonging to one participant, oldest first. */
  getOrdersByOwner(ownerId: string): Order[] {
    return Array.from(this.ordersById.values()).filter(o => o.ownerId === ownerId);
  }

  /** Total number of resting orders in the book (both sides). */
  getTotalOrderCount(): number {
    return this.ordersById.size;
  }

  /**
   * Remove a fully-filled order from both indexes and clean up its price level.
   * Called by the MatchingEngine after setting order.status = 'filled'.
   *
   * WHY NOT REUSE cancelOrder()?
   *   cancelOrder() sets order.status = 'cancelled'. A filled order must stay
   *   as 'filled' — the status is part of the audit trail (the PositionTracker
   *   and PnL engine distinguish between cancelled and filled to compute PnL).
   *   We need the same structural cleanup (remove from queue, clean up empty
   *   level, update best price) without the status change.
   *
   * IMPORTANT INVARIANT:
   *   The MatchingEngine must set order.status = 'filled' BEFORE calling this.
   *   This method trusts that the status is already correct.
   *
   * TIME COMPLEXITY: Same as cancelOrder — O(1) index lookup + O(k) splice.
   */
  removeFulfilledOrder(orderId: string): void {
    const order = this.ordersById.get(orderId);
    if (!order) return;

    const price = order.price!;
    const book = order.side === 'bid' ? this.bids : this.asks;
    const queue = book.get(price);

    if (queue) {
      const idx = queue.findIndex(o => o.id === orderId);
      if (idx !== -1) queue.splice(idx, 1);

      if (queue.length === 0) {
        book.delete(price);
        this.recomputeBestPriceAfterLevelRemoved(order.side, price);
      }
    }

    // Remove from secondary index. The order object itself still exists
    // in memory (referenced by Trade objects), but it no longer lives in
    // the book — it cannot be cancelled or filled again.
    this.ordersById.delete(orderId);
  }


  // ===========================================================================
  // PRIVATE HELPERS
  // ===========================================================================

  /**
   * Update the best bid or ask cache after an insert.
   *
   * For bids: if the new price is higher than the current best, it becomes best.
   * For asks: if the new price is lower than the current best, it becomes best.
   *
   * This is O(1) — just a comparison and possible assignment.
   */
  private updateBestPriceOnInsert(side: Side, price: number): void {
    if (side === 'bid') {
      if (this._bestBid === null || price > this._bestBid) {
        this._bestBid = price;
      }
    } else {
      if (this._bestAsk === null || price < this._bestAsk) {
        this._bestAsk = price;
      }
    }
  }

  /**
   * Recompute the best bid or ask after a price level has been entirely removed.
   *
   * This is the slow path — O(m) where m = remaining price levels. It only
   * triggers when:
   *   (a) a cancel empties the last order at the current best price level.
   *   (b) the matching engine fills all orders at the best price level.
   *
   * In practice, this is rare. The fast path (updateBestPriceOnInsert) runs
   * much more often.
   *
   * Implementation: spread the Map's keys into an array, find the max/min.
   * For our simulation (< 50 levels), this is O(50) = negligible.
   * A production system might use a sorted set or a min/max heap here.
   */
  private recomputeBestPriceAfterLevelRemoved(side: Side, removedPrice: number): void {
    if (side === 'bid') {
      // Only recompute if we removed the best bid.
      if (removedPrice !== this._bestBid) return;
      const remainingPrices = Array.from(this.bids.keys());
      this._bestBid = remainingPrices.length > 0
        ? Math.max(...remainingPrices)
        : null;
    } else {
      if (removedPrice !== this._bestAsk) return;
      const remainingPrices = Array.from(this.asks.keys());
      this._bestAsk = remainingPrices.length > 0
        ? Math.min(...remainingPrices)
        : null;
    }
  }
}
