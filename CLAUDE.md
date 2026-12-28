# Click Trading — Market Making Practice Platform

## Project Goal
A browser-based click trading platform where the user practices market making against algorithmic bots on probabilistic games (e.g., card draws, dice rolls). Built to develop skills relevant to quant trader and quant developer roles.

## Collaboration Rules (NON-NEGOTIABLE)

- **NEVER generate full code right away.** Plan first. Present options. Ask for design decisions.
- **Build in small, testable chunks.** Each chunk should be understandable on its own. Let the user test and digest before moving on.
- **Teach while building.** Explain every technique, concept, algorithm, and design pattern as it arises. Frame explanations in terms of quant trading and quant dev roles.
- **Back-and-forth Q&A.** After explaining a concept or presenting options, ask the user a question before proceeding. Never bulldoze through multiple decisions at once.
- **Explain all tradeoffs.** For every design decision, lay out the options and their tradeoffs clearly before the user chooses.
- **No premature abstractions.** Don't over-engineer. Build exactly what is needed for the current chunk.

## Learning Goals
- Order book mechanics (price-time priority, matching engine)
- Market making (bid-ask spread, inventory risk, adverse selection)
- Bot design (strategy, pricing models, risk limits)
- Real-time systems (WebSockets, event-driven architecture)
- Probabilistic reasoning (expected value, Bayesian updating on card reveals)
- PnL attribution and position tracking
- Quant dev patterns (event sourcing, state machines, clean separation of game logic vs trading logic)

## Tech Decisions (filled in as we decide)
- Frontend: React
- Backend: Node.js + TypeScript
- Real-time: WebSockets via `ws` library (raw, no Socket.io)
- State management: Zustand (migrate to Redux Toolkit if complexity demands it)
- Order book: Price-level map with FIFO queues (price-time priority)
- Timer: Hybrid — fixed timer per phase, player can fast-forward
- Order types: Limit orders + Market orders
- Dealing: Single 52-card deck, no replacement
- Card values: A = 1, 2-10 face value, J = 11, Q = 12, K = 13 (opening EV of the sum = 35)
- Targets: Sum, max, range, red minus black, product. Each has its own price step, worth 1 point of PnL per unit; the trading side counts in steps
- Sessions: Five rounds, each target once in random order, PnL adds up. A 20-second break between rounds, which the host can skip
- Reveals: All resting orders are cancelled; each trading window starts with an empty book
- PnL accounting: Average cost, marked to mid (not shown if the book is one-sided)
- EV: Hidden from the player until settlement; never sent to the client before then
- Self-trades: Rejected before matching
- Friend rooms: Host chooses whether bots play, on by default. Can change between rounds
- Late arrivals: Watch, then play from the next round. Same for anyone who drops out and misses the start of one
- Accounts: Google sign-in through Supabase, optional; guests can play. Settings go in `.env` (see `.env.example`)
- Records: Results and every trade, for games a player was signed in for when they started. Written only by the server; schema in `server/db/`
- Session stats: Only sessions played from the first round to the last count. Totals always cover every round
- Profiles: Private; each player sees only their own record. Extend after the first deployment
- Trades: Anonymous to players; each is told only their own side
- Disconnects: Resting orders are cancelled, the position stays

## Architecture
Frontend (React) <--WebSocket--> Backend (TBD)
Backend owns: game engine, order book, matching engine, bots, PnL
Frontend owns: rendering only — dumb view of server state

## Games Implemented
- [x] Card games (5 cards, revealed one at a time): trade the sum, max, range, red minus black or product (`server/src/game/targets.ts`)

## Bot Roster
- [x] Inventory-Skew Market Maker (`bot_mm`)
- [x] Aggressive Market Maker (`bot_tight`)
- [x] Deep Market Maker (`bot_deep`)
- [x] Aggressive Market Taker: informed (`bot_informed`)
- [x] Noise Taker (`bot_noise`)
- [ ] Contrarian Trader
- [ ] Passive Trader
- [ ] Hedge Trader
- More TBD

## Build Log
Chunks completed will be listed here as we go.
- [x] Chunk 1: Order book (`server/src/engine/OrderBook.ts`)
- [x] Chunk 2: Matching engine (`server/src/engine/MatchingEngine.ts`)
- [x] Chunk 3: Position and PnL tracking, average cost (`server/src/engine/PositionTracker.ts`)
- [x] Chunk 4: Card Sum game logic, timer and EV (`server/src/game/`)
- [x] Chunk 5: WebSocket server, one game per connection (`server/src/server/`)
- [x] Chunk 6: Inventory-skew market-making bot (`server/src/bots/`)
- [x] Chunk 7: React trading screen (`client/`). Run `npm start` and `npm run client` in separate terminals
- [x] Chunk 8: Three market makers (`server/src/bots/roster.ts`), prominent market orders
- [x] Chunk 9: Noise and informed takers (`server/src/bots/TakerBots.ts`)
- [x] Chunk 10: Order ticket with typed size and optional price (`client/src/components/OrderTicket.tsx`)
- [x] Chunk 11: Many players at one table (`server/src/server/GameSession.ts`). Server only
- [x] Chunk 12: Rooms with invite codes, lobby, host controls, watching and reconnecting (`server/src/server/Room.ts`, `RoomManager.ts`)
- [x] Chunk 13: Google sign-in (`server/src/server/auth.ts`, `client/src/auth.ts`). Tested against a stand-in; needs a real Supabase project to use
- [x] Chunk 14: Edge versus luck (`server/src/engine/attribution.ts`), and saving finished games (`server/src/server/records.ts`, `server/db/001_games.sql`). Tested on a local Postgres, not on Supabase itself
- [x] Chunk 15: Private profile page with an edge and PnL chart (`client/src/components/Profile.tsx`, `EdgeChart.tsx`, `server/db/002_profile.sql`)
- [x] Chunk 16: Five targets with exact EVs, a price step for each, price limits and early finish (`server/src/game/targets.ts`, `EVCalculator.ts`)
- [x] Chunk 17: Sessions of five rounds, with breaks and a running score (`server/src/server/Room.ts`, `client/src/components/NextRound.tsx`, `Scorecard.tsx`)
- [x] Chunk 18: Sessions on the record, and the record by target (`server/db/`, `client/src/components/Profile.tsx`). Tested on a local Postgres, not on Supabase itself

## Roadmap: Public Multiplayer Version
Goal: Google sign-in, single player or friend rooms (max 100), saved records and profiles. Play money only.
- [x] Rooms: invite codes, lobby, host controls (including bots on/off), reconnecting
- [x] Google sign-in
- [x] Saved records (Postgres)
- [x] Profile page (private)
- [x] Five targets with their own price steps
- [x] Five-round sessions, with a running score
- [x] Save sessions, and show the record by target
- [ ] Message batching and a load test for large rooms
- [ ] Public launch: hosting, limits, legal pages
- [ ] Records others can see (friends or a leaderboard), with cheating protection
- [ ] Payments, once people come back to play
