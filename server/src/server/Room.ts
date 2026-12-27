// =============================================================================
// server/src/server/Room.ts
//
// The people around one table: who is here, who is host, who is playing and who
// is watching. The trading itself is GameSession's job.
//
// Single player is a room too, one that nobody else can join.
//
// PLAYING OR WATCHING (Decision 22):
//   Whoever is connected when a game starts plays it. Anyone who arrives later
//   sees everything but can't trade until the next game, so every result covers
//   the whole game.
//
// SEATS AND TOKENS:
//   Joining gives the client a random secret, the seat token. Showing it again
//   gets the same seat back after a dropped connection or a page refresh. A name
//   alone is not enough, because everyone in the room can see it.
//
//   A signed-in player doesn't need the token: their account is the proof, so
//   they can return from any tab or device. Their seat then needs that account,
//   and the token alone stops working.
//
// WHAT GOES ON A PLAYER'S RECORD (Decision 24):
//   Every game they were signed in for when it started, including any they left.
//   Otherwise people could walk away from losses, or sign in only once ahead,
//   and the record would show nothing but good games (survivorship bias).
// =============================================================================

import { randomUUID } from 'crypto';
import { ClientMessage, MsgGameResult, ServerMessage } from '@click-trading/shared';
import { createBots } from '../bots/roster';
import { CardGame } from '../game/CardGame';
import { randomTarget } from '../game/targets';
import { GameSession } from './GameSession';
import { RequestError } from './protocol';
import { buildRecord, GameRecord, SaveGame } from './records';

export const MAX_PLAYERS = 100;

/** One client's line to the server. */
export interface Connection {
  send(msg: ServerMessage): void;
  close(): void;
}

/** What a player offers to show that a seat is theirs. Null when absent. */
export interface Proof {
  seatToken: string | null;
  userId: string | null; // already verified; null for guests
}

export interface Member {
  readonly id: string;    // used inside GameSession, never shown to others
  readonly token: string; // secret
  readonly name: string;
  userId: string | null;  // account id, never shown to others; null for guests
  connection: Connection | null; // null while disconnected
  playing: boolean;              // has a seat in the current or last game
  recordFor: string | null;      // the account that game counts for
  result: MsgGameResult | null;  // null until that game settles
}

/** A fresh deck, and a target picked at random. */
export const dealAnyTarget = () => new CardGame(undefined, randomTarget());

type RoomRequest = Exclude<ClientMessage, { type: 'CreateRoom' | 'JoinRoom' }>;

export class Room {
  private readonly session: GameSession;
  private members: Member[] = []; // in the order they joined
  private memberCounter = 0;
  private botsEnabled = true;
  private startedAt = new Date();

  /**
   * @param saveGame  Stores finished games, or null to keep nothing.
   * @param dealGame  Creates each new game. Tests pass one with known cards.
   */
  constructor(
    readonly code: string,
    readonly solo: boolean,
    private readonly saveGame: SaveGame | null = null,
    dealGame: () => CardGame = dealAnyTarget,
  ) {
    this.session = new GameSession(dealGame);
  }

  get isEmpty(): boolean {
    return this.members.every(m => m.connection === null);
  }

  get inProgress(): boolean {
    return this.session.inProgress;
  }

  /** Take a seat, or take back the one `proof` shows is yours. */
  join(name: string, proof: Proof, connection: Connection): Member {
    let member = this.findSeat(proof);
    if (!member) {
      member = this.createMember(name);
    } else if (member.connection) {
      // The same seat opened twice, e.g. a duplicated tab: the newest one wins.
      const older = member.connection;
      this.disconnect(member, older);
      older.send({ type: 'Replaced' });
      older.close();
    }

    // Also covers a guest who signs in partway: the seat becomes the account's.
    member.userId ??= proof.userId;
    member.connection = connection;
    connection.send({
      type: 'RoomJoined', code: this.code, name: member.name, seatToken: member.token,
    });
    this.broadcastState();
    this.session.addPlayer(member.id, msg => connection.send(msg));
    if (member.result) connection.send(member.result);
    return member;
  }

  /** The connection was lost. The seat is kept in case they come back. */
  disconnect(member: Member, connection: Connection): void {
    if (member.connection !== connection) return; // a newer one has taken over
    member.connection = null;
    this.session.removePlayer(member.id);
    this.broadcastState();
  }

  /** Act on a request. Throws a RequestError if it isn't allowed. */
  handle(member: Member, msg: RoomRequest): void {
    switch (msg.type) {
      case 'StartGame':
        this.requireHost(member);
        return this.startGame();

      case 'FastForward':
        this.requireHost(member);
        return this.moveClock(() => this.session.fastForward());

      case 'SetBots':
        this.requireHost(member);
        if (this.session.inProgress) throw new RequestError('Bots can only be changed between games');
        this.botsEnabled = msg.enabled;
        return this.broadcastState();

      case 'PlaceOrder':
        if (this.session.inProgress && !member.playing) {
          throw new RequestError('You are watching. You can trade from the next game');
        }
        return this.session.placeOrder(member.id, msg);

      case 'CancelOrder':
        return this.session.cancelOrder(member.id, msg.orderId);
    }
  }

