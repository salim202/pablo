// PABLO rules engine: pure, deterministic, no I/O.
//   applyAction(state, action) -> { ok, state, events } | { ok: false, error }
// The input state is never mutated. Randomness comes from the seed stored in the state.

import type {
  Action,
  ActionResult,
  Card,
  EngineError,
  ErrorCode,
  GameEvent,
  GameState,
  PlayerState,
  PowerRank,
  Rank,
  RuleOptions,
  SlotRef,
  Suit,
} from './types';

export const HAND_SIZE = 4;
export const DEFAULT_RULES: RuleOptions = { wrongCutRevealedToAll: false, pabloMaxScore: 4 };

const RANKS: Rank[] = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const SUITS: Suit[] = ['S', 'H', 'D', 'C'];

// ---------------------------------------------------------------- cards ---

/** 108 cards: two standard 52-card decks plus 4 jokers. Ids are 0..107. */
export function buildDeck(): Card[] {
  const cards: Card[] = [];
  let id = 0;
  for (let copy = 0; copy < 2; copy++) {
    for (const suit of SUITS) {
      for (const rank of RANKS) cards.push({ id: id++, rank, suit });
    }
  }
  for (let j = 0; j < 4; j++) cards.push({ id: id++, rank: 'JOKER', suit: null });
  return cards;
}

/** Ace 1, 2-10 face value, J/Q/K 10, King of Diamonds -2, Joker -1. */
export function cardValue(card: Card): number {
  if (card.rank === 'JOKER') return -1;
  if (card.rank === 'K' && card.suit === 'D') return -2;
  if (card.rank === 'A') return 1;
  if (card.rank === 'J' || card.rank === 'Q' || card.rank === 'K') return 10;
  return Number(card.rank);
}

export function handScore(slots: (Card | null)[]): number {
  return slots.reduce((sum, c) => sum + (c ? cardValue(c) : 0), 0);
}

// ------------------------------------------------------------------ rng ---

