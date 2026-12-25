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
- Card values: A = 1, 2-10 face value, J = 11, Q = 12, K = 13 (opening EV = 35)
- Reveals: All resting orders are cancelled; each trading window starts with an empty book
- PnL accounting: Average cost, marked to mid (not shown if the book is one-sided)
- EV: Hidden from the player until settlement; never sent to the client before then
- Self-trades: Rejected before matching
- Friend rooms: Host chooses whether bots play, on by default
- Trades: Anonymous to players; each is told only their own side
- Disconnects: Resting orders are cancelled, the position stays

## Architecture
Frontend (React) <--WebSocket--> Backend (TBD)
Backend owns: game engine, order book, matching engine, bots, PnL
Frontend owns: rendering only — dumb view of server state

## Games Implemented
- [x] Card Sum (5 cards, reveal one at a time, trade the sum)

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
- [x] Chunk 11: Many players at one table (`server/src/server/GameSession.ts`). Server only; each connection still gets its own table

## Roadmap: Public Multiplayer Version
Goal: Google sign-in, single player or friend rooms (max 100), saved records and profiles. Play money only.
- [ ] Rooms: invite codes, lobby, host controls (including bots on/off), reconnecting
- [ ] Message batching and a load test for large rooms
- [ ] Google sign-in and Postgres
- [ ] Saved records and profiles
- [ ] Public launch: hosting, limits, legal pages
- [ ] Payments, once people come back to play
