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
const MIN_PRICE = 6;        // A A A A 2, the lowest possible sum
const MAX_PRICE = 64;       // K K K K Q, the highest

// Letters (in any language), digits and a little punctuation. This keeps out
// line breaks and most invisible characters.
const NAME = /^[\p{L}\p{M}\p{N} ._'-]{1,20}$/u;

/** A request we refuse. The message is shown to the player. */
export class RequestError extends Error {}

const isPositiveInteger = (x: unknown): x is number =>
  Number.isSafeInteger(x) && (x as number) > 0;

function parseName(value: unknown): string {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!NAME.test(name)) {
    throw new RequestError('Name must be 1 to 20 letters, digits or spaces');
  }
  return name;
}

function parseSecret(value: unknown, field: string): string | null {
  if (value === null) return null;
  if (typeof value !== 'string' || value === '') {
    throw new RequestError(`${field} must be a non-empty string or null`);
  }
  return value;
}

/** Parse and validate one message. Throws a RequestError with the reason. */
export function parseClientMessage(raw: string): ClientMessage {
  let msg: any;
  try {
    msg = JSON.parse(raw);
  } catch {
    throw new RequestError('Message is not valid JSON');
  }

  // Rebuild each message from checked fields, so nothing extra gets through.
  switch (msg?.type) {
    case 'CreateRoom':
      if (typeof msg.solo !== 'boolean') throw new RequestError('solo must be true or false');
      return {
        type: 'CreateRoom',
        name: parseName(msg.name),
        solo: msg.solo,
        accessToken: parseSecret(msg.accessToken, 'accessToken'),
      };

    case 'JoinRoom':
      if (typeof msg.code !== 'string') throw new RequestError('code must be a string');
      return {
        type: 'JoinRoom',
        code: msg.code.trim().toUpperCase(),
        name: parseName(msg.name),
        seatToken: parseSecret(msg.seatToken, 'seatToken'),
        accessToken: parseSecret(msg.accessToken, 'accessToken'),
      };

    case 'SetBots':
      if (typeof msg.enabled !== 'boolean') throw new RequestError('enabled must be true or false');
      return { type: 'SetBots', enabled: msg.enabled };

    case 'StartGame':
      return { type: 'StartGame' };

    case 'FastForward':
      return { type: 'FastForward' };

    case 'CancelOrder':
      if (typeof msg.orderId !== 'string') throw new RequestError('orderId must be a string');
      return { type: 'CancelOrder', orderId: msg.orderId };

    case 'PlaceOrder': {
      const { side, orderType, price, size } = msg;
      if (side !== 'bid' && side !== 'ask') throw new RequestError('side must be "bid" or "ask"');
      if (orderType !== 'limit' && orderType !== 'market') {
        throw new RequestError('orderType must be "limit" or "market"');
      }
      if (!isPositiveInteger(size) || size > MAX_ORDER_SIZE) {
        throw new RequestError(`size must be a whole number from 1 to ${MAX_ORDER_SIZE}`);
      }
      // Whole-number prices mean a tick size of 1. Integers are also safe as
      // Map keys in the book; floats are not (0.1 + 0.2 !== 0.3).
      if (orderType === 'limit'
        && !(isPositiveInteger(price) && price >= MIN_PRICE && price <= MAX_PRICE)) {
        throw new RequestError(`limit price must be a whole number from ${MIN_PRICE} to ${MAX_PRICE}`);
      }
      if (orderType === 'market' && price !== null) {
        throw new RequestError('market orders must have a null price');
      }
      return { type: 'PlaceOrder', side, orderType, price, size };
    }

    default:
      throw new RequestError('Unknown message type');
  }
}
