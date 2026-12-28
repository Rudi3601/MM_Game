// =============================================================================
// shared/src/types.ts
//
// The single source of truth for all data types in the system.
//
// WHY A SHARED TYPES FILE?
//   In a frontend+backend architecture, both sides need to agree on the shape
//   of every message that travels over the WebSocket. Without a shared file,
//   you'd define "Order" in the server and again in the client — and they'd
//   silently drift out of sync (a very common production bug). By importing
//   from the same file, TypeScript guarantees both sides always agree.
//
//   In production systems, this contract is enforced with Protobuf or Apache
//   Avro schemas. Here, TypeScript across a monorepo gives us the same
//   guarantee at zero cost.
// =============================================================================


// =============================================================================
// PRIMITIVE TYPES
// =============================================================================

/**
 * Which side of the book an order lives on.
 *
 * BID = an offer to BUY. "I will pay up to X for Y units."
 *   Bids are sorted highest-to-lowest in the book (the best bid is the
 *   highest price someone is willing to pay).
 *
 * ASK = an offer to SELL. "I will sell Y units for at least X."
 *   Asks are sorted lowest-to-highest (the best ask is the cheapest
 *   someone is willing to sell).
 *
 * The gap between the best bid and best ask is the SPREAD. A market maker's
 * job is to quote both sides and earn that spread over many trades.
 */
export type Side = 'bid' | 'ask';

/**
 * The two order types we support (Decision 4).
 *
 * LIMIT ORDER:
 *   "Fill me at price X or better. If no one is willing, leave the order
 *   resting in the book until someone is."
 *   - Has a specific price.
 *   - Sits in the order book until matched or cancelled.
 *   - The MAKER side of a trade — provides liquidity to the market.
 *   - On real exchanges, makers often pay lower fees or receive rebates
 *     because they add depth to the book.
 *
 * MARKET ORDER:
 *   "Fill me immediately at whatever the best available price is."
 *   - Has NO price — it takes whatever price is offered.
 *   - Immediately matches against resting limit orders.
 *   - The TAKER side of a trade — consumes liquidity.
 *   - On real exchanges, takers pay higher fees.
 *   - Price field will be null for market orders.
 *
 * IMPORTANT: Market orders do NOT enter the order book. They go straight to
 * the MatchingEngine, which fills them against existing limit orders.
 * That is why OrderBook.insertOrder() rejects market orders — see OrderBook.ts.
 */
export type OrderType = 'limit' | 'market';

/**
 * The lifecycle states an order moves through.
 *
 *  OPEN → PARTIAL → FILLED  (fully executed over one or more trades)
 *  OPEN → CANCELLED          (player or bot cancelled before fill)
 *  OPEN → PARTIAL → CANCELLED (partially filled then cancelled)
 *
 * "Partial" matters because a large order (e.g. size 20) may be matched
 * against several smaller orders at the same price level over time.
 * On real exchanges, the unfilled remainder stays in the book as a
 * separate resting order until cancelled or filled.
 */
export type OrderStatus = 'open' | 'partial' | 'filled' | 'cancelled';


// =============================================================================
// ORDER
// The fundamental unit of the order book.
// =============================================================================

/**
 * A single order placed by the player or a bot.
 *
 * DATA STRUCTURE NOTE:
 *   Orders are immutable after creation EXCEPT for:
 *   - `filled`  — increases as the order is matched
 *   - `status`  — transitions as the order is filled or cancelled
 *
 *   All other fields (price, size, side, type, ownerId, timestamp) are set
 *   at creation and never change. This immutability makes the system easier
 *   to reason about — you can always reconstruct the history from events.
 */
export interface Order {
  /** Unique identifier for this order. Format: "ord_<timestamp>_<random>". */
  id: string;

  /** Buy side (bid) or sell side (ask). */
  side: Side;

  /** Limit (resting) or market (immediate). */
  type: OrderType;

  /**
   * The price at which this order rests in the book.
   * NULL for market orders — they take whatever price is available.
   *
   * In the card game context: if you think the sum of 5 cards is ~34,
   * you might place a bid at 32 and an ask at 36. Your limit prices
   * define the spread you're willing to provide.
   *
   * Every price in the system is a whole number of steps. See Contract.
   */
  price: number | null;

