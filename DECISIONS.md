# Click Trading — Design Decisions Log

A running record of every architectural decision made, with all options considered and their tradeoffs.
This file is updated as decisions are made throughout the project.

---

## Decision 1 — System Architecture

**Question:** Where does the game logic, order book, and bot logic live?

**Options:**

| | Option A: Client-side only | Option B: Frontend + Backend |
|---|---|---|
| **Description** | All logic in the browser (JS only) | React frontend + Node.js backend, connected by WebSockets |
| **Pros** | Simple to deploy, no server to manage, fast to iterate, can inspect everything in DevTools | Realistic exchange architecture, clean separation of concerns, bots can't be inspected or manipulated, scales to multiple players |
| **Cons** | Player can open DevTools and see hidden card values; bots have no latency separation; not how real systems are built | More infrastructure, slower to iterate early on |
| **Learning value** | Low — misses the core architectural lesson | High — mirrors how real exchanges work (matching engine on server, terminals as thin clients) |

**Decision: Option B (Frontend + Backend)**
**Reason:** Mirrors the architecture of real exchanges. The matching engine, bots, and game state live on the server. The frontend is a "dumb terminal" — it renders what the server tells it and sends orders back. This is exactly how Bloomberg Terminal, FIX-connected trading desks, and electronic market makers work.

---

## Decision 2 — Frontend Framework

**Question:** Which framework to use for the React UI?

**Options:**

| | Option A: React | Option B: Vanilla JS | Option C: Svelte |
|---|---|---|---|
| **Description** | Component-based UI library, Vite build tooling | No framework, raw DOM manipulation | Compile-time reactive framework |
| **Pros** | Widely used in fintech, component model maps well to order book rows and panels, large ecosystem | Zero deps, teaches DOM directly | Reactive by default, very clean for real-time data |
| **Cons** | Virtual DOM overhead (negligible here), more boilerplate than Svelte | Verbose for complex UIs, manual DOM updates error-prone | Less common in financial applications |

**Decision: Option A (React)**
**Reason:** Industry standard in fintech frontends. The component model (each order book row, each panel, each trade blotter as a separate component) maps naturally to the modular UI we need.

---

## Decision 3 — Game Clock / Timer

**Question:** How does the player control the pace of the game?

**Options:**

| | Option A: Fixed timer | Option B: Player-controlled | Option C: Hybrid |
|---|---|---|---|
| **Description** | N seconds per phase, no control | Player presses "Ready" to advance | Timer per phase, player can fast-forward |
| **Pros** | Creates urgency, bots feel active | No time pressure, relaxed learning | Urgency when desired, flexibility when not |
| **Cons** | Frustrating if done trading early | No time pressure = bots feel fake | Slightly more state to manage |

**Decision: Option C (Hybrid)**
**Reason:** A fixed countdown makes the market feel live (bots are updating quotes, the book is moving). Fast-forward lets the player advance when ready, removing frustration when they're done. This mirrors circuit breakers in real markets — there's always a defined window, but special conditions can shorten it.

---

## Decision 4 — Order Types

**Question:** What order types does the player (and bots) have access to?

**Options:**

| | Option A: Limit only | Option B: Limit + Market | Option C: Limit + Market + IOC |
|---|---|---|---|
| **Description** | Orders sit in the book at a specified price | Limit orders + market orders (cross the spread immediately) | Adds Immediate-or-Cancel: fill what you can, cancel the rest |
| **Pros** | Simple to implement | Covers maker and taker behaviour; real vocabulary | Most realistic; IOC used heavily in algo trading |
| **Cons** | Taker bots can't exist; player can't take liquidity | Slightly more logic | More complexity than needed for Chunk 1 |

**Decision: Option B (Limit + Market)**
**Reason:** Market orders are essential. Without them, you can't model an "aggressive taker" bot or teach the maker/taker distinction. IOC can be added later — it's a minor extension of the market order once the matching engine is built.

