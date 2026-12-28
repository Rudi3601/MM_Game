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
**Reason:** Bayesian updating is a core learning goal. Example: a King on the first reveal lowers each remaining card from 6.54 to 6.47, while the expected sum rises from 32.69 to 35.88. *(Numbers predate the card values in Decision 17.)*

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
**Reason:** Books are empty after every reveal (Decision 12), so the fallback is used often. In testing, buying at 40 with the EV near 36 displayed a total PnL of +32. The order is now: true sum at settlement, then mid, then EV. *(The EV fallback is replaced by Decision 16.)*

**Question 2:** What happens when an order would trade against its owner's own resting order?

| | Option A: Allow it | Option B: Reject the new order | Option C: Cancel the resting order |
|---|---|---|---|
| **Pros** | Nothing to build | Simple; nothing changes without the player asking | Lets the new order through |
| **Cons** | Prints fake volume and prices | Player must cancel first | Silently removes a quote |

**Decision: Option B (Reject the new order)**
**Reason:** It is the most predictable. An order is rejected only if it would actually reach the owner's quote; if other quotes fill it first, it is allowed.

---

## Decision 15 — Market-Making Bot Strategy

**Question:** How does the market-making bot set its quotes?

**Options:**

| | Option A: Fixed spread | Option B: Inventory skew | Option C: Avellaneda-Stoikov |
|---|---|---|---|
| **Description** | Always EV ± half-spread | Shift both quotes against its position | Skew and spread derived from inventory, volatility and time left |
| **Pros** | Simplest | Manages inventory risk; easy to follow | Closest to the research |
| **Cons** | Keeps buying from a one-way seller | Quotes hint at its position | Harder to tune and reason about |

**Decision: Option B (Inventory skew)**
**Reason:** It manages inventory the way a real desk does, and lets the player practise reading a position from quotes. Option C can be added later as a tougher opponent.

**Supporting choices (defaults in `MarketMakerBot.ts`):**
- Half-spread 1, skew 0.1 per unit, 5 units per side.
- Hard position limit of 20: the quote that would exceed it shrinks, then disappears.
- Bots act when a window opens and then once a second, using only public information and their own position.
- A quote that is already correct is left in place, to keep its time priority.

---

## Decision 16 — Showing the EV to the Player

**Question:** Does the trading screen show the EV?

**Options:**

| | Option A: Always show | Option B: Hide until settlement | Option C: Hide, with a reveal button |
|---|---|---|---|
| **Pros** | Easiest to play | Forces real pricing practice; clear feedback at the end | Practice by default, with help available |
| **Cons** | Copying a number, not learning to price | No help when stuck | Tempting to press |

**Decision: Option B (Hide until settlement)**
**Reason:** Working out the EV under time pressure is the skill being trained.

**Supporting choices:**
- **Enforced on the server:** the EV is not sent before settlement, because anything sent to a browser is visible in DevTools.
- **PnL:** with an open position and no mid, unrealized and total PnL are blank. Valuing at the EV would give it away.
- **Feedback:** the player can type an EV estimate in each window. Settlement compares them with the true values. Estimates stay in the browser.
- **Fixed ladder:** every possible price (6 to 64) has a permanent row, so prices never move under the cursor.

---

## Decision 17 — Card Values

**Question:** What are the face cards worth?

| | Option A: J, Q, K = 10 | Option B: J = 11, Q = 12, K = 13 |
|---|---|---|
| **Pros** | Blackjack-style, familiar | Average card is exactly 7 and the opening EV exactly 35, so it is easy to anchor on; wider range of outcomes |
| **Cons** | Awkward average (6.54) | Larger swings on each reveal |

**Decision: Option B (J = 11, Q = 12, K = 13)**
**Reason:** The player's choice. The deck now totals 364, sums range from 6 to 64, and a King on the first reveal moves the EV from 35 to 40.53.

---

## Decision 18 — Adding Liquidity

**Question:** How do we get a deeper book with more quotes?

| | Option A: Bigger quotes from one bot | Option B: Several makers with different settings |
|---|---|---|
| **Pros** | One number to change | Realistic depth, thin at the best price and thicker behind; the player can learn to tell them apart |
| **Cons** | One opponent, one price per side | More to tune |

**Decision: Option B (Three makers, one strategy)**

| Bot | Half-spread | Skew per unit | Size | Levels | Position limit |
|---|---|---|---|---|---|
| `bot_tight` | 0.5 | 0.3 | 3 | 1 | 10 |
| `bot_mm` | 1 | 0.1 | 5 | 1 | 20 |
| `bot_deep` | 2 | 0.05 | 10 | 3 | 60 |

