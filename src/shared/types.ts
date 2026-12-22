// Shared types for the PABLO rules engine.
// Everything here is plain JSON-serializable data, so the same state can live on
// the server, be snapshotted, and be sent (after filtering through viewFor) to clients.

export type Suit = 'S' | 'H' | 'D' | 'C';
export type Rank = 'A' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | '10' | 'J' | 'Q' | 'K';
export type CardRank = Rank | 'JOKER';

export interface Card {
  /** Unique per physical card (0..107). Two identical-looking cards have different ids. */
  id: number;
  rank: CardRank;
  /** null for jokers */
  suit: Suit | null;
}

/**
 * peek  - opening phase, every player memorizes 2 of their own cards
 * draw  - current player must draw (may call Pablo first)
 * drawn - current player holds a drawn card and must keep or discard it
 * power - current player discarded a 7/8/9 and may use or skip its power
 * ended - game over, see GameState.result
 */
export type Phase = 'peek' | 'draw' | 'drawn' | 'power' | 'ended';
export type PowerRank = 7 | 8 | 9;

export interface RuleOptions {
  /**
   * When a cut guess is wrong the flipped card goes back face-down.
   * false (default): only the cutter sees it. true: everyone sees it.
   */
  wrongCutRevealedToAll: boolean;
  /**
   * In a round where someone called Pablo, a player only wins with a total at or below this limit.
   * If even the lowest total is above it, nobody wins. null = no limit.
   */
  pabloMaxScore: number | null;
}

export interface PlayerState {
  id: string;
  name: string;
  /** Positional deck. null = gap (card was cut away). Penalty cards are appended at the end. */
  slots: (Card | null)[];
  /** Ids of cards this player has seen and can still place. Knowledge travels with the card. */
  known: number[];
  /** Finished the opening peek. */
  peeked: boolean;
}

export interface GameState {
  phase: Phase;
  players: PlayerState[];
  /** Top of the pile is the LAST element. */
  drawPile: Card[];
  /** Top of the pile is the LAST element. */
  discardPile: Card[];
  /** Index into players. Turn order is increasing index (= counter-clockwise seating). */
  current: number;
  /** Card the current player has drawn and not yet kept/discarded. Private to them. */
  held: Card | null;
  pendingPower: PowerRank | null;
  /** true when the top discard may be cut (one cut per discard). */
  cutOpen: boolean;
  /**
   * A cut on an opponent's card succeeded and the cutter still has to choose which of their own cards to
   * hand over. Everything except `giveCard` by the cutter is refused until then.
   */
  pendingGive: { cutter: string; owner: string; slot: number } | null;
  /** Index of the player who called Pablo, or null. */
  pabloCaller: number | null;
  firstPlayer: number;
  /** Seeded PRNG state, so the engine stays pure and replayable. */
  rng: number;
  rules: RuleOptions;
  result: GameResult | null;
}

export interface GameResult {
  reason: 'emptyDeck' | 'pablo' | 'noCards';
  scores: Record<string, number>;
  /** Everyone with the lowest score (ties all win). */
  winners: string[];
  pabloCaller: string | null;
  /** The limit that applied to winning (null when nobody called Pablo or the rule is off). */
  pabloLimit: number | null;
  emptyDeckPlayer?: string;
  /** Final reveal of every hand. */
  hands: Record<string, (Card | null)[]>;
}

export interface SlotRef {
  player: string;
  slot: number;
}

