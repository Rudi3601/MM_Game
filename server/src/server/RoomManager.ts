// =============================================================================
// server/src/server/RoomManager.ts
//
// Every open room, by invite code. One clock drives them all.
// =============================================================================

import { randomInt } from 'crypto';
import { RequestError } from './protocol';
import { SaveGame } from './records';
import { dealAnyTarget, Room } from './Room';

// No I, L, O, 0 or 1: they are easy to mix up when read out or typed.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 6; // 31^6, about 890 million codes, so guessing one is hopeless

/** How long an empty room waits for someone to come back. */
export const EMPTY_ROOM_SECONDS = 60;

export class RoomManager {
  private readonly rooms: Map<string, Room> = new Map();
  private readonly emptyFor: Map<Room, number> = new Map(); // seconds

  /**
   * @param saveGame  Stores finished games. Without it, nothing is kept.
   * @param dealGame  Creates each game. Tests pass one with a known target.
   */
  constructor(
    private readonly saveGame: SaveGame | null = null,
    private readonly dealGame = dealAnyTarget,
  ) {}

  create(solo: boolean): Room {
    let code: string;
    do {
      code = Array.from({ length: CODE_LENGTH },
        () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
    } while (this.rooms.has(code));

    const room = new Room(code, solo, this.saveGame, this.dealGame);
    this.rooms.set(code, room);
    return room;
  }

  find(code: string): Room {
    const room = this.rooms.get(code);
    if (!room) throw new RequestError('No room with that code');
    return room;
  }

  /**
   * Advance every room one second, and close those empty for too long. A game in
   * progress is always played out first: otherwise, closing the tab on a losing
   * position would keep the loss off a player's record.
   */
  tick(): void {
    for (const room of this.rooms.values()) {
      room.tick();
      const seconds = room.isEmpty ? (this.emptyFor.get(room) ?? 0) + 1 : 0;
      this.emptyFor.set(room, seconds);
      if (seconds >= EMPTY_ROOM_SECONDS && !room.inProgress) {
        this.rooms.delete(room.code);
        this.emptyFor.delete(room);
      }
    }
  }
}