**Reason:** They differ only in configuration, so there is still one strategy to understand and test. All three price from the EV and only quote. Takers were added in Decision 19.

---

## Decision 19 — Taker Bots

**Question:** Who trades against the player's quotes?

| | Option A: Noise taker | Option B: Informed taker | Option C: Both |
|---|---|---|---|
| **Description** | Trades on a guess within 4 of the EV | Knows the EV; trades only when a quote is at least 0.5 wrong | One of each |
| **Pros** | Pays the spread, so quoting is rewarded | Punishes bad pricing (adverse selection) | The real trade-off: noise profits must cover informed losses |
| **Cons** | Too forgiving alone | No reason to quote alone | More to tune |

**Decision: Option C (Both)**
**Reason:** Telling the two apart is the core skill of market making.

**Supporting choices:**
- Each looks at the market with 50% chance per second, so a bad quote survives about 2 seconds on average.
- Orders are at most 10 units, never more than the best level holds, with a position limit of 50.
- They see the same public information as the player: revealed cards and the best quotes.
- The informed taker knows the EV, not the hidden cards.

---

## Decision 20 — Orders With a Typed Price

**Question:** The player wants to choose an exact size and price. What happens to the part that can't fill at that price?

| | Option A: Limit order, remainder rests | Option B: Immediate-or-cancel, remainder cancelled |
|---|---|---|
| **Pros** | Already supported by the engine; the remainder becomes a quote that can earn the spread | Behaves like a market order with a price cap |
| **Cons** | Leaves an order the player must manage | A third order type to build and explain |

**Decision: Option A (Limit order, remainder rests)**
**Reason:** It matches Decision 4 and needs no server change. In the order ticket, a blank price sends a market order and a typed price sends a limit order. The button previews what will fill now and what will rest.

---

## Decision 21 — Liquidity in Friend Rooms

**Question:** The game is growing from single player to rooms of up to 100 friends. Who provides liquidity in a room?

| | Option A: Humans only | Option B: Same bots as single player | Option C: Host chooses, bots on by default |
|---|---|---|---|
| **Pros** | Pure competition; the players' PnL sums to zero | Always something to trade | Works for 2 or 100 people |
| **Cons** | Small rooms may have an empty book | In big rooms, the race is to hit the bots first | One more setting to build and test |

**Decision: Option C (Host chooses, bots on by default)**
**Reason:** Small groups need the bots, while large groups can make their own market.

**Supporting choices (Chunk 11):**
- **One table class for both modes:** single player is a table with one player and all the bots.
- **Anonymous trades:** everyone sees the price, size and aggressor side. Each player is told only their own side. The server keeps the full record.
- **Disconnecting:** the player's resting orders are cancelled, but their position stays and settles with the game. They get it back if they return. Exchanges call this "cancel on disconnect".
- **Message batching is not built yet:** in the 100-player test, each player order caused about 330 outgoing messages. Batch updates before opening large rooms.

---

## Decision 22 — Arriving Mid-Game

**Question:** What happens when a friend opens the invite after the game has started?

| | Option A: Trade immediately | Option B: Watch, then play the next game | Option C: Can't enter until the game ends |
|---|---|---|---|
| **Pros** | No waiting | Fair results and clean records | Simplest |
| **Cons** | They had fewer rounds, so their PnL isn't comparable | Waits up to about 3 minutes | Feels like a broken link |

**Decision: Option B (Watch, then play the next game)**
**Reason:** Results will be saved, so everyone's should cover the same five rounds.

**Supporting choices (Chunk 12):**
- **Single player is a room** that nobody else can join, so both modes share one path. This replaces "one game per connection" in Decision 13.
- **Host:** the connected player who joined first. If they drop out, the next in line takes over; if they return, they get the role back. Only the host can start a game, skip ahead or turn bots on or off (between games only).
- **Reconnecting:** joining gives the browser tab a secret seat token, and sending it back returns the same seat and position. Names are visible to everyone, so a name alone is not enough. Closing the tab loses the token until there are accounts.
- **Results:** everyone's final PnL is shown at settlement. Trades stay anonymous.
- **Clean-up:** offline players lose their seats when the next game starts. A room closes after 60 seconds with nobody connected. Rooms live in memory, so restarting the server ends them all.

---

## Decision 23 — Accounts

**Question:** How should Google sign-in work?

| | Option A: Managed service (Supabase) | Option B: Our own server with Google's library |
|---|---|---|
| **Pros** | Sign-in and a hosted Postgres database together; less security code to write | Full control; teaches how sign-in works |
| **Cons** | Depends on their pricing and service | We maintain sessions and still need a database host |

**Decision: Option A (Supabase)**
**Reason:** A mistake in sign-in code exposes real users, and a hosted database is needed either way.