export type Action =
  | { type: 'peekInitial'; player: string; slots: [number, number] }
  | { type: 'callPablo'; player: string }
  | { type: 'draw'; player: string }
  | { type: 'keep'; player: string; slot: number }
  | { type: 'discard'; player: string }
  /** 7: target = own slot. 8: target = opponent slot. 9: target + second = any two cards (blind swap). */
  | { type: 'usePower'; player: string; target?: SlotRef; second?: SlotRef }
  | { type: 'skipPower'; player: string }
  /**
   * Guess that `target` matches the rank on top of the discard pile.
   * `give` is optional. When the target is an opponent's card and the guess is right, the cutter hands
   * over one of their own cards: if `give` was sent it happens at once, otherwise the game waits for a
   * `giveCard` action. Splitting it lets the fast part (the cut) be decided before the slow part (the choice).
   * `top` is the id of the discard the cutter was looking at. If the pile moved on, the cut is refused
   * without a penalty, so network delay can never cost a card.
   */
  | { type: 'cut'; player: string; target: SlotRef; give?: number; top?: number }
  /** The cutter picks which of their own cards to hand over after a successful cut on an opponent. */
  | { type: 'giveCard'; player: string; slot: number };

export type ErrorCode =
  | 'GAME_OVER'
  | 'UNKNOWN_PLAYER'
  | 'BAD_ACTION'
  | 'WRONG_PHASE'
  | 'NOT_YOUR_TURN'
  | 'BAD_SLOT'
  | 'BAD_TARGET'
  | 'EMPTY_SLOT'
  | 'ALREADY_PEEKED'
  | 'PABLO_ALREADY_CALLED'
  | 'NO_DISCARD'
  | 'CUT_CLOSED'
  | 'NEED_GIVE_CARD'
  | 'NO_POWER'
  | 'BAD_POWER_ARGS'
  | 'AWAITING_GIVE'
  | 'NO_PENDING_GIVE'
  | 'NOT_CUTTER'
  | 'STALE_PILE';

export interface EngineError {
  code: ErrorCode;
  message: string;
}

/** Events never contain information the whole table couldn't see. Private info goes through viewFor. */
export type GameEvent =
  | { type: 'turnStarted'; player: string }
  | { type: 'peekedInitial'; player: string }
  | { type: 'pabloCalled'; player: string }
  | { type: 'drew'; player: string }
  | { type: 'kept'; player: string; slot: number; replaced: Card | null }
  | { type: 'discarded'; player: string; card: Card }
  | { type: 'powerStarted'; player: string; power: PowerRank }
  | { type: 'peekedOwn'; player: string; slot: number }
  | { type: 'peekedOpponent'; player: string; target: SlotRef }
  | { type: 'swapped'; player: string; a: SlotRef; b: SlotRef }
  | { type: 'powerSkipped'; player: string }
  | {
      type: 'cutSucceeded';
      player: string;
      target: SlotRef;
      card: Card;
      gave?: { fromSlot: number };
      /** The cut was on an opponent and the cutter has not chosen the card to hand over yet. */
      awaitsGive?: boolean;
    }
  | { type: 'cutGave'; player: string; fromSlot: number; to: SlotRef }
  | { type: 'cutFailed'; player: string; target: SlotRef; card?: Card; penaltySlot: number | null }
  | { type: 'reshuffled'; count: number }
  | { type: 'gameEnded'; result: GameResult };

export type ActionResult =
  | { ok: true; state: GameState; events: GameEvent[] }
  | { ok: false; error: EngineError };

export type SlotView =
  | { kind: 'gap' }
  | { kind: 'down' }
  | { kind: 'up'; card: Card };

/** What one player is allowed to know. This is the only thing that should be sent to a client. */
export interface PlayerView {
  you: string;
  phase: Phase;
  current: string;
  players: { id: string; name: string; slots: SlotView[]; peeked: boolean }[];
  drawCount: number;
  discardTop: Card | null;
  discardCount: number;
  /** Only populated for the player holding the card. */
  held: Card | null;
  someoneHolding: boolean;
  pendingPower: PowerRank | null;
  cutAvailable: boolean;
  pabloCaller: string | null;
  finalRound: boolean;
  /** Someone cut an opponent's card and is choosing which of their own cards to hand over. */
  pendingGive: { cutter: string; owner: string; slot: number } | null;
  pabloMaxScore: number | null;
  result: GameResult | null;
}
