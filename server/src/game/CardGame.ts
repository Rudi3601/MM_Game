// =============================================================================
// server/src/game/CardGame.ts
//
// One game: deals five cards, reveals them one at a time, and runs the clock.
// The target says what the cards add up to (see targets.ts). This class knows
// nothing about orders, trades or PnL.
//
// THE STATE MACHINE:
//
//   waiting ──start()──► trading ──► revealing ──► settlement
//                           ▲            │         (result certain)
//                           └────────────┘
//                        (result still open)
//
//   So there are five trading windows, with 0, 1, 2, 3 and 4 cards showing.
//   Once the result is certain, nothing is left to trade. That is always so after
//   the fifth card, and sometimes sooner: a King settles the max at once. The
//   cards left over are then turned up too.
//
// WHO RUNS THE CLOCK (Decision 11):
//   This class never calls setTimeout. The server calls tick() once a second.
//   That keeps the game deterministic: a test can play a full round instantly.
//   Trading systems inject their clock for the same reason, so that a backtest
//   can replay a day of market data in seconds.
// =============================================================================

import { Card, GamePhase, GameState } from '@click-trading/shared';
import { createDeck, shuffle } from './deck';
import { CARDS_PER_GAME, Target, TARGETS } from './targets';

const TRADING_SECONDS = 30;
const REVEALING_SECONDS = 3;

export class CardGame {
  // All five cards, dealt up front. Private: only getState() leaves this class,
  // and it exposes hidden cards as a count, never as values.
  private readonly cards: Card[];
  private revealedCount = 0;
  private phase: GamePhase = 'waiting';
  private timerSeconds = 0;
  /** The EV with 0, 1, 2... cards showing. Grows with each reveal. */
  private readonly evs: number[];

  /** @param deck  Cards to deal from the top. Tests pass a known order. */
  constructor(
    deck: Card[] = shuffle(createDeck()),
    private readonly target: Target = TARGETS.sum,
  ) {
    this.cards = deck.slice(0, CARDS_PER_GAME);
    this.evs = [target.ev([])];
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
    return {
      phase: this.phase,
      contract: this.target.contract,
      revealedCards,
      hiddenCount: this.cards.length - this.revealedCount,
      soFar: this.revealedCount > 0 ? this.target.value(revealedCards) : null,
      currentEV: this.evs[this.evs.length - 1],
      timerSeconds: this.timerSeconds,
      trueValue: this.phase === 'settlement' ? this.target.value(this.cards) : null,
    };
  }

  /** The EV during each trading window. Null until settlement. */
  getEVHistory(): number[] | null {
    if (this.phase !== 'settlement') return null;
    return this.evs.slice(0, -1); // nobody traded after the last reveal
  }

  private isTimed(): boolean {
    return this.phase === 'trading' || this.phase === 'revealing';
  }

  /** The current timed phase is over: move to the next one. */
  private advance(): void {
    if (this.phase === 'trading') {
      this.revealedCount++;
      this.evs.push(this.target.ev(this.cards.slice(0, this.revealedCount)));
      this.enterPhase('revealing', REVEALING_SECONDS);
    } else if (!this.target.isDecided(this.cards.slice(0, this.revealedCount))) {
      this.enterPhase('trading', TRADING_SECONDS);
    } else {
      this.revealedCount = this.cards.length;
      this.enterPhase('settlement', 0);
    }
  }

  private enterPhase(phase: GamePhase, seconds: number): void {
    this.phase = phase;
    this.timerSeconds = seconds;
  }
}
