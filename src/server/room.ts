// One room = a lobby plus (once started) one PABLO game. No sockets in here, so every rule
// about who may do what is testable with plain function calls.

import { randomBytes } from 'node:crypto';
import {
  applyAction,
  createGame,
  viewFor,
  type Action,
  type ClientAction,
  type GameEvent,
  type GameState,
  type RoomInfo,
  type Race,
  type RuleOptions,
  type Snapshot,
} from '../shared';
import { DEFAULT_RULES } from '../shared';

export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 4;
/** A seat that stays disconnected this long in the lobby is released. */
export const LOBBY_GRACE_MS = 30_000;

export interface Seat {
  id: string;
  name: string;
  token: string;
  /** Open sockets for this seat. A refresh briefly has two. */
  connections: number;
  disconnectedAt: number | null;
}

export type Fail = { ok: false; code: string; error: string };
export type Done<T = object> = { ok: true } & T;
export type Result<T = object> = Done<T> | Fail;

const fail = (code: string, error: string): Fail => ({ ok: false, code, error });

const ACTION_TYPES = new Set(['peekInitial', 'callPablo', 'draw', 'keep', 'discard', 'usePower', 'skipPower', 'cut', 'giveCard']);

/** Clean up a display name: no control characters, collapsed spaces, 14 characters at most. */
export function cleanName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 14)
    .trim();
}

/** Light shape check before an action reaches the engine. The engine validates the rest. */
export function isClientAction(a: unknown): a is ClientAction {
  if (typeof a !== 'object' || a === null || Array.isArray(a)) return false;
  const t = (a as { type?: unknown }).type;
  return typeof t === 'string' && ACTION_TYPES.has(t);
}

export class Room {
  readonly code: string;
  seats: Seat[] = [];
  hostId = '';
  game: GameState | null = null;
  rules: RuleOptions = { ...DEFAULT_RULES };
  seq = 0;
  gamesPlayed = 0;
  /** Public events from the most recent change, delivered along with the next broadcast. */
  lastEvents: GameEvent[] = [];
  /** Set by the server when two cuts raced and the faster click won. Sent once, with the next broadcast. */
  lastRace: Race | null = null;
  lastActive: number;
  private nextSeat = 1;

  constructor(code: string, now = Date.now()) {
    this.code = code;
    this.lastActive = now;
  }

  // ---------------------------------------------------------- seating ---

  private seat(id: string): Seat | undefined {
    return this.seats.find((s) => s.id === id);
  }

  join(rawName: unknown, now = Date.now()): Result<{ seat: Seat }> {
    if (this.game && this.game.phase !== 'ended') return fail('ALREADY_STARTED', 'This game has already started.');
    if (this.seats.length >= MAX_PLAYERS) return fail('ROOM_FULL', 'This room is full (4 players).');
    let name = cleanName(rawName) || `Player ${this.nextSeat}`;
    const taken = (n: string) => this.seats.some((s) => s.name.toLowerCase() === n.toLowerCase());
    for (let k = 2; taken(name); k++) name = `${cleanName(rawName).slice(0, 11) || 'Player'} ${k}`;
    const seat: Seat = {
      id: `p${this.nextSeat++}`,
      name,
      token: randomBytes(16).toString('hex'),
      connections: 0,
      disconnectedAt: now,
    };
    this.seats.push(seat);
    if (!this.hostId) this.hostId = seat.id;
    this.touch(now);
    return { ok: true, seat };
  }

  /** Find a seat by its secret token. */
  byToken(token: unknown): Seat | undefined {
    if (typeof token !== 'string' || token.length < 8) return undefined;
    return this.seats.find((s) => s.token === token);
  }

  attach(seatId: string, now = Date.now()): void {
    const s = this.seat(seatId);
    if (!s) return;
    s.connections++;
    s.disconnectedAt = null;
    this.touch(now);
  }

  detach(seatId: string, now = Date.now()): void {
    const s = this.seat(seatId);
    if (!s) return;
    s.connections = Math.max(0, s.connections - 1);
    if (s.connections === 0) s.disconnectedAt = now;
    this.touch(now);
  }

  isConnected(seatId: string): boolean {
    return (this.seat(seatId)?.connections ?? 0) > 0;
  }

  /** Leave for good. Leaving a running game ends it for everyone: the others go back to the lobby. */
  leave(seatId: string, now = Date.now()): Result {
    if (!this.seat(seatId)) return fail('NO_SEAT', 'You are not in this room.');
    const running = this.game !== null && this.game.phase !== 'ended';
    this.removeSeat(seatId);
    if (running) this.game = null;
    this.touch(now);
    return { ok: true };
  }

  /** The host stops the current match. Everyone stays in the room and returns to the lobby. */
  endMatch(seatId: string): Result {
    if (seatId !== this.hostId) return fail('NOT_HOST', 'Only the host can end the match.');
    if (!this.game) return fail('NO_GAME', 'There is no match to end.');
    this.game = null;
    this.bump([]);
    return { ok: true };
  }

  private removeSeat(seatId: string): void {
    this.seats = this.seats.filter((s) => s.id !== seatId);
    if (this.hostId === seatId) this.hostId = this.seats[0]?.id ?? '';
  }

