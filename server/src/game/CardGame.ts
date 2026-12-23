// =============================================================================
// server/src/game/CardGame.ts
//
// One round of Card Sum: deals five cards, reveals them one at a time, and
// runs the clock. It knows nothing about orders, trades or PnL.
//
// THE STATE MACHINE:
//
//   waiting ──start()──► trading ──► revealing ──► settlement
//                           ▲            │         (all 5 cards shown)
//                           └────────────┘
//                         (cards still hidden)
//
//   So there are five trading windows, with 0, 1, 2, 3 and 4 cards showing.
//   Once the fifth card is shown the sum is known and nothing is left to trade.
//
// WHO RUNS THE CLOCK (Decision 11):
//   This class never calls setTimeout. The server calls tick() once a second.
//   That keeps the game deterministic: a test can play a full round instantly.
//   Trading systems inject their clock for the same reason, so that a backtest
//   can replay a day of market data in seconds.
// =============================================================================

import { Card, GamePhase, GameState } from '@click-trading/shared';
import { createDeck, shuffle } from './deck';
import { expectedSum } from './EVCalculator';

const CARDS_PER_GAME = 5;
const TRADING_SECONDS = 30;
const REVEALING_SECONDS = 3;

export class CardGame {
  // All five cards, dealt up front. Private: only getState() leaves this class,
  // and it exposes hidden cards as a count, never as values.
  private readonly cards: Card[];
  private revealedCount = 0;
  private phase: GamePhase = 'waiting';
  private timerSeconds = 0;

  /** @param deck  Cards to deal from the top. Tests pass a known order. */
  constructor(deck: Card[] = shuffle(createDeck())) {
    this.cards = deck.slice(0, CARDS_PER_GAME);
  }

  /** Open the first trading window. */
  start(): void {
    if (this.phase !== 'waiting') {
      throw new Error(`[CardGame] Cannot start: game is already in "${this.phase}".`);
    }
    this.enterPhase('trading', TRADING_SECONDS);
  }

  /** Advance the clock by one second. Does nothing in an untimed phase. */
  tick(): void {
    if (!this.isTimed()) return;
    this.timerSeconds--;
    if (this.timerSeconds === 0) this.advance();
  }

  /** Skip the rest of the current timed phase. Does nothing in an untimed one. */
  fastForward(): void {
    if (this.isTimed()) this.advance();
  }

  /** Everything public, plus the EV it implies. Never includes hidden cards. */
  getState(): GameState {
    const revealedCards = this.cards.slice(0, this.revealedCount);
    const hiddenCount = this.cards.length - this.revealedCount;
    return {
      phase: this.phase,
      revealedCards,
      hiddenCount,
      currentEV: expectedSum(revealedCards, hiddenCount),
      timerSeconds: this.timerSeconds,
      trueSum: this.phase === 'settlement'
        ? this.cards.reduce((sum, card) => sum + card.value, 0)
        : null,
    };
  }

  /** The EV during each trading window. Null until settlement. */
  getEVHistory(): number[] | null {
    if (this.phase !== 'settlement') return null;
    return this.cards.map((_, shown) =>
      expectedSum(this.cards.slice(0, shown), this.cards.length - shown)
    );
  }

  private isTimed(): boolean {
    return this.phase === 'trading' || this.phase === 'revealing';
  }

  /** The current timed phase is over: move to the next one. */
  private advance(): void {
    if (this.phase === 'trading') {
      this.revealedCount++;
      this.enterPhase('revealing', REVEALING_SECONDS);
    } else if (this.revealedCount < this.cards.length) {
      this.enterPhase('trading', TRADING_SECONDS);
    } else {
      this.enterPhase('settlement', 0);
    }
  }

  private enterPhase(phase: GamePhase, seconds: number): void {
    this.phase = phase;
    this.timerSeconds = seconds;
  }
}