  /** Total quantity this order is for (in "units" of the underlying). */
  size: number;

  /**
   * How many units have already been filled (matched).
   * Starts at 0. Increases with each partial or full match.
   * Remaining = size - filled.
   */
  filled: number;

  /**
   * Who placed this order: "player" or a bot identifier like
   * "bot_passive_mm", "bot_aggressive_taker", etc.
   *
   * Used for PnL tracking — every trade is attributed to its two
   * participants (aggressor and passive side) so we can compute
   * each participant's realized PnL correctly.
   */
  ownerId: string;

  /**
   * Unix timestamp (ms) when this order was received by the exchange.
   *
   * WHY THIS MATTERS — PRICE-TIME PRIORITY:
   *   When two orders are at the same price, the one that arrived FIRST
   *   gets filled first. This is the "time" in "price-time priority" —
   *   the universal rule at equity and futures exchanges (NYSE, CME, etc.).
   *
   *   In our data structure, orders at the same price level are stored in
   *   a FIFO queue (first-in, first-out). The timestamp documents WHEN
   *   the order arrived, making the priority rule explicit and auditable.
   */
  timestamp: number;

  /** Current lifecycle state. See OrderStatus for the transition graph. */
  status: OrderStatus;
}


// =============================================================================
// DEPTH LEVEL
// An aggregated view of a single price level (for display + market data).
// =============================================================================

/**
 * A price level in the order book, aggregated for display.
 *
 * WHY WE AGGREGATE:
 *   The raw order book stores individual orders. But the UI (and real market
 *   data feeds) show the AGGREGATE at each price level — total size, not
 *   individual orders. This protects order privacy (you can't see WHO has
 *   an order at price 33, only that there are 15 units there total).
 *
 *   On real feeds like Nasdaq ITCH or CME MDP 3.0, each depth update says:
 *   "Price level X now has Y units." Not "order ID 12345 was placed at X."
 *   This aggregated view is called DOM (Depth of Market) or Level 2 data.
 *
 * WHAT THIS IS USED FOR:
 *   - Rendering the order book ladder in the UI
 *   - Sending OrderBookDelta WebSocket messages (only what changed)
 *   - Computing the "book imbalance" (more bids than asks → bullish pressure)
 */
export interface DepthLevel {
  /** The price at this level. */
  price: number;

  /**
   * Total remaining (unfilled) size across all orders at this price.
   * = sum of (order.size - order.filled) for all open/partial orders here.
   */
  totalSize: number;

  /** Number of individual orders resting at this price level. */
  orderCount: number;
}


// =============================================================================
// TRADE
// The output of the matching engine when two orders cross.
// =============================================================================

/**
 * A completed trade — produced by the MatchingEngine (Chunk 2).
 *
 * A trade is created when:
 *   - An incoming bid price >= the best ask price (buyer willing to pay
 *     at least as much as the cheapest seller)
 *   - An incoming ask price <= the best bid price (seller willing to
 *     accept at least as little as the highest buyer)
 *
 * AGGRESSOR vs PASSIVE:
 *   Every trade has two sides:
 *
 *   AGGRESSOR (taker): The side that "crossed the spread." They sent an order
 *     that immediately matched against a resting order. They demanded immediacy.
 *     On real exchanges, they pay a taker fee.
 *
 *   PASSIVE (maker): The side whose order was already resting in the book.
 *     They provided liquidity by quoting a price and waiting. On real
 *     exchanges, they receive a maker rebate (or pay a lower fee).
 *
 *   For PnL: if you consistently make markets (passive side), your edge comes
 *   from earning the spread. If you consistently take (aggressor), you pay
 *   the spread but get certainty of execution.
 *
 * This distinction is CRITICAL for understanding market making. The bots will
 * be designed around this: some bots prefer to be passive (market makers),
 * some prefer to be aggressive (information traders, momentum traders).
 */
export interface Trade {
  /** Unique identifier for this trade. */
  id: string;

  /** The price at which the trade executed. */
  price: number;