---

## Decision 5 — Backend Language & Runtime

**Question:** What language runs the server (game engine, order book, bots)?

**Options:**

| | Option A: Node.js + TypeScript | Option B: Python + FastAPI |
|---|---|---|
| **Description** | Single language stack (TS front + back), async event loop | Python async with FastAPI, WebSocket via `websockets` library |
| **Pros** | One language, strong typing end-to-end, event loop model is a great mental model for async trading systems, `ws` library is excellent | Dominant quant finance language, numpy/scipy available, natural for math-heavy strategy code |
| **Cons** | Less natural for numerical computing; not what quant researchers use for backtesting | Two languages (Python + TypeScript); GIL means true parallelism requires care; slightly less natural for event-driven WebSocket server |
| **Learning value** | High for system/event-loop architecture | High for quant math and strategy research |

**Decision: Option A (Node.js + TypeScript)**
**Reason:** For this project, the hard challenge is the event-driven architecture — bots reacting to market events, orders flowing through the matching engine, WebSocket push. Node.js's single-threaded event loop is the most transparent model for understanding async event handling. The math (EV calculations) is simple arithmetic that doesn't need numpy. Python remains the right tool for backtesting and strategy research; TypeScript is the right tool here.

---

## Decision 6 — Order Book Data Structure

**Question:** How is the order book stored in memory?

**Options:**

| | Option A: Sorted array of orders | Option B: Price-level map + FIFO queues |
|---|---|---|
| **Description** | Single array of all orders, sorted by price | `Map<price, Order[]>` for bids and asks; orders within each price level stored in arrival order |
| **Insert complexity** | O(n log n) — must maintain sort | O(log n) — map lookup + O(1) queue append |
| **Cancel complexity** | O(n) — scan to find the order | O(1) via secondary index (ordersById map), then O(k) to remove from price-level queue where k = orders at that level |
| **Best bid/ask** | O(1) if you track it separately, O(n) if you scan | O(1) — tracked separately |
| **Pros** | Conceptually simple | Fast, models how real exchanges work, price levels are first-class |
| **Cons** | Slow at scale; doesn't model price-time priority naturally | More code; requires understanding of secondary indexes |
| **Learning value** | Low | High — teaches secondary indexes, FIFO queues, price-level abstraction (how market data feeds represent the book) |

**Decision: Option B (Price-level map + FIFO queues)**
**Reason:** This is how real exchange matching engines work (simplified). Price levels are a first-class concept: when you receive a market data update on a real feed (Nasdaq ITCH, CME MDP 3.0), it tells you "price level X now has Y units" — not individual orders. FIFO within a level is price-time priority. The secondary index teaches the database pattern of maintaining multiple indexes on the same dataset.

**Data structure layout:**
```
OrderBook
├── bids: Map<number, Order[]>       Primary index (bid side)
│   ├── 33 → [Order(id:003), Order(id:005)]   ← FIFO: 003 arrived first
│   ├── 30 → [Order(id:001)]
│   └── 28 → [Order(id:007)]
├── asks: Map<number, Order[]>       Primary index (ask side)
│   ├── 35 → [Order(id:004)]
│   └── 38 → [Order(id:002)]
├── ordersById: Map<string, Order>   Secondary index (fast cancel/lookup)
│   ├── "003" → Order ref
│   ├── "005" → Order ref
│   └── ...
├── _bestBid: 33                     Cached O(1) access
└── _bestAsk: 35                     Cached O(1) access
```

---

## Decision 7 — Frontend State Management

**Question:** How does React manage the real-time state (order book, positions, game state) received over WebSocket?

**Options:**

