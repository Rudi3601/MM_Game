// =============================================================================
// server/src/engine/PositionTracker.ts
//
// The Position Tracker — turns a stream of Trades into positions and PnL.
//
// WHAT THIS FILE IS:
//   The matching engine says "6 units traded at 35". This file answers "so
//   what does everyone now hold, and how much have they made or lost?"
//   It only consumes Trade records. It never touches orders or the book.
//
// AVERAGE COST (Decision 9):
//   Each participant has one signed position and one average entry price.
//
//     Trade INCREASES the position → average price moves, nothing is realized.
//     Trade REDUCES the position   → PnL is realized, average price is unchanged.
//     Trade FLIPS the position     → close all of the old position (realize),
//                                    then open the rest at the trade price.
//
// REALIZED vs UNREALIZED:
//   Realized   = locked in by closing trades. The market can't take it back.
//   Unrealized = what the open position would make if closed at the mark price.
//                For a market maker, this is where inventory risk shows up.
// =============================================================================

import { Trade, MsgPositionUpdate } from '@click-trading/shared';

/** The PnL numbers sent to clients, without the message's `type` field. */
export type PositionSnapshot = Omit<MsgPositionUpdate, 'type'>;

interface Account {
  position: number;     // + = long, - = short
  avgPrice: number;     // average entry price; meaningless (0) when flat
  realizedPnL: number;
}

export class PositionTracker {
  private accounts: Map<string, Account> = new Map();

  // Fallback mark price for when the book is one-sided and has no mid.
  private lastTradePrice: number | null = null;

  /** Update both participants of a trade. Call once per Trade, in order. */
  applyTrade(trade: Trade): void {
    this.lastTradePrice = trade.price;

    // Self-trade: buying from yourself changes neither position nor cash.
    if (trade.aggressorId === trade.passiveId) return;

    // Signed quantity from the aggressor's view: + bought, - sold.
    // The passive side is always the mirror image, so positions across all
    // participants sum to zero. Trading is a zero-sum game before settlement.
    const signedSize = trade.aggressorSide === 'bid' ? trade.size : -trade.size;
    this.applyFill(trade.aggressorId, signedSize, trade.price);
    this.applyFill(trade.passiveId, -signedSize, trade.price);
  }

  /**
   * Current position and PnL for one participant.
   *
   * @param mid  The book's mid, or null if the book is one-sided. When null we
   *             mark to the last trade price. At settlement, pass the true sum:
   *             that is what each unit turned out to be worth.
   */
  getSnapshot(ownerId: string, mid: number | null): PositionSnapshot {
    const account = this.accounts.get(ownerId);
    if (!account) {
      return { position: 0, realizedPnL: 0, unrealizedPnL: 0, totalPnL: 0 };
    }

    // An account only exists after a trade, so lastTradePrice is set here.
    const mark = mid ?? this.lastTradePrice!;

    // The sign of `position` handles shorts: negative position × falling
    // price = positive PnL.
    const unrealizedPnL = account.position * (mark - account.avgPrice);

    return {
      position: account.position,
      realizedPnL: account.realizedPnL,
      unrealizedPnL,
      totalPnL: account.realizedPnL + unrealizedPnL,
    };
  }

  /** Average entry price of the open position, or null when flat. */
  getAveragePrice(ownerId: string): number | null {
    const account = this.accounts.get(ownerId);
    return account && account.position !== 0 ? account.avgPrice : null;
  }

  /** Apply one side of a trade. signedSize: + = bought, - = sold. */
  private applyFill(ownerId: string, signedSize: number, price: number): void {
    let account = this.accounts.get(ownerId);
    if (!account) {
      account = { position: 0, avgPrice: 0, realizedPnL: 0 };
      this.accounts.set(ownerId, account);
    }

    const oldPosition = account.position;
    const newPosition = oldPosition + signedSize;
    const increasing =
      oldPosition === 0 || Math.sign(oldPosition) === Math.sign(signedSize);

    if (increasing) {
      // Size-weighted average of the old entry price and this fill.
      account.avgPrice =
        (Math.abs(oldPosition) * account.avgPrice + Math.abs(signedSize) * price) /
        Math.abs(newPosition);
    } else {
      // Can't close more than we hold; any excess opens a new position below.
      const closedSize = Math.min(Math.abs(signedSize), Math.abs(oldPosition));

      // Long profits when price > average; short profits when price < average.
      account.realizedPnL +=
        closedSize * (price - account.avgPrice) * Math.sign(oldPosition);

      if (newPosition === 0) {
        account.avgPrice = 0;
      } else if (Math.sign(newPosition) !== Math.sign(oldPosition)) {
        account.avgPrice = price; // flipped: the remainder was opened here
      }
    }

    account.position = newPosition;
  }
}
