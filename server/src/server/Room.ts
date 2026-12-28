// =============================================================================
// server/src/server/Room.ts
//
// The people around one table: who is here, who is host, who is playing and who
// is watching. The trading itself is GameSession's job.
//
// Single player is a room too, one that nobody else can join.
//
// A SESSION IS FIVE ROUNDS (Decision 27):
//
//   ──start──► round ──settles──► break ──20s, or the host──► round ──► ...
//     ▲                                                                  │
//     └───────────── over, until the host starts another ◄──the fifth────┘
//
//   Every round has its own target, deck and empty book, and settles by itself.
//   Only the score carries over.
//
// PLAYING OR WATCHING (Decision 22):
//   Whoever is connected when a round starts plays it. Anyone who arrives later
//   sees everything but can't trade until the next one, so every result covers
//   the whole round. Someone who drops out keeps their seat and their score
//   until the session is over, but sits out rounds that start without them.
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
//   Every round they were signed in for when it started, including any they left.
//   Otherwise people could walk away from losses, or sign in only once ahead,
//   and the record would show nothing but good rounds (survivorship bias).
// =============================================================================

import { randomUUID } from 'crypto';
import { ClientMessage, RoundResult, ServerMessage } from '@click-trading/shared';
import { createBots } from '../bots/roster';
import { CardGame } from '../game/CardGame';
import { shuffle } from '../game/deck';
import { TARGETS } from '../game/targets';
import { GameSession } from './GameSession';
import { RequestError } from './protocol';
import { buildRecord, GameRecord, SaveGame } from './records';

export const MAX_PLAYERS = 100;
export const BREAK_SECONDS = 20;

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
  playing: boolean;              // dealt into the current or last round
  recordFor: string | null;      // the account that round counts for
  results: RoundResult[];        // this session, one per round they finished
}

/** One round per target, in a random order, each with a fresh deck. */
export const dealSession = () =>
  shuffle(Object.values(TARGETS)).map(target => new CardGame(undefined, target));

type RoomRequest = Exclude<ClientMessage, { type: 'CreateRoom' | 'JoinRoom' }>;

export class Room {
  private readonly table: GameSession;
  private sessionId = randomUUID();           // for the records only
  private rounds: CardGame[];
  private finished = 0;                       // rounds settled this session
  private breakSeconds: number | null = null; // left to wait; null if not on a break
  private members: Member[] = []; // in the order they joined
  private memberCounter = 0;
  private botsEnabled = true;
  private startedAt = new Date();

  /**
   * @param saveGame  Stores finished games, or null to keep nothing.
   * @param deal      Creates each session's rounds. Tests pass known cards.
   */
  constructor(
    readonly code: string,
    readonly solo: boolean,
    private readonly saveGame: SaveGame | null = null,
    private readonly deal: () => CardGame[] = dealSession,
  ) {
    this.rounds = this.deal();
    this.table = new GameSession(() => this.rounds[this.finished]);
  }

  get isEmpty(): boolean {
    return this.members.every(m => m.connection === null);
  }

  get roundInProgress(): boolean {
    return this.table.inProgress;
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
    connection.send(this.sessionMessage());
    this.sendResults(member);
    this.table.addPlayer(member.id, msg => connection.send(msg));
    return member;
  }

  /** The connection was lost. The seat is kept in case they come back. */
  disconnect(member: Member, connection: Connection): void {
    if (member.connection !== connection) return; // a newer one has taken over
    member.connection = null;
    this.table.removePlayer(member.id);
    this.broadcastState();
  }

  /** Act on a request. Throws a RequestError if it isn't allowed. */
  handle(member: Member, msg: RoomRequest): void {
    switch (msg.type) {
      case 'StartGame':
        this.requireHost(member);
        return this.startRound();

      case 'FastForward':
        this.requireHost(member);
        return this.moveClock(() => this.table.fastForward());

      case 'SetBots':
        this.requireHost(member);
        if (this.table.inProgress) throw new RequestError('Bots can only be changed between rounds');
        this.botsEnabled = msg.enabled;
        return this.broadcastState();

      case 'PlaceOrder':
        if (this.table.inProgress && !member.playing) {
          throw new RequestError('You are watching. You can trade from the next round');
        }
        return this.table.placeOrder(member.id, msg);

      case 'CancelOrder':
        return this.table.cancelOrder(member.id, msg.orderId);
    }
  }