| | Option A: Context + useReducer | Option B: Zustand | Option C: Redux Toolkit |
|---|---|---|---|
| **Description** | Built-in React solution. Global context + reducer handles each WS message type. | Tiny external store. Components subscribe to specific slices. | Industry-standard. Explicit actions, reducers, DevTools time-travel. |
| **Pros** | No dependencies, teaches Redux-like pattern natively | Simple API, excellent performance for high-frequency updates (selective re-renders), widely used in fintech frontends | Full event sourcing: every market update is a logged, replayable action. DevTools let you replay any market scenario. |
| **Cons** | Every context update re-renders all consumers unless you split contexts carefully — bad for frequent order book updates | Less explicit than Redux; harder to trace update paths when debugging | More boilerplate; steeper learning curve |
| **Re-render granularity** | Coarse unless carefully split | Fine — component re-renders only when its subscribed slice changes | Fine with RTK selectors |

**Decision: Option B (Zustand)**
**Reason:** The order book can update many times per second. Zustand's selector-based subscriptions mean only the component watching `bestBid` re-renders when `bestBid` changes — not the entire app. Fast to start with, and can be migrated to Redux Toolkit if debugging complexity demands it. Redux Toolkit remains the better long-term choice for production systems because of its event-sourcing model.

---

## Decision 8 — WebSocket Library (Server Side)

**Question:** What library handles WebSocket connections on the server?

**Options:**

| | Option A: `ws` (raw WebSocket) | Option B: Socket.io |
|---|---|---|
| **Description** | Minimal, spec-compliant Node.js WebSocket library. Full control. | Higher-level abstraction: event emitters, rooms, auto-reconnect, multiplexing. |
| **Pros** | Transparent — you see exactly what's on the wire; forces you to design the message protocol yourself; no lock-in | Faster to prototype; built-in reconnection, rooms, heartbeats |
| **Cons** | Must implement heartbeats, reconnection logic yourself | Hides the WebSocket protocol; Socket.io clients can't connect to plain `ws` servers (library lock-in); magic obscures what's happening |
| **Learning value** | High — the message protocol you design teaches how real market data feeds work | Low — abstractions hide exactly the parts worth understanding |

**Decision: Option A (`ws`)**
**Reason:** The message protocol (what gets sent, what format, snapshot vs delta, heartbeat ping/pong) is one of the most important things to understand. `ws` keeps the entire protocol visible and in your hands. Real market data protocols (Nasdaq ITCH, CME MDP 3.0, FIX) have no magic — they are carefully specified binary or text formats. Designing our own JSON protocol with `ws` teaches the same discipline.

---

## Decision 9 — PnL Accounting Method

**Question:** When a trade reduces a position, which entry price is the realized PnL measured against?

**Options:**

| | Option A: Average cost | Option B: FIFO lots |
|---|---|---|
| **Description** | One running average entry price per participant | Queue of open lots; each closing trade consumes the oldest lot first |
| **State per participant** | Position, average price, realized PnL | Position, realized PnL, and a list of every open lot |
| **Pros** | Simple, O(1) per trade; matches how a market maker thinks (net inventory at an average price) | Per-lot detail: which entry was closed by which exit, and holding time |
| **Cons** | Loses the link between individual entries and exits | More bookkeeping; a single trade can close many lots |

**Decision: Option A (Average cost)**
**Reason:** A market maker manages net inventory, not individual lots. Total PnL is identical under both methods; only the split between realized and unrealized differs.

**Supporting choices:**
- **Mark price:** open positions are marked to the mid. If the book is one-sided there is no mid, so the last trade price is used. *(Fallback replaced by Decision 14.)*
- **Self-trades:** ignored by the tracker. Buying from yourself changes neither position nor cash. *(Now rejected before matching, see Decision 14.)*
- **`Trade.aggressorSide`:** added to the trade record, because PnL cannot be computed without knowing who bought.

---

## Decision 10 — Dealing Method

**Question:** Are the five cards drawn with or without replacement?

**Options:**