**Supporting choices (Chunk 13):**
- **Sign-in is optional.** Guests can play everything, and the game runs without Supabase settings.
- **The server asks Supabase who a token belongs to** each time someone joins a room. Checking the signature ourselves would be faster, but would accept a deleted account until its token expired.
- **A signed-in player's seat belongs to their account.** They can return from any tab or device, and their seat token alone no longer works. A guest who signs in keeps their seat.
- **Tokens are sent in the join message, not a cookie.** Supabase keeps them in the browser's localStorage. Another website can't use them to connect as the player, but a script injected into our page could read them, so the page must never run untrusted code.
- **Privacy:** other players see only the name typed in the lobby, never the Google name, email or account id. The first name is suggested and can be changed.
- **If a sign-in can't be renewed, the player is told.** Quietly making them a guest would lose their result.

---

## Decision 24 — What to Save From Each Game

**Question:** What goes on a player's permanent record?

| | Option A: Final results only | Option B: Results and every trade | Option C: Every order, cancel and trade |
|---|---|---|---|
| **Pros** | Simplest | Shows edge as well as PnL, and who the money came from | Also allows full replays and quoting stats |
| **Cons** | Can't separate skill from luck | More data | Most storage and work |

**Decision: Option B (Results and every trade)**
**Reason:** One game's PnL is mostly luck. Edge shows whether the prices were good. Games played before a move to C could not be replayed.

**Supporting choices (Chunk 14):**
- **Edge and luck:** edge is what each trade was worth at the EV when it was made, and luck is the rest of the PnL. Over 200 bot games luck averaged close to zero, though it is typically 20 to 110 in a single game.
- **Only the server can write records.** It calls one database function with a secret key. Browsers can't read or write the tables yet; what they may read is decided with the profile page.
- **All or nothing, and exactly once.** One function call saves the whole game in one transaction. Each game gets its id before it is sent, so retrying after a lost reply can't save it twice.
- **A game counts for whoever was signed in when it started,** even if they leave. Otherwise people could walk away from losses, or sign in only when ahead. For the same reason, a room with nobody left in it stays open until its game settles.
- **Games with only guests are not saved.** In a saved game, guests are kept under the name they typed, with no account.
- **Edge is private.** Each player is sent only their own. The final PnL is still shown to the whole room.
- **Prices must be from 6 to 64,** the possible sums. The ticket already required this, but the server didn't. One trade at an absurd price could have stopped a whole room's game from being saved.
- **If the database is down,** the server tries three times over about 12 seconds, then tells the player. A game is also lost if the server restarts before it is saved.

---

## Decision 25 — Who Can See a Player's Record

**Question:** Who can open a player's profile?

| | Option A: Only you | Option B: You and people you've played with | Option C: Public leaderboard |
|---|---|---|---|
| **Pros** | Simplest and most private | Friendly rivalry | Attracts players |
| **Cons** | No competition | Needs rules for who counts as a friend | Needs cheating protection: a guest in a second tab can sell to you cheaply |

**Decision: Option A (Only you), to be extended after the first deployment**
**Reason:** Opening a record up later is easy. Taking it back is not.

**Supporting choices (Chunk 15):**
- **The database decides whose record to send.** The page calls one function, `my_profile()`, which reads the account from the sign-in and takes no other input. The tables themselves stay closed to browsers.
- **Opponents:** bots are listed by name, and everyone else is added up as "Other people". Trades are anonymous during a game, and a typed name isn't an identity.
- **Totals cover every game;** the chart and the list show the last 200.
- **The chart** shows running edge and PnL. Edge is the line to watch: it grows steadily with good prices, while luck makes PnL swing around it.
- **Edge per unit traded** is shown because total edge also grows just by trading more.
- **No stored display name yet.** Nobody else can see the record, so it would have no use.

---

## Decision 26 — Pricing Targets of Different Sizes

**Question:** A game can now be about the sum, max, range, red minus black, or product of the five cards. The max typically ends 1.7 from its opening EV, and the product 24,600 from its own. How should prices work?

| | Option A: Same step for all | Option B: A step per target | Option C: Swap out the product |
|---|---|---|---|
| **Pros** | Simplest | Every target counts about equally | Avoids the hardest target |
| **Cons** | Product and red minus black dwarf the rest; the max barely matters | The step has to be checked each game | Loses the lesson on skewed payoffs, and the max still barely matters |

**Decision: Option B (A step per target)**
**Reason:** Futures work this way: each contract has its own tick size and tick value.