  /** The quantity that traded. */
  size: number;

  /** ID of the order that triggered the match (crossed the spread). */
  aggressorOrderId: string;

  /** Owner of the aggressor order ("player" or bot id). */
  aggressorId: string;

  /**
   * Which side the aggressor was on: 'bid' = they bought, 'ask' = they sold.
   * The passive side always did the opposite. Without this, nobody reading
   * the trade could tell buyer from seller, so positions couldn't be computed.
   * Real feeds publish the same thing as the "aggressor side" of a print.
   */
  aggressorSide: Side;

  /** ID of the resting order that got hit. */
  passiveOrderId: string;

  /** Owner of the passive order. */
  passiveId: string;

  /** When the trade occurred. */
  timestamp: number;
}

/**
 * A trade as every player sees it: what traded, but not who (Decision 21).
 * Order ids are left out too, since they would let players link one person's
 * fills together.
 */
export type PublicTrade = Pick<Trade, 'id' | 'price' | 'size' | 'aggressorSide' | 'timestamp'>;


// =============================================================================
// WEBSOCKET MESSAGE PROTOCOL
//
// Every message over the WebSocket is a JSON object with a `type` field.
// The client and server use this discriminated union to route messages.
//
// DISCRIMINATED UNION pattern:
//   Instead of checking `if (msg.tradeData)`, we check `if (msg.type === 'TradeExecuted')`.
//   TypeScript can narrow the type automatically — inside the if-block, it
//   knows the full shape. This is the standard pattern for typed message buses,
//   event emitters, and Redux action creators.
//
// MESSAGE TAXONOMY:
//   Server → Client: market data, game updates, position updates
//   Client → Server: order entry, cancel, game control
// =============================================================================

// --- Server → Client ---

/**
 * Sent once when a client first connects.
 * Contains the full current state of the order book.
 * After this, the server only sends deltas (what changed).
 *
 * SNAPSHOT vs DELTA pattern:
 *   Resending the full book on every update would be wasteful.
 *   Instead: one snapshot to establish state, then incremental deltas.
 *   This is exactly how Nasdaq ITCH works — you subscribe to a snapshot
 *   channel to get current state, then switch to the delta channel.
 */
export interface MsgOrderBookSnapshot {
  type: 'OrderBookSnapshot';
  bids: DepthLevel[];
  asks: DepthLevel[];
  bestBid: number | null;
  bestAsk: number | null;
  spread: number | null;
  mid: number | null;
}

/**
 * Sent whenever a single price level changes (order placed, filled, or cancelled).
 * The client applies this delta to its local copy of the book.
 *
 * If totalSize becomes 0, the level has been wiped — remove it from the display.
 */
export interface MsgOrderBookDelta {
  type: 'OrderBookDelta';
  side: Side;
  price: number;
  totalSize: number;    // 0 means the level was removed
  orderCount: number;
}

/** Sent to every player when a trade executes, to show on the tape. */
export interface MsgTradeExecuted {
  type: 'TradeExecuted';
  trade: PublicTrade;
  /** What the receiving player did: bought (bid), sold (ask), or not involved. */
  yourSide: Side | null;
}

/**
 * Sent when game state changes:
 * - A card is revealed
 * - The phase changes (trading → revealing → settlement)
 * - The timer ticks
 *
 * There is deliberately no live EV here (Decision 16). Working it out is the
 * player's job, and anything sent to a browser can be read in DevTools, so
 * hiding it in the UI would not be enough.
 */
export interface MsgGameStateUpdate {
  type: 'GameStateUpdate';
  phase: GamePhase;
  contract: Contract;
  revealedCards: Card[];
  hiddenCount: number;
  /** The target worked out from the cards shown so far. Null before the first. */
  soFar: number | null;
  timerSeconds: number;
  /** What a unit turned out to be worth. Null until settlement. */
  trueValue: number | null;
  /**
   * The EV during each trading window: index 0 = no cards shown, and so on.
   * Fewer than five if the result was certain early. Null until settlement.
   */
  evHistory: number[] | null;
}

/**
 * Sent after every trade or order update that affects the player's position.
 */