| | Option A: Single deck, no replacement | Option B: Independent draws (with replacement) |
|---|---|---|
| **Description** | Five cards from one 52-card deck | Each card drawn from a full deck |
| **Hidden card value** | Changes with every reveal | Always 85/13 ≈ 6.54 |
| **Pros** | Reveals carry information about hidden cards; real Bayesian updating | Easier mental maths |
| **Cons** | Harder to price quickly | Reveals say nothing about the hidden cards |

**Decision: Option A (Single deck, no replacement)**
**Reason:** Bayesian updating is a core learning goal. Example: a King on the first reveal lowers each remaining card from 6.54 to 6.47, while the expected sum rises from 32.69 to 35.88.

---

## Decision 11 — Round Structure and Clock

**Question:** How does a round progress, and what drives the timer?

**Options for the clock:**

| | Option A: Game owns a `setInterval` | Option B: Server calls `tick()` |
|---|---|---|
| **Pros** | Self-contained | Deterministic; a full round can be tested instantly |
| **Cons** | Tests must wait in real time or fake the timers | The server must remember to call it |

**Decision: Option B (Server calls `tick()` once a second)**
**Reason:** Injecting the clock keeps the game logic pure and testable, as in backtesting systems.

**Round structure (defaults, easy to change):**
- Five trading windows of 30 seconds, with 0 to 4 cards showing, each followed by a 3-second reveal.
- No trading after the fifth card, because the sum is then known.
- Fast-forward skips the rest of the current trading or reveal phase.

---

## Decision 12 — Resting Orders on a Reveal

**Question:** What happens to resting orders when a card is revealed?

**Options:**

| | Option A: Keep them | Option B: Cancel them all |
|---|---|---|
| **Pros** | Stale quotes can be picked off, which teaches adverse selection directly | Fair to a human facing fast bots; simple; every window starts clean |
| **Cons** | Punishes slow reactions more than bad pricing | No stale-quote risk across reveals |

**Decision: Option B (Cancel them all)**
**Reason:** Each trading window starts with a new, empty book. Orders are accepted only while trading is open. Positions and PnL carry over until settlement, so inventory risk across reveals remains.

---

## Decision 13 — Sessions and Protocol

**Question:** Do connected clients share one game?

**Options:**

| | Option A: One game per connection | Option B: One shared game |
|---|---|---|
| **Pros** | No accounts or lobby needed; start and fast-forward affect only you | Multiplayer |
| **Cons** | Disconnecting or refreshing loses the game | Needs player identity, and rules for who controls the clock |

**Decision: Option A (One game per connection)**
**Reason:** This is a practice tool for one player against bots.

**Supporting choices:**
- **New messages:** `OrderUpdate` (the player needs order ids to cancel), `Rejected`, and `StartGame`.
- **Order limits:** prices are whole numbers (tick size 1); size is 1 to 100.
- **PnL resets** when a new game is dealt.
- **Local only:** the server listens on 127.0.0.1.

---

## Decision 14 — Mark Price Fallback and Self-Trades

**Question 1:** What is an open position worth when the book has no mid?

| | Option A: Last trade price | Option B: Current EV |
|---|---|---|
| **Pros** | Uses only market data | Always available; cannot be moved by trading |
| **Cons** | Overpaying raises your own mark, so a loss shows as a profit | Shows model value rather than a price you could trade at |

**Decision: Option B (Current EV)**
**Reason:** Books are empty after every reveal (Decision 12), so the fallback is used often. In testing, buying at 40 with the EV near 36 displayed a total PnL of +32. The order is now: true sum at settlement, then mid, then EV.

**Question 2:** What happens when an order would trade against its owner's own resting order?

| | Option A: Allow it | Option B: Reject the new order | Option C: Cancel the resting order |
|---|---|---|---|
| **Pros** | Nothing to build | Simple; nothing changes without the player asking | Lets the new order through |
| **Cons** | Prints fake volume and prices | Player must cancel first | Silently removes a quote |

**Decision: Option B (Reject the new order)**
**Reason:** It is the most predictable. An order is rejected only if it would actually reach the owner's quote; if other quotes fill it first, it is allowed.
