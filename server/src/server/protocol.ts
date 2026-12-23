// =============================================================================
// server/src/server/protocol.ts
//
// Turns raw text from a client into a ClientMessage, or rejects it.
//
// WHY THIS EXISTS WHEN WE HAVE TYPESCRIPT:
//   Types are erased at compile time. `JSON.parse(raw) as ClientMessage` checks
//   nothing: a price of "abc" would sail straight into the matching engine.
//   Anything crossing a network boundary must be checked at runtime. Exchanges
//   call this step the "order gateway", and it sits in front of the engine.
// =============================================================================

import { ClientMessage } from '@click-trading/shared';

const MAX_ORDER_SIZE = 100; // fat-finger limit

const isPositiveInteger = (x: unknown): x is number =>
  Number.isSafeInteger(x) && (x as number) > 0;

/** Parse and validate one message. Throws an Error with a readable reason. */
export function parseClientMessage(raw: string): ClientMessage {
  let msg: any;
  try {
    msg = JSON.parse(raw);
  } catch {
    throw new Error('Message is not valid JSON');
  }

  // Rebuild each message from checked fields, so nothing extra gets through.
  switch (msg?.type) {
    case 'StartGame':
      return { type: 'StartGame' };

    case 'FastForward':
      return { type: 'FastForward' };

    case 'CancelOrder':
      if (typeof msg.orderId !== 'string') throw new Error('orderId must be a string');
      return { type: 'CancelOrder', orderId: msg.orderId };

    case 'PlaceOrder': {
      const { side, orderType, price, size } = msg;
      if (side !== 'bid' && side !== 'ask') throw new Error('side must be "bid" or "ask"');
      if (orderType !== 'limit' && orderType !== 'market') {
        throw new Error('orderType must be "limit" or "market"');
      }
      if (!isPositiveInteger(size) || size > MAX_ORDER_SIZE) {
        throw new Error(`size must be a whole number from 1 to ${MAX_ORDER_SIZE}`);
      }
      // Whole-number prices mean a tick size of 1. Integers are also safe as
      // Map keys in the book; floats are not (0.1 + 0.2 !== 0.3).
      if (orderType === 'limit' && !isPositiveInteger(price)) {
        throw new Error('limit price must be a positive whole number');
      }
      if (orderType === 'market' && price !== null) {
        throw new Error('market orders must have a null price');
      }
      return { type: 'PlaceOrder', side, orderType, price, size };
    }

    default:
      throw new Error('Unknown message type');
  }
}