  /** Housekeeping: free seats whose owner never came back, in the lobby or between games. */
  pruneLobby(now = Date.now()): boolean {
    if (this.game && this.game.phase !== 'ended') return false;
    const before = this.seats.length;
    for (const s of [...this.seats]) {
      if (s.connections === 0 && s.disconnectedAt !== null && now - s.disconnectedAt > LOBBY_GRACE_MS) {
        this.removeSeat(s.id);
      }
    }
    return this.seats.length !== before;
  }

  get empty(): boolean {
    return this.seats.length === 0;
  }

  get anyoneConnected(): boolean {
    return this.seats.some((s) => s.connections > 0);
  }

  touch(now = Date.now()): void {
    this.lastActive = now;
  }

  // ------------------------------------------------------------- game ---

  setRules(seatId: string, patch: Partial<RuleOptions>): Result {
    if (seatId !== this.hostId) return fail('NOT_HOST', 'Only the host can change the rules.');
    if (this.game && this.game.phase !== 'ended') return fail('IN_GAME', 'Rules can only change between games.');
    if (typeof patch?.wrongCutRevealedToAll === 'boolean') this.rules.wrongCutRevealedToAll = patch.wrongCutRevealedToAll;
    const limit = patch?.pabloMaxScore;
    if (limit === null || (typeof limit === 'number' && Number.isInteger(limit) && limit >= 0 && limit <= 30)) {
      this.rules.pabloMaxScore = limit;
    }
    this.bump([]);
    return { ok: true };
  }

  start(seatId: string, seed?: number): Result {
    if (seatId !== this.hostId) return fail('NOT_HOST', 'Only the host can start the game.');
    if (this.game) return fail('ALREADY_STARTED', 'The game has already started.');
    const gate = this.canDeal();
    if (!gate.ok) return gate;
    this.deal(undefined, seed);
    return { ok: true };
  }

  rematch(seatId: string, seed?: number): Result {
    if (seatId !== this.hostId) return fail('NOT_HOST', 'Only the host can start the next game.');
    if (!this.game || this.game.phase !== 'ended') return fail('NOT_FINISHED', 'The current game is not finished.');
    const gate = this.canDeal();
    if (!gate.ok) return gate;
    // The first player rotates to the next seat that is still in the room.
    const old = this.game.players.map((p) => p.id);
    const oldFirst = this.game.firstPlayer;
    let first = 0;
    for (let k = 1; k <= old.length; k++) {
      const id = old[(oldFirst + k) % old.length];
      const idx = this.seats.findIndex((s) => s.id === id);
      if (idx >= 0) {
        first = idx;
        break;
      }
    }
    this.deal(first, seed);
    return { ok: true };
  }

  private canDeal(): Result {
    if (this.seats.length < MIN_PLAYERS) return fail('TOO_FEW', 'You need at least 2 players.');
    const away = this.seats.find((s) => s.connections === 0);
    if (away) return fail('PLAYER_AWAY', `${away.name} is disconnected. Wait for them to come back.`);
    return { ok: true };
  }

  private deal(firstPlayer?: number, seed?: number): void {
    this.game = createGame(
      this.seats.map((s) => ({ id: s.id, name: s.name })),
      { seed, firstPlayer, rules: this.rules },
    );
    this.gamesPlayed++;
    this.bump([]);
  }

  /**
   * Apply one player action. The seat comes from the connection, never from the message.
   */
  act(seatId: string, action: unknown): Result {
    return this.actMany([{ seat: seatId, action }])[0];
  }

  /**
   * Apply several actions in the given order and tell everyone about them in one go. The server uses this
   * to put near-simultaneous cuts into the order they were really clicked in, not the order they arrived.
   */
  actMany(items: { seat: string; action: unknown }[]): Result[] {
    const events: GameEvent[] = [];
    let changed = false;
    const results = items.map(({ seat, action }): Result => {
      if (!this.game) return fail('NO_GAME', 'The game has not started yet.');
      if (!this.seat(seat)) return fail('NO_SEAT', 'You are not in this room.');
      if (!isClientAction(action)) return fail('BAD_ACTION', 'That is not a valid move.');
      const r = applyAction(this.game, { ...(action as object), player: seat } as Action);
      if (!r.ok) return fail(r.error.code, r.error.message);
      this.game = r.state;
      events.push(...r.events);
      changed = true;
      return { ok: true };
    });
    if (changed) this.bump(events);
    return results;
  }

  private bump(events: GameEvent[]): void {
    this.seq++;
    this.lastEvents = events;
    this.lastRace = null;
    this.touch();
  }

  // -------------------------------------------------------- snapshots ---

  info(): RoomInfo {
    return {
      code: this.code,
      hostId: this.hostId,
      started: this.game !== null,
      players: this.seats.map((s) => ({ id: s.id, name: s.name, connected: s.connections > 0 })),
      gamesPlayed: this.gamesPlayed,
      rules: { ...this.rules },
    };
  }

  /** Everything one seat is allowed to see. `withEvents` is false for joins and reconnects. */
  snapshot(seatId: string, withEvents: boolean): Snapshot {
    return {
      you: seatId,
      room: this.info(),
      view: this.game && this.game.players.some((p) => p.id === seatId) ? viewFor(this.game, seatId) : null,
      seq: this.seq,
      events: withEvents ? this.lastEvents : [],
      race: withEvents ? this.lastRace : null,
    };
  }

  /** Called after join/leave/connect changes so clients re-render the roster. */
  roster(): void {
    this.seq++;
    this.lastEvents = [];
    this.lastRace = null;
  }
}