export interface MsgPositionUpdate {
  type: 'PositionUpdate';
  position: number;        // + = long (net buyer), - = short (net seller)
  averagePrice: number | null;   // average entry price; null when flat
  realizedPnL: number;           // locked-in profit from closed trades
  /**
   * Mark-to-market on the open position, using the current mid (or the true
   * value at settlement). Null when there is a position but no mid: valuing it at
   * the EV instead would let the player work the EV out from their PnL.
   */
  unrealizedPnL: number | null;
  totalPnL: number | null;       // realizedPnL + unrealizedPnL, or null
}

/**
 * Sent whenever one of the player's OWN orders changes: accepted, filled or
 * cancelled. This is how the client learns an order's id, which it needs in
 * order to cancel. Exchanges call this private feed "execution reports", as
 * opposed to the public market data feed.
 */
export interface MsgOrderUpdate {
  type: 'OrderUpdate';
  order: Order;
}

/** Sent to a client that has just joined, or rejoined, a room. */
export interface MsgRoomJoined {
  type: 'RoomJoined';
  code: string;
  /** This player's name. Names are unique within a room. */
  name: string;
  /** Secret. Sending it with JoinRoom gets the same seat back. */
  seatToken: string;
}

export interface RoomPlayer {
  name: string;
  isHost: boolean;
  connected: boolean;
  /** False for someone who wasn't here when the current round started. */
  playing: boolean;
  /** This round's result. Null until it settles, and for anyone who sat it out. */
  finalPnL: number | null;
  /** Total over the rounds they have finished this session. Null before the first. */
  sessionPnL: number | null;
  roundsPlayed: number;
}

/** Sent to everyone in a room when its people or settings change. */
export interface MsgRoomState {
  type: 'RoomState';
  code: string;
  solo: boolean;
  botsEnabled: boolean;
  players: RoomPlayer[]; // in the order they joined
}

/**
 * Where the session is (Decision 27). Sent when a round starts or settles, and
 * every second of a break.
 */
export interface MsgSessionUpdate {
  type: 'SessionUpdate';
  round: number;  // the one on the table: 1, 2, 3...
  rounds: number; // in the whole session
  /** The round to come. Null except during a break. */
  next: { contract: Contract; startsIn: number } | null; // in seconds
}

/**
 * A player's own results this session, one per round they played. The whole list
 * is sent each time: when a session starts, when a round settles, and when it has
 * been saved. Private: others see the PnL (in RoomPlayer), but not the edge.
 */
export interface MsgMyResults {
  type: 'MyResults';
  results: RoundResult[];
}

export interface RoundResult {
  round: number;
  target: string; // its name
  pnl: number;
  /**
   * What the player's trades were worth at the EV when they were made. The rest
   * of the PnL is luck: how the cards fell while they held a position.
   */
  edge: number;
  /**
   * 'guest': they weren't signed in when the round started, so it isn't kept.
   * 'off': this server doesn't save games.
   */
  record: 'saving' | 'saved' | 'failed' | 'guest' | 'off';
}

/** This seat was opened somewhere else, so this connection is closing. */
export interface MsgReplaced {
  type: 'Replaced';
}

/** Sent when a request is refused, e.g. bad input or trading is closed. */
export interface MsgRejected {
  type: 'Rejected';
  reason: string;
}

// --- Client → Server ---

/** Open a new room. A solo room is single player: nobody else can join. */
export interface MsgCreateRoom {
  type: 'CreateRoom';
  name: string;
  solo: boolean;
  /** Secret. Proves which account this is; null for a guest. */
  accessToken: string | null;
}

/** Join a friend's room, or return to a seat by sending its token. */
export interface MsgJoinRoom {
  type: 'JoinRoom';
  code: string;
  name: string;
  seatToken: string | null;
  accessToken: string | null; // as in MsgCreateRoom
}

/** Host turns the bots on or off, between rounds. */
export interface MsgSetBots {
  type: 'SetBots';
  enabled: boolean;
}

/**
 * Host starts the next round without waiting for the break to end. Before the
 * first round, or after the last one, this starts a session.
 */