  /** Advance the game clock one second. */
  tick(): void {
    this.moveClock(() => this.session.tick());
  }

  // ---------------------------------------------------------------------------
  // Private helpers
  // ---------------------------------------------------------------------------

  /**
   * The host is whoever has been here longest and is still connected. Working
   * it out each time means there is always one, and a host who drops out and
   * comes back gets the role back.
   */
  private get host(): Member | undefined {
    return this.members.find(m => m.connection !== null);
  }

  private requireHost(member: Member): void {
    if (member !== this.host) throw new RequestError('Only the host can do that');
  }

  private findSeat({ seatToken, userId }: Proof): Member | undefined {
    const byAccount = userId !== null && this.members.find(m => m.userId === userId);
    if (byAccount) return byAccount;
    return this.members.find(m => m.token === seatToken && m.userId === null);
  }

  private createMember(name: string): Member {
    // To anyone but its owner, a solo room doesn't exist.
    if (this.solo && this.members.length > 0) throw new RequestError('No room with that code');

    const sameName = this.members.find(m => m.name.toLowerCase() === name.toLowerCase());
    if (sameName) {
      // Between games, an abandoned seat gives up its name. Someone who closed
      // the tab and opened the invite again should not be locked out.
      if (sameName.connection || this.session.inProgress) {
        throw new RequestError('Someone in this room already has that name');
      }
      this.members = this.members.filter(m => m !== sameName);
    }
    if (this.members.length >= MAX_PLAYERS) throw new RequestError('This room is full');

    this.memberCounter++;
    const member: Member = {
      id: `player_${this.memberCounter}`, token: randomUUID(), name,
      userId: null, connection: null, playing: false, recordFor: null, result: null,
    };
    this.members.push(member);
    return member;
  }

  private startGame(): void {
    if (this.session.inProgress) throw new RequestError('A game is already in progress');
    this.members = this.members.filter(m => m.connection !== null);
    this.members.forEach(m => {
      m.playing = true;
      m.recordFor = m.userId;
      m.result = null;
    });
    this.startedAt = new Date();
    this.session.setBots(this.botsEnabled ? createBots() : []);
    this.broadcastState(); // first, so clients know they are playing
    this.session.startGame();
  }

  /** Run a clock action, and deal with the results if it settled the game. */
  private moveClock(action: () => void): void {
    const wasInProgress = this.session.inProgress;
    action();
    if (wasInProgress && !this.session.inProgress) {
      this.broadcastState();
      this.settle();
    }
  }

  /** Tell each player their own result, and save the game if it counts for anyone. */
  private settle(): void {
    const players = this.members.filter(m => m.playing);
    const record = buildRecord(
      this.session.getSettledGame()!,
      players.map(m => ({ trader: m.id, userId: m.recordFor, name: m.name })),
      this.solo, this.startedAt,
    );
    players.forEach((m, i) => {
      const { pnl, edge } = record.traders[i]; // players come first, in this order
      m.result = {
        type: 'GameResult', pnl, edge,
        record: !this.saveGame ? 'off' : m.recordFor === null ? 'guest' : 'saving',
      };
      m.connection?.send(m.result);
    });
    if (this.saveGame && players.some(m => m.recordFor !== null)) {
      void this.save(this.saveGame, record, players);
    }
  }

  /** Runs in the background: neither this room nor any other waits for it. */
  private async save(saveGame: SaveGame, record: GameRecord, players: Member[]): Promise<void> {
    const waiting = players.map(m => m.result);
    let outcome: 'saved' | 'failed' = 'saved';
    try {
      await saveGame(record);
    } catch (err) {
      outcome = 'failed';
      console.error(`[records] could not save game ${record.id}:`, (err as Error).message);
    }
    players.forEach((m, i) => {
      // Skip guests, and anyone who has started another game in the meantime.
      if (m.result === null || m.result !== waiting[i] || m.result.record !== 'saving') return;
      m.result = { ...m.result, record: outcome };
      m.connection?.send(m.result);
    });
  }

  private broadcastState(): void {
    const host = this.host;
    const msg: ServerMessage = {
      type: 'RoomState',
      code: this.code,
      solo: this.solo,
      botsEnabled: this.botsEnabled,
      // Built field by field, so ids and tokens can't slip through.
      players: this.members.map(m => ({
        name: m.name,
        isHost: m === host,
        connected: m.connection !== null,
        playing: m.playing,
        finalPnL: m.playing ? this.session.getFinalPnL(m.id) : null,
      })),
    };
    this.members.forEach(m => m.connection?.send(msg));
  }
}