/** mulberry32. Advances holder.rng and returns a float in [0, 1). */
function nextRandom(holder: { rng: number }): number {
  holder.rng = (holder.rng + 0x6d2b79f5) >>> 0;
  let t = holder.rng;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function shuffle<T>(arr: T[], holder: { rng: number }): void {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(nextRandom(holder) * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
}

// ---------------------------------------------------------------- setup ---

export interface CreateOptions {
  seed?: number;
  /** Index of the player who starts. Random if omitted. */
  firstPlayer?: number;
  rules?: Partial<RuleOptions>;
}

export function createGame(players: { id: string; name: string }[], opts: CreateOptions = {}): GameState {
  if (players.length < 2 || players.length > 4) throw new Error('PABLO needs 2-4 players');
  if (new Set(players.map((p) => p.id)).size !== players.length) throw new Error('Player ids must be unique');

  const state: GameState = {
    phase: 'peek',
    players: players.map((p) => ({ id: p.id, name: p.name, slots: [], known: [], peeked: false })),
    drawPile: buildDeck(),
    discardPile: [],
    current: 0,
    held: null,
    pendingPower: null,
    cutOpen: false,
    pendingGive: null,
    pabloCaller: null,
    firstPlayer: 0,
    rng: (opts.seed ?? Math.floor(Math.random() * 2 ** 32)) >>> 0,
    rules: { ...DEFAULT_RULES, ...opts.rules },
    result: null,
  };

  shuffle(state.drawPile, state);
  state.firstPlayer = opts.firstPlayer ?? Math.floor(nextRandom(state) * players.length);
  state.current = state.firstPlayer;
  for (const p of state.players) {
    for (let i = 0; i < HAND_SIZE; i++) p.slots.push(state.drawPile.pop()!);
  }
  return state;
}

/** Rematch with the same players: the first player rotates to the next seat. */
export function nextGame(prev: GameState, opts: { seed?: number } = {}): GameState {
  return createGame(
    prev.players.map((p) => ({ id: p.id, name: p.name })),
    {
      seed: opts.seed,
      firstPlayer: (prev.firstPlayer + 1) % prev.players.length,
      rules: prev.rules,
    },
  );
}

// -------------------------------------------------------------- actions ---

interface Ctx {
  s: GameState;
  ev: GameEvent[];
  me: number;
}

/** State is plain JSON, so a JSON round-trip is a portable deep copy (structuredClone is missing in older browsers). */
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

const err = (code: ErrorCode, message: string): EngineError => ({ code, message });
const isErr = (x: unknown): x is EngineError =>
  typeof x === 'object' && x !== null && 'code' in x && 'message' in x;

export function applyAction(prev: GameState, action: Action): ActionResult {
  if (prev.phase === 'ended') return { ok: false, error: err('GAME_OVER', 'The game is over.') };

  const s = clone(prev);
  const me = s.players.findIndex((p) => p.id === action.player);
  if (me < 0) return { ok: false, error: err('UNKNOWN_PLAYER', 'Unknown player.') };

  const ctx: Ctx = { s, ev: [], me };
  let e: EngineError | undefined;
  // A successful cut on an opponent freezes the table until the cutter has handed over a card.
  if (s.pendingGive && action.type !== 'giveCard') {
    const who = s.players.find((p) => p.id === s.pendingGive!.cutter)?.name ?? 'The cutter';
    return { ok: false, error: err('AWAITING_GIVE', `${who} is choosing a card to hand over. Wait a moment.`) };
  }
  switch (action.type) {
    case 'peekInitial':
      e = peekInitial(ctx, action.slots);
      break;
    case 'callPablo':
      e = callPablo(ctx);
      break;
    case 'draw':
      e = draw(ctx);
      break;
    case 'keep':
      e = keep(ctx, action.slot);
      break;
    case 'discard':
      e = discard(ctx);
      break;
    case 'usePower':
      e = usePower(ctx, action.target, action.second);
      break;
    case 'skipPower':
      e = skipPower(ctx);
      break;
    case 'cut':
      e = cut(ctx, action.target, action.give, action.top);
      break;
    case 'giveCard':
      e = giveCard(ctx, action.slot);
      break;
    default:
      e = err('BAD_ACTION', 'Unknown action.');
  }
  if (e) return { ok: false, error: e };
  return { ok: true, state: s, events: ctx.ev };
}

function requireTurn(ctx: Ctx, phase: GameState['phase']): EngineError | undefined {
  const { s, me } = ctx;
  if (s.phase === 'peek') return err('WRONG_PHASE', 'Everyone is still memorizing their opening cards.');
  if (s.current !== me) return err('NOT_YOUR_TURN', 'It is not your turn.');
  if (s.phase !== phase) return err('WRONG_PHASE', `You can't do that right now (phase: ${s.phase}).`);
  return undefined;
}

function addKnown(p: PlayerState, cardId: number): void {
  if (!p.known.includes(cardId)) p.known.push(cardId);
}

// -- opening peek

function peekInitial(ctx: Ctx, slots: [number, number]): EngineError | undefined {
  const { s, ev, me } = ctx;
  const p = s.players[me];
  if (s.phase !== 'peek') return err('WRONG_PHASE', 'The opening peek is over.');
  if (p.peeked) return err('ALREADY_PEEKED', 'You already peeked at your opening cards.');
  if (!Array.isArray(slots) || slots.length !== 2) return err('BAD_SLOT', 'Pick exactly two of your cards.');
  const [a, b] = slots;
  for (const i of [a, b]) {
    if (!Number.isInteger(i) || i < 0 || i >= p.slots.length || !p.slots[i]) {
      return err('BAD_SLOT', 'Pick two of your own cards.');
    }
  }
  if (a === b) return err('BAD_SLOT', 'Pick two different cards.');

  addKnown(p, p.slots[a]!.id);
  addKnown(p, p.slots[b]!.id);
  p.peeked = true;
  ev.push({ type: 'peekedInitial', player: p.id });

  if (s.players.every((q) => q.peeked)) {
    s.phase = 'draw';
    s.current = s.firstPlayer;
    ev.push({ type: 'turnStarted', player: s.players[s.current].id });
  }
  return undefined;
}

// -- Pablo call (free action)

function callPablo(ctx: Ctx): EngineError | undefined {
  const { s, ev, me } = ctx;
  const t = requireTurn(ctx, 'draw');
  if (t) return t;
  if (s.pabloCaller !== null) return err('PABLO_ALREADY_CALLED', 'Pablo has already been called.');
  s.pabloCaller = me;
  ev.push({ type: 'pabloCalled', player: s.players[me].id });
  return undefined; // the turn is NOT consumed
}

// -- draw / keep / discard

function draw(ctx: Ctx): EngineError | undefined {
  const { s, ev, me } = ctx;
  const t = requireTurn(ctx, 'draw');
  if (t) return t;
  const card = drawCard(s, ev);
  if (!card) {
    finish(ctx, 'noCards');
    return undefined;
  }
  s.held = card;
  s.phase = 'drawn';
  ev.push({ type: 'drew', player: s.players[me].id });
  return undefined;
}

function keep(ctx: Ctx, slot: number): EngineError | undefined {
  const { s, ev, me } = ctx;
  const t = requireTurn(ctx, 'drawn');
  if (t) return t;
  const p = s.players[me];
  if (!Number.isInteger(slot) || slot < 0 || slot >= p.slots.length) return err('BAD_SLOT', 'No such slot.');

  const held = s.held!;
  const replaced = p.slots[slot]; // may be a gap
  p.slots[slot] = held;
  addKnown(p, held.id); // you saw it when you drew it
  s.held = null;
  if (replaced) {
    s.discardPile.push(replaced);
    s.cutOpen = true;
  }
  ev.push({ type: 'kept', player: p.id, slot, replaced });
  // Rule: swapped-out cards never trigger 7/8/9 powers.
  endTurn(ctx);
  return undefined;
}

function discard(ctx: Ctx): EngineError | undefined {
  const { s, ev, me } = ctx;
  const t = requireTurn(ctx, 'drawn');
  if (t) return t;
  const card = s.held!;
  s.held = null;
  s.discardPile.push(card);
  s.cutOpen = true;
  ev.push({ type: 'discarded', player: s.players[me].id, card });

  if (card.rank === '7' || card.rank === '8' || card.rank === '9') {
    s.phase = 'power';
    s.pendingPower = Number(card.rank) as PowerRank;
    ev.push({ type: 'powerStarted', player: s.players[me].id, power: s.pendingPower });
  } else {
    endTurn(ctx);
  }
  return undefined;
}

// -- powers

type Resolved = { pIdx: number; slot: number; card: Card | null };

function resolve(s: GameState, ref: SlotRef | undefined): Resolved | EngineError {
  if (!ref) return err('BAD_POWER_ARGS', 'Missing target.');
  const pIdx = s.players.findIndex((p) => p.id === ref.player);
  if (pIdx < 0) return err('BAD_TARGET', 'Unknown target player.');
  const p = s.players[pIdx];
  if (!Number.isInteger(ref.slot) || ref.slot < 0 || ref.slot >= p.slots.length) {
    return err('BAD_SLOT', 'No such slot.');
  }
  return { pIdx, slot: ref.slot, card: p.slots[ref.slot] };
}

function usePower(ctx: Ctx, target?: SlotRef, second?: SlotRef): EngineError | undefined {
  const { s, ev, me } = ctx;
  const t = requireTurn(ctx, 'power');
  if (t) return t;
  const p = s.players[me];
  const power = s.pendingPower;
  if (power === null) return err('NO_POWER', 'There is no power to use.');

  const a = resolve(s, target);
  if (isErr(a)) return a;
  if (!a.card) return err('EMPTY_SLOT', 'That slot is empty.');

  if (power === 7) {
    if (a.pIdx !== me) return err('BAD_POWER_ARGS', '7 lets you peek at one of YOUR OWN cards.');
    addKnown(p, a.card.id);
    ev.push({ type: 'peekedOwn', player: p.id, slot: a.slot });
  } else if (power === 8) {
    if (a.pIdx === me) return err('BAD_POWER_ARGS', "8 lets you peek at an OPPONENT's card.");
    addKnown(p, a.card.id);
    ev.push({ type: 'peekedOpponent', player: p.id, target: { player: s.players[a.pIdx].id, slot: a.slot } });
  } else {
    const b = resolve(s, second);
    if (isErr(b)) return b;
    if (!b.card) return err('EMPTY_SLOT', 'That slot is empty.');
    if (a.pIdx === b.pIdx && a.slot === b.slot) return err('BAD_POWER_ARGS', 'Pick two different cards.');
    // Blind swap. Knowledge is keyed by card id, so anyone who knew a card still knows it after it moves.
    s.players[a.pIdx].slots[a.slot] = b.card;
    s.players[b.pIdx].slots[b.slot] = a.card;
    ev.push({
      type: 'swapped',
      player: p.id,
      a: { player: s.players[a.pIdx].id, slot: a.slot },
      b: { player: s.players[b.pIdx].id, slot: b.slot },
    });
  }
  s.pendingPower = null;
  endTurn(ctx);
  return undefined;
}

function skipPower(ctx: Ctx): EngineError | undefined {
  const { s, ev, me } = ctx;
  const t = requireTurn(ctx, 'power');
  if (t) return t;
  s.pendingPower = null;
  ev.push({ type: 'powerSkipped', player: s.players[me].id });
  endTurn(ctx);
  return undefined;
}

// -- the cut

function cut(ctx: Ctx, target: SlotRef, give?: number, seenTop?: number): EngineError | undefined {
  const { s, ev, me } = ctx;
  if (s.phase === 'peek') return err('WRONG_PHASE', 'No cutting during the opening peek.');
  const top = s.discardPile[s.discardPile.length - 1];
  if (!top) return err('NO_DISCARD', 'Nothing has been discarded yet.');
  if (!s.cutOpen) return err('CUT_CLOSED', 'This discard was already cut. Wait for the next discard.');
  if (seenTop !== undefined && seenTop !== top.id) {
    return err('STALE_PILE', 'The discard pile changed before your cut arrived. No penalty.');
  }

  const t = resolve(s, target);
  if (isErr(t)) return t;
  if (!t.card) return err('EMPTY_SLOT', "You can't cut an empty slot.");

  const cutter = s.players[me];
  const owner = s.players[t.pIdx];
  const own = t.pIdx === me;

  // `give` may be chosen up front or later with giveCard. If it is sent it must be a real card of the cutter.
  if (!own && give !== undefined) {
    if (!Number.isInteger(give) || give < 0 || give >= cutter.slots.length || !cutter.slots[give]) {
      return err('NEED_GIVE_CARD', 'Pick one of your own cards to hand over.');
    }
  }

  const targetRef: SlotRef = { player: owner.id, slot: t.slot };

  if (t.card.rank === top.rank) {
    // Success. Cut cards never trigger 7/8/9 powers and the pile closes until the next discard.
    owner.slots[t.slot] = null;
    s.discardPile.push(t.card);
    s.cutOpen = false;
    if (own) {
      ev.push({ type: 'cutSucceeded', player: cutter.id, target: targetRef, card: t.card });
    } else if (give === undefined) {
      // The cut is decided. The hand-over comes next, from the cutter, in a separate action.
      s.pendingGive = { cutter: cutter.id, owner: owner.id, slot: t.slot };
      ev.push({ type: 'cutSucceeded', player: cutter.id, target: targetRef, card: t.card, awaitsGive: true });
      return undefined;
    } else {
      const handed = cutter.slots[give]!;
      cutter.slots[give] = null;
      owner.slots[t.slot] = handed; // fills the gap face-down; knowledge travels with the card
      ev.push({
        type: 'cutSucceeded',
        player: cutter.id,
        target: targetRef,
        card: t.card,
        gave: { fromSlot: give },
      });
    }
    const empty = s.players.find((p) => p.slots.every((c) => c === null));
    if (empty) finish(ctx, 'emptyDeck', empty.id);
  } else {
    // Wrong guess: the card goes back face-down, the cutter saw it, and takes a penalty card.
    addKnown(cutter, t.card.id);
    if (s.rules.wrongCutRevealedToAll) for (const p of s.players) addKnown(p, t.card.id);
    const penalty = drawCard(s, ev);
    let penaltySlot: number | null = null;
    if (penalty) {
      // The penalty card fills the first gap (left by an earlier cut) before a new slot is added at the end.
      const gap = cutter.slots.indexOf(null);
      if (gap >= 0) {
        cutter.slots[gap] = penalty;
        penaltySlot = gap;
      } else {
        cutter.slots.push(penalty);
        penaltySlot = cutter.slots.length - 1;
      }
    }
    ev.push({
      type: 'cutFailed',
      player: cutter.id,
      target: targetRef,
      ...(s.rules.wrongCutRevealedToAll ? { card: t.card } : {}),
      penaltySlot,
    });
  }
  return undefined;
}

function giveCard(ctx: Ctx, slot: number): EngineError | undefined {
  const { s, ev, me } = ctx;
  const pg = s.pendingGive;
  if (!pg) return err('NO_PENDING_GIVE', 'There is nothing to hand over right now.');
  const cutter = s.players[me];
  if (cutter.id !== pg.cutter) return err('NOT_CUTTER', 'Only the player who cut chooses the card to hand over.');
  if (!Number.isInteger(slot) || slot < 0 || slot >= cutter.slots.length || !cutter.slots[slot]) {
    return err('NEED_GIVE_CARD', 'Pick one of your own cards to hand over.');
  }
  const owner = s.players.find((p) => p.id === pg.owner)!;
  const handed = cutter.slots[slot]!;
  cutter.slots[slot] = null;
  owner.slots[pg.slot] = handed; // fills the gap face-down; knowledge travels with the card
  s.pendingGive = null;
  ev.push({ type: 'cutGave', player: cutter.id, fromSlot: slot, to: { player: owner.id, slot: pg.slot } });
  const empty = s.players.find((p) => p.slots.every((c) => c === null));
  if (empty) finish(ctx, 'emptyDeck', empty.id);
  return undefined;
}

// ------------------------------------------------------- turn plumbing ---

function endTurn(ctx: Ctx): void {
  const { s, ev } = ctx;
  s.held = null;
  s.pendingPower = null;
  const next = (s.current + 1) % s.players.length;
  // Final round after a Pablo call: ends when play would return to the caller.
  if (s.pabloCaller !== null && next === s.pabloCaller) {
    finish(ctx, 'pablo');
    return;
  }
  s.current = next;
  s.phase = 'draw';
  ev.push({ type: 'turnStarted', player: s.players[next].id });
}

function finish(ctx: Ctx, reason: 'emptyDeck' | 'pablo' | 'noCards', emptyDeckPlayer?: string): void {
  const { s, ev } = ctx;
  const scores: Record<string, number> = {};
  const hands: Record<string, (Card | null)[]> = {};
  for (const p of s.players) {
    scores[p.id] = handScore(p.slots);
    hands[p.id] = [...p.slots];
  }
  const min = Math.min(...Object.values(scores));
  // Once somebody called Pablo, the lowest total only wins if it is also at or below the limit.
  const limit = s.pabloCaller !== null ? s.rules.pabloMaxScore : null;
  const qualifies = limit === null || min <= limit;
  s.result = {
    reason,
    scores,
    winners: qualifies ? s.players.filter((p) => scores[p.id] === min).map((p) => p.id) : [],
    pabloCaller: s.pabloCaller === null ? null : s.players[s.pabloCaller].id,
    pabloLimit: limit,
    ...(emptyDeckPlayer ? { emptyDeckPlayer } : {}),
    hands,
  };
  s.phase = 'ended';
  s.pendingPower = null;
  ev.push({ type: 'gameEnded', result: s.result });
}

/** Draw from the pile, reshuffling the discard pile (minus its top card) if the pile ran dry. */
function drawCard(s: GameState, ev: GameEvent[]): Card | null {
  if (s.drawPile.length === 0) reshuffle(s, ev);
  return s.drawPile.pop() ?? null;
}

function reshuffle(s: GameState, ev: GameEvent[]): void {
  if (s.discardPile.length <= 1) return; // nothing to reshuffle
  const top = s.discardPile[s.discardPile.length - 1];
  const rest = s.discardPile.slice(0, -1);
  const restIds = new Set(rest.map((c) => c.id));
  // Cards are going back into the unknown pile: forget anything anyone knew about them.
  for (const p of s.players) p.known = p.known.filter((id) => !restIds.has(id));
  shuffle(rest, s);
  s.drawPile = rest;
  s.discardPile = [top];
  ev.push({ type: 'reshuffled', count: rest.length });
}