export interface MsgStartGame {
  type: 'StartGame';
}

/** Player places a new order. */
export interface MsgPlaceOrder {
  type: 'PlaceOrder';
  side: Side;
  orderType: OrderType;
  price: number | null;    // null for market orders
  size: number;
}

/** Player cancels a resting order. */
export interface MsgCancelOrder {
  type: 'CancelOrder';
  orderId: string;
}

/** Host skips the remainder of the current timer phase. */
export interface MsgFastForward {
  type: 'FastForward';
}

// Discriminated union of all possible WebSocket messages
export type ServerMessage =
  | MsgOrderBookSnapshot
  | MsgOrderBookDelta
  | MsgTradeExecuted
  | MsgGameStateUpdate
  | MsgPositionUpdate
  | MsgOrderUpdate
  | MsgRoomJoined
  | MsgRoomState
  | MsgSessionUpdate
  | MsgMyResults
  | MsgReplaced
  | MsgRejected;

export type ClientMessage =
  | MsgCreateRoom
  | MsgJoinRoom
  | MsgSetBots
  | MsgStartGame
  | MsgPlaceOrder
  | MsgCancelOrder
  | MsgFastForward;


// =============================================================================
// GAME TYPES
// =============================================================================

/**
 * The phases the game moves through in sequence.
 *
 * WAITING:    Pre-game. Players can see an empty book. Bots begin quoting.
 * TRADING:    Active trading window. Timer counts down. Bots update quotes.
 * REVEALING:  A card is being revealed. Brief pause before trading resumes.
 * SETTLEMENT: All cards revealed. Positions are marked to true value.
 *             Realized PnL is finalized. Results screen.
 *
 * This is a STATE MACHINE — each phase can only transition to specific next
 * phases. State machines are a core pattern in trading systems: order status
 * (open → partial → filled), trade lifecycle, circuit breaker states, etc.
 */
export type GamePhase = 'waiting' | 'trading' | 'revealing' | 'settlement';

/** What the five cards are turned into: the number a unit settles at. */
export type TargetId = 'sum' | 'max' | 'range' | 'red_minus_black' | 'product';

/**
 * What is being traded this round, and how it is priced (Decision 26).
 *
 * Prices are sent as whole numbers of steps: a price of 45 with a step of 0.25
 * means 11.25. One step is worth 1 point of PnL per unit, whatever the target.
 * Card results and EVs (soFar, trueValue, evHistory) are plain values instead.
 *
 * Exchanges publish the same facts about each contract they list, such as its
 * tick size and daily price limits, so that no trading screen has to guess.
 */
export interface Contract {
  id: TargetId;
  name: string;
  rule: string;     // one line, for the player
  step: number;     // the smallest price move, as a card value
  minPrice: number; // lowest and highest price allowed, in steps
  maxPrice: number;
}

/**
 * A single playing card.
 *
 * TRADING VALUE:
 *   Ace = 1, 2–10 = face value, Jack = 11, Queen = 12, King = 13.
 *   This gives an average card value of 91/13 = 7.
 *   Expected sum of 5 cards = 5 × 7 = 35.
 *
 *   This is the pre-game fair value of the sum. A rational market maker quotes
 *   around this value before any information is revealed.
 *   After each reveal, the fair value updates — this is Bayesian updating.
 */
export interface Card {
  suit: 'hearts' | 'diamonds' | 'clubs' | 'spades';
  rank: 'A' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | '10' | 'J' | 'Q' | 'K';
  value: number;  // pre-computed trading value (A = 1, J = 11, Q = 12, K = 13)
}

/**
 * Complete snapshot of the current game state, as the server and bots see it.
 * The player gets MsgGameStateUpdate instead, which leaves out the live EV.
 */
export interface GameState {
  phase: GamePhase;
  contract: Contract;
  revealedCards: Card[];
  hiddenCount: number;      // how many cards remain face-down
  soFar: number | null;     // the target worked out from the revealed cards
  currentEV: number;        // expected result given what's been revealed
  timerSeconds: number;     // seconds remaining in current phase
  trueValue: number | null; // null until settlement — never revealed early
}
