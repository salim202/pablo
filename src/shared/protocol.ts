// Wire protocol between the browser client and the server (Socket.IO).
// Rule: the server never sends anything except a per-seat Snapshot, and a Snapshot is built from viewFor().

import type { Action, GameEvent, PlayerView, RuleOptions } from './types';

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** What a client may send. The server fills in `player` from the socket's own seat, never from the client. */
export type ClientAction = DistributiveOmit<Action, 'player'>;

export type Ack<T = object> = ({ ok: true } & T) | { ok: false; code: string; error: string };

export interface RoomPlayer {
  id: string;
  name: string;
  connected: boolean;
}

export interface RoomInfo {
  code: string;
  hostId: string;
  /** A game has been dealt (it may be finished). */
  started: boolean;
  players: RoomPlayer[];
  gamesPlayed: number;
  rules: RuleOptions;
}

/** Two or more players cut at nearly the same moment and the server picked the fastest click. */
export interface Race {
  winner: string;
  loser: string;
  /** How much earlier the winner's click was, after allowing for each player's connection delay. */
  marginMs: number;
  /** The winner's message reached the server after the loser's, but their click came first. */
  overturned: boolean;
}

export interface Snapshot {
  /** Your seat id. */
  you: string;
  room: RoomInfo;
  /** null while the room is still in the lobby. */
  view: PlayerView | null;
  /** Increases by one on every change to the game. Used to de-duplicate events. */
  seq: number;
  /** Public events caused by the change that produced this snapshot (empty on joins and reconnects). */
  events: GameEvent[];
  /** Present on the one broadcast that settled a close cut. */
  race: Race | null;
}

export interface ClientToServerEvents {
  create: (p: { name: string }, ack: (r: Ack<{ code: string; token: string }>) => void) => void;
  join: (p: { code: string; name: string }, ack: (r: Ack<{ code: string; token: string }>) => void) => void;
  rejoin: (p: { code: string; token: string }, ack: (r: Ack<{ code: string }>) => void) => void;
  rules: (p: Partial<RuleOptions>, ack: (r: Ack) => void) => void;
  start: (ack: (r: Ack) => void) => void;
  act: (a: ClientAction, ack: (r: Ack) => void) => void;
  rematch: (ack: (r: Ack) => void) => void;
  endMatch: (ack: (r: Ack) => void) => void;
  leave: (ack: (r: Ack) => void) => void;
}

export interface ServerToClientEvents {
  state: (s: Snapshot) => void;
  /** The server measures each connection's round-trip time with this. The page must answer at once. */
  latency: (ack: () => void) => void;
}