| Target | Results | Opening EV | Step | Typical move |
|---|---|---|---|---|
| Sum | 6 to 64 | 35.00 | 1 | 8.0 steps |
| Max | 2 to 13 | 11.39 | 0.25 | 7.0 steps |
| Range (max minus min) | 1 to 12 | 8.77 | 0.25 | 8.8 steps |
| Red minus black (card values) | -61 to 61 | 0.00 | 2 | 8.5 steps |
| Product | 2 to 342,732 | 15,873.41 | 2,500 | 9.8 steps |

**Supporting choices (Chunk 16):**
- **One step is worth 1 point of PnL per unit** for every target. A result can fall between two steps, so PnL can be a fraction.
- **Everything on the trading side counts in steps:** the book, engine, bots, PnL and database. Only the screen converts to card values. The engine needed no changes, and the bots' settings work for every target.
- **EVs are exact formulas,** checked against every possible hand. Putting an average card in for each hidden one works only for the sum and red minus black.
- **Price limits:** prices run from the lowest to the highest possible result, rounded out to a whole step. They apply to bots too. Before this, bots paid up to 13.75 for the max.
- **Early finish:** a game settles as soon as its result is certain, such as when a King shows on the max. This replaces "five trading windows" for the max and the range.
- **The server sends the contract** (name, rule, step and price limits) to the browser, so the rules live in one place.
- **Database files 001 and 002 were edited, not added to,** because they had not been run in Supabase yet.

**Agreed for later chunks:** a session is five rounds, each with its own target, in a shuffled order with no repeats. Every round has a fresh deck and settles at the end, and PnL adds up across the session. Late arrivals join at the next round. Built in Chunk 17 (Decision 27).

---

## Decision 27 — Between Rounds

**Question:** A session is five rounds. What happens between one round and the next?

| | Option A: Host starts each round | Option B: A timed break the host can skip | Option C: No break |
|---|---|---|---|
| **Pros** | Full control | Time to read the result and the next target; keeps moving by itself | Fastest |
| **Cons** | Everyone waits if the host wanders off | Slightly slower | No time to think about the next target |

**Decision: Option B (A 20-second break the host can skip)**
**Reason:** Each target has a different EV and price step, so players need a moment to work out an opening price. The recommended option was used, as no other was chosen.

**Supporting choices (Chunk 17):**
- **The next target is announced during the break,** with its price limits and step. The rest of the order stays unknown.
- **All five rounds are dealt when a session begins,** but only the server knows. Nothing except the next contract is sent early.
- **Dropping out:** a player keeps their seat, name and score until the session is over, but sits out any round that starts without them.
- **Uneven totals are labelled.** Someone who joined late shows as "played 4 of 5", because their total isn't a like-for-like comparison.
- **If everyone leaves during a break, the clock waits.** The room still closes after 60 seconds, and that ends the session.
- **"Start now" is not where "Skip ahead" was,** and skipping has no effect during a break. Otherwise one click too many would skip the results.
- **Bots can be turned on or off between rounds,** as before.
- **Each round is saved as its own game** as soon as it settles. Chunk 18 ties the rounds of a session together (Decision 28).
- **A session says more about skill than a round.** Edge adds up five times over, but luck only √5 = 2.2 times, because good and bad luck partly cancel. For `bot_mm`, edge was about twice the usual luck in one round, and over four times in a session.

---

## Decision 28 — Sessions a Player Didn't Finish

**Question:** If someone leaves partway through a session, how should it count on their record?

| | Option A: Count it, marked "3 of 5 rounds" | Option B: Count only full sessions | Option C: Count missed rounds as 0 |
|---|---|---|---|
| **Pros** | Quitting can't hide a bad session | Every session is comparable | Every session has five rounds |
| **Cons** | Sessions differ in length | Quitting while behind keeps it out of the session stats | A dropped connection looks like choosing not to trade |

**Decision: Option B (Count only full sessions)**
**Reason:** Every session in the stats covers the same five targets, so averages compare like with like.

**Supporting choices (Chunk 18):**
- **A session is full if the player was signed in and dealt into every round.** Losing the connection during a round is fine. Being away when one starts is not, and neither is arriving late or signing in partway.
- **Rounds always count.** Total PnL, the chart, the record by target and the opponents cover every round, including those from unfinished sessions. Only the session stats leave them out.
- **The number of unfinished sessions is shown** next to the full ones. That softens the weakness of this option: someone who quits whenever they are behind can see it, and so could others if records are ever shared (Decision 25).
- **Each round is still saved when it settles,** with its session's id and its place in it. Waiting for the end would lose four good rounds if the server restarted in the fifth.
- **A round that can't be saved means the session isn't full.** The player is told at the end of the session.
- **By target, the fair comparison is edge per unit traded.** Total edge also grows just by trading more.
- **Database files 001 and 002 were edited again,** because they had still not been run in Supabase.