  /** Advance the clock one second. */
  tick(): void {
    if (this.breakSeconds === null) return this.moveClock(() => this.table.tick());
    if (this.isEmpty) return; // no one to play the next round, so wait for someone
    this.breakSeconds--;
    if (this.breakSeconds === 0) this.startRound();
    else this.broadcast(this.sessionMessage());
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
      // Between sessions, an abandoned seat gives up its name. Someone who closed
      // the tab and opened the invite again should not be locked out.
      if (sameName.connection || this.table.inProgress || this.breakSeconds !== null) {
        throw new RequestError('Someone in this room already has that name');
      }
      this.members = this.members.filter(m => m !== sameName);
    }
    if (this.members.length >= MAX_PLAYERS) throw new RequestError('This room is full');

    this.memberCounter++;
    const member: Member = {
      id: `player_${this.memberCounter}`, token: randomUUID(), name,
      userId: null, connection: null, playing: false, recordFor: null, results: [],
    };
    this.members.push(member);
    return member;
  }

  /** Start the next round, or a new session if there isn't one. */
  private startRound(): void {
    if (this.table.inProgress) throw new RequestError('A round is already in progress');
    this.breakSeconds = null;
    if (this.finished === this.rounds.length) {
      this.sessionId = randomUUID();
      this.rounds = this.deal();
      this.finished = 0;
    }
    if (this.finished === 0) {
      this.members = this.members.filter(m => m.connection !== null);
      this.members.forEach(m => {
        m.results = [];
        this.sendResults(m);
      });
    }
    this.members.forEach(m => {
      m.playing = m.connection !== null;
      m.recordFor = m.userId;
    });
    this.startedAt = new Date();
    this.table.setBots(this.botsEnabled ? createBots() : []);
    this.broadcastState(); // first, so clients know which round it is, and who plays
    this.broadcast(this.sessionMessage());
    this.table.startGame();
  }

  /** Run a clock action, and deal with the results if it settled the round. */
  private moveClock(action: () => void): void {
    const wasInProgress = this.table.inProgress;
    action();
    if (wasInProgress && !this.table.inProgress) this.settle();
  }

  /** Score the round, save it if it counts for anyone, and start the break. */
  private settle(): void {
    this.finished++;
    const game = this.table.getSettledGame()!;
    const players = this.members.filter(m => m.playing);
    const record = buildRecord(
      game,
      players.map(m => ({ trader: m.id, userId: m.recordFor, name: m.name })),
      {
        sessionId: this.sessionId, round: this.finished, rounds: this.rounds.length,
        solo: this.solo, startedAt: this.startedAt,
      },
    );
    if (this.finished < this.rounds.length) this.breakSeconds = BREAK_SECONDS;

    players.forEach((m, i) => {
      const { pnl, edge } = record.traders[i]; // players come first, in this order
      m.results.push({
        round: this.finished, target: game.contract.name, pnl, edge,
        record: !this.saveGame ? 'off' : m.recordFor === null ? 'guest' : 'saving',
      });
      this.sendResults(m);
    });
    this.broadcastState();
    this.broadcast(this.sessionMessage());
    if (this.saveGame && players.some(m => m.recordFor !== null)) {
      void this.save(this.saveGame, record, players);
    }
  }

  /**
   * Runs in the background: neither this room nor any other waits for it. The
   * next round may well have started by the time it is done.
   */
  private async save(saveGame: SaveGame, record: GameRecord, players: Member[]): Promise<void> {
    const waiting = players.map(m => m.results[m.results.length - 1]);
    let outcome: 'saved' | 'failed' = 'saved';
    try {
      await saveGame(record);
    } catch (err) {
      outcome = 'failed';
      console.error(`[records] could not save game ${record.id}:`, (err as Error).message);
    }
    players.forEach((m, i) => {
      const at = m.results.indexOf(waiting[i]);
      // Skip guests, and anyone who is in a new session by now.
      if (at < 0 || waiting[i].record !== 'saving') return;
      m.results[at] = { ...waiting[i], record: outcome };
      this.sendResults(m);
    });
  }

  private sendResults(member: Member): void {
    member.connection?.send({ type: 'MyResults', results: member.results });
  }

  private broadcast(msg: ServerMessage): void {
    this.members.forEach(m => m.connection?.send(msg));
  }

  private sessionMessage(): ServerMessage {
    return {
      type: 'SessionUpdate',
      // During a break, and once it is all over, the last round is still on show.
      round: this.breakSeconds === null
        ? Math.min(this.finished + 1, this.rounds.length) : this.finished,
      rounds: this.rounds.length,
      next: this.breakSeconds === null ? null : {
        contract: this.rounds[this.finished].getState().contract,
        startsIn: this.breakSeconds,
      },
    };
  }

  private broadcastState(): void {
    const host = this.host;
    this.broadcast({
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
        finalPnL: m.playing ? this.table.getFinalPnL(m.id) : null,
        sessionPnL: m.results.length ? m.results.reduce((sum, r) => sum + r.pnl, 0) : null,
        roundsPlayed: m.results.length,
      })),
    });
  }
}
