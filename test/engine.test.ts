import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyAction,
  buildDeck,
  cardValue,
  createGame,
  handScore,
  nextGame,
  viewFor,
  HAND_SIZE,
  type Action,
  type ActionResult,
  type Card,
  type CardRank,
  type ErrorCode,
  type GameEvent,
  type GameState,
  type Phase,
  type Suit,
} from '../src/shared/index';

// ------------------------------------------------------------- helpers ---

let nextId = 1000;
const C = (rank: CardRank, suit: Suit = 'S'): Card => ({
  id: nextId++,
  rank,
  suit: rank === 'JOKER' ? null : suit,
});

const IDS = ['a', 'b', 'c', 'd'];

function act(state: GameState, action: Action): { state: GameState; events: GameEvent[] } {
  const r: ActionResult = applyAction(state, action);
  if (!r.ok) assert.fail(`expected ok but got ${r.error.code}: ${r.error.message}`);
  return { state: r.state, events: r.events };
}

function fails(state: GameState, action: Action, code: ErrorCode): void {
  const r = applyAction(state, action);
  assert.equal(r.ok, false, `expected ${code} but the action succeeded`);
  if (!r.ok) assert.equal(r.error.code, code);
}

/** A game where everyone finished the opening peek: phase 'draw', player a to move. */
function ready(n = 2, opts: Parameters<typeof createGame>[1] = {}): GameState {
  let s = createGame(
    IDS.slice(0, n).map((id) => ({ id, name: id.toUpperCase() })),
    { seed: 42, firstPlayer: 0, ...opts },
  );
  for (const id of IDS.slice(0, n)) s = act(s, { type: 'peekInitial', player: id, slots: [0, 1] }).state;
  assert.equal(s.phase, 'draw');
  return s;
}

interface Rig {
  hands?: Record<string, (Card | null)[]>;
  /** Cards in the order they will be drawn (first element is drawn first). */
  draw?: Card[];
  /** Bottom to top. */
  discard?: Card[];
  cutOpen?: boolean;
  current?: number;
  phase?: Phase;
  held?: Card | null;
}

/** Overwrite parts of a state with known cards. Also clears everyone's knowledge. */
function rig(s: GameState, o: Rig): GameState {
  const t = structuredClone(s);
  for (const p of t.players) p.known = [];
  for (const [id, slots] of Object.entries(o.hands ?? {})) {
    t.players.find((p) => p.id === id)!.slots = slots;
  }
  if (o.draw) t.drawPile = [...t.drawPile.slice(0, 30), ...[...o.draw].reverse()];
  if (o.discard) {
    t.discardPile = o.discard;
    t.cutOpen = o.cutOpen ?? o.discard.length > 0;
  } else if (o.cutOpen !== undefined) t.cutOpen = o.cutOpen;
  if (o.current !== undefined) t.current = o.current;
  if (o.phase) t.phase = o.phase;
  if (o.held !== undefined) t.held = o.held;
  return t;
}

const four = (...ranks: CardRank[]): Card[] => ranks.map((r) => C(r));
const count = (slots: (Card | null)[]): number => slots.filter(Boolean).length;
const player = (s: GameState, id: string) => s.players.find((p) => p.id === id)!;

// --------------------------------------------------------------- basics ---

test('deck: 108 unique cards, 4 jokers, two of every standard card', () => {
  const deck = buildDeck();
  assert.equal(deck.length, 108);
  assert.equal(new Set(deck.map((c) => c.id)).size, 108);
  assert.equal(deck.filter((c) => c.rank === 'JOKER').length, 4);
  assert.equal(deck.filter((c) => c.rank === 'K' && c.suit === 'D').length, 2);
});

test('card values: A=1, numbers face, J/Q/K=10, KD=-2, joker=-1, gaps=0', () => {
  assert.equal(cardValue(C('A')), 1);
  assert.equal(cardValue(C('2')), 2);
  assert.equal(cardValue(C('10', 'H')), 10);
  assert.equal(cardValue(C('J')), 10);
  assert.equal(cardValue(C('Q', 'D')), 10);
  assert.equal(cardValue(C('K', 'S')), 10);
  assert.equal(cardValue(C('K', 'D')), -2);
  assert.equal(cardValue(C('JOKER')), -1);
  assert.equal(handScore([C('5'), null, C('K', 'D'), C('JOKER')]), 2);
});

test('createGame: 4 face-down cards each, empty discard, nothing lost', () => {
  const s = createGame(
    IDS.map((id) => ({ id, name: id })),
    { seed: 7 },
  );
  assert.equal(s.phase, 'peek');
  for (const p of s.players) assert.equal(p.slots.length, HAND_SIZE);
  assert.equal(s.drawPile.length, 108 - 16);
  assert.equal(s.discardPile.length, 0);
  assert.equal(s.cutOpen, false);
  const ids = [...s.drawPile, ...s.players.flatMap((p) => p.slots as Card[])].map((c) => c.id);
  assert.equal(new Set(ids).size, 108);
});

test('createGame: rejects bad player counts and duplicate ids', () => {
  assert.throws(() => createGame([{ id: 'a', name: 'A' }]));
  assert.throws(() => createGame(IDS.concat('e').map((id) => ({ id, name: id }))));
  assert.throws(() => createGame([{ id: 'a', name: 'A' }, { id: 'a', name: 'B' }]));
});

test('same seed gives the same game', () => {
  const mk = () => createGame([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }], { seed: 99 });
  assert.deepEqual(mk(), mk());
});

test('applyAction never mutates its input', () => {
  const s = ready();
  const before = JSON.stringify(s);
  act(s, { type: 'draw', player: 'a' });
  applyAction(s, { type: 'draw', player: 'b' }); // a rejected action too
  assert.equal(JSON.stringify(s), before);
});

// ---------------------------------------------------------- opening peek ---

test('opening peek: exactly 2 own cards become visible, others stay hidden', () => {
  let s = createGame([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }], { seed: 1, firstPlayer: 1 });
  s = act(s, { type: 'peekInitial', player: 'a', slots: [1, 3] }).state;
  const v = viewFor(s, 'a');
  assert.deepEqual(
    v.players[0].slots.map((x) => x.kind),
    ['down', 'up', 'down', 'up'],
  );
  assert.ok(v.players[1].slots.every((x) => x.kind === 'down'));
  assert.equal(s.phase, 'peek'); // b hasn't peeked yet
  // b can't see a's peek
  assert.ok(viewFor(s, 'b').players[0].slots.every((x) => x.kind === 'down'));
  s = act(s, { type: 'peekInitial', player: 'b', slots: [0, 2] }).state;
  assert.equal(s.phase, 'draw');
  assert.equal(s.current, 1); // the chosen first player
});

test('opening peek: validation', () => {
  const s = createGame([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }], { seed: 1 });
  fails(s, { type: 'peekInitial', player: 'a', slots: [1, 1] }, 'BAD_SLOT');
  fails(s, { type: 'peekInitial', player: 'a', slots: [0, 4] }, 'BAD_SLOT');
  fails(s, { type: 'peekInitial', player: 'a', slots: [0, 1, 2] as unknown as [number, number] }, 'BAD_SLOT');
  fails(s, { type: 'draw', player: 'a' }, 'WRONG_PHASE');
  fails(s, { type: 'callPablo', player: 'a' }, 'WRONG_PHASE');
  fails(s, { type: 'peekInitial', player: 'zed', slots: [0, 1] }, 'UNKNOWN_PLAYER');
  const s2 = act(s, { type: 'peekInitial', player: 'a', slots: [0, 1] }).state;
  fails(s2, { type: 'peekInitial', player: 'a', slots: [2, 3] }, 'ALREADY_PEEKED');
});

// ------------------------------------------------------------ turn flow ---

test('turn: only the current player may draw, and only once', () => {
  let s = ready();
  fails(s, { type: 'draw', player: 'b' }, 'NOT_YOUR_TURN');
  s = act(s, { type: 'draw', player: 'a' }).state;
  assert.equal(s.phase, 'drawn');
  fails(s, { type: 'draw', player: 'a' }, 'WRONG_PHASE');
  fails(s, { type: 'keep', player: 'b', slot: 0 }, 'NOT_YOUR_TURN');
});

test('keep: swaps into the slot, old card goes to the discard pile, turn passes', () => {
  const X = C('5');
  const old = C('9', 'H');
  let s = rig(ready(), { hands: { a: [C('2'), C('3'), old, C('4')] }, draw: [X] });
  s = act(s, { type: 'draw', player: 'a' }).state;
  const r = act(s, { type: 'keep', player: 'a', slot: 2 });
  assert.equal(player(r.state, 'a').slots[2]!.id, X.id);
  assert.equal(r.state.discardPile.at(-1)!.id, old.id);
  assert.equal(r.state.cutOpen, true);
  assert.equal(r.state.current, 1);
  assert.equal(r.state.phase, 'draw'); // old was a 9 but swapped-out cards never trigger powers
  assert.equal(r.state.pendingPower, null);
  // the player knows the card they kept
  assert.equal(viewFor(r.state, 'a').players[0].slots[2].kind, 'up');
  assert.equal(viewFor(r.state, 'b').players[0].slots[2].kind, 'down');
});

test('keep into a gap fills it and discards nothing', () => {
  const X = C('5');
  let s = rig(ready(), { hands: { a: [C('2'), null, C('3'), C('4')] }, draw: [X], discard: [C('Q')], cutOpen: false });
  s = act(s, { type: 'draw', player: 'a' }).state;
  s = act(s, { type: 'keep', player: 'a', slot: 1 }).state;
  assert.equal(player(s, 'a').slots[1]!.id, X.id);
  assert.equal(s.discardPile.length, 1);
  assert.equal(s.cutOpen, false); // nothing new was discarded, the pile stays closed
});

test('discard: a plain card ends the turn and opens the pile for cutting', () => {
  let s = rig(ready(), { draw: [C('5')] });
  s = act(s, { type: 'draw', player: 'a' }).state;
  s = act(s, { type: 'discard', player: 'a' }).state;
  assert.equal(s.discardPile.at(-1)!.rank, '5');
  assert.equal(s.cutOpen, true);
  assert.equal(s.current, 1);
  assert.equal(s.phase, 'draw');
});

test('turn order runs through the seats and wraps', () => {
  let s = rig(ready(3), { draw: [C('2'), C('2'), C('2'), C('2')] });
  const order: string[] = [];
  for (let i = 0; i < 4; i++) {
    order.push(s.players[s.current].id);
    s = act(s, { type: 'draw', player: s.players[s.current].id }).state;
    s = act(s, { type: 'discard', player: s.players[s.current].id }).state;
  }
  assert.deepEqual(order, ['a', 'b', 'c', 'a']);
});

// --------------------------------------------------------------- powers ---

function discardDrawn(s: GameState, who: string, card: Card): GameState {
  let t = structuredClone(s); // not rig(): keep whatever the test set up as known
  t.drawPile.push(card); // top of the pile is the last element
  t = act(t, { type: 'draw', player: who }).state;
  return act(t, { type: 'discard', player: who }).state;
}

test('7: discarding the drawn card lets you peek at your own card (optional)', () => {
  const base = rig(ready(), { hands: { a: four('2', '3', '4', '5'), b: four('6', '10', 'J', 'Q') } });
  let s = discardDrawn(base, 'a', C('7'));
  assert.equal(s.phase, 'power');
  assert.equal(s.pendingPower, 7);
  assert.equal(s.current, 0);
  fails(s, { type: 'usePower', player: 'a', target: { player: 'b', slot: 0 } }, 'BAD_POWER_ARGS');
  fails(s, { type: 'draw', player: 'a' }, 'WRONG_PHASE');
  s = act(s, { type: 'usePower', player: 'a', target: { player: 'a', slot: 2 } }).state;
  assert.equal(s.current, 1);
  assert.equal(s.phase, 'draw');
  assert.equal(viewFor(s, 'a').players[0].slots[2].kind, 'up');
  assert.equal(viewFor(s, 'b').players[0].slots[2].kind, 'down');
});

test('8: peek at an opponent card; only the user learns it', () => {
  const base = rig(ready(3), {
    hands: { a: four('2', '3', '4', '5'), b: four('6', '10', 'J', 'Q'), c: four('A', 'A', 'A', 'A') },
  });
  let s = discardDrawn(base, 'a', C('8'));
  assert.equal(s.pendingPower, 8);
  fails(s, { type: 'usePower', player: 'a', target: { player: 'a', slot: 0 } }, 'BAD_POWER_ARGS');
  s = act(s, { type: 'usePower', player: 'a', target: { player: 'b', slot: 1 } }).state;
  assert.equal(viewFor(s, 'a').players[1].slots[1].kind, 'up');
  assert.equal(viewFor(s, 'b').players[1].slots[1].kind, 'down');
  assert.equal(viewFor(s, 'c').players[1].slots[1].kind, 'down');
});

test('9: blind swap of any two cards; knowledge travels with the card', () => {
  const known = C('K', 'D');
  const base = rig(ready(3), {
    hands: { a: [known, C('3'), C('4'), C('5')], b: four('6', '10', 'J', 'Q'), c: four('A', '2', '2', '2') },
  });
  base.players[0].known = [known.id]; // a knows their slot 0
  let s = discardDrawn(base, 'a', C('9'));
  assert.equal(s.pendingPower, 9);
  fails(s, { type: 'usePower', player: 'a', target: { player: 'a', slot: 0 } }, 'BAD_POWER_ARGS'); // needs 2
  fails(
    s,
    { type: 'usePower', player: 'a', target: { player: 'a', slot: 0 }, second: { player: 'a', slot: 0 } },
    'BAD_POWER_ARGS',
  );
  // swap a's known card with two opponents' cards at once is impossible; swap with c's slot 3
  s = act(s, {
    type: 'usePower',
    player: 'a',
    target: { player: 'a', slot: 0 },
    second: { player: 'c', slot: 3 },
  }).state;
  assert.equal(player(s, 'c').slots[3]!.id, known.id);
  assert.equal(player(s, 'a').slots[0]!.rank, '2');
  // a still knows where their old card went, and doesn't know what they received
  const v = viewFor(s, 'a');
  assert.equal(v.players[2].slots[3].kind, 'up');
  assert.equal(v.players[0].slots[0].kind, 'down');
});

test('9: can swap two opponents cards, or two own cards; gaps are rejected', () => {
  const base = rig(ready(3), {
    hands: { a: [C('2'), null, C('4'), C('5')], b: four('6', '10', 'J', 'Q'), c: four('A', '2', '3', '4') },
  });
  const s0 = discardDrawn(base, 'a', C('9'));
  fails(
    s0,
    { type: 'usePower', player: 'a', target: { player: 'a', slot: 1 }, second: { player: 'b', slot: 0 } },
    'EMPTY_SLOT',
  );
  const s1 = act(s0, {
    type: 'usePower',
    player: 'a',
    target: { player: 'b', slot: 0 },
    second: { player: 'c', slot: 0 },
  }).state;
  assert.equal(player(s1, 'b').slots[0]!.rank, 'A');
  assert.equal(player(s1, 'c').slots[0]!.rank, '6');
  const s2 = act(s0, {
    type: 'usePower',
    player: 'a',
    target: { player: 'a', slot: 0 },
    second: { player: 'a', slot: 3 },
  }).state;
  assert.equal(player(s2, 'a').slots[0]!.rank, '5');
  assert.equal(player(s2, 'a').slots[3]!.rank, '2');
});

test('powers are optional: skip ends the turn', () => {
  let s = discardDrawn(rig(ready(), {}), 'a', C('8'));
  s = act(s, { type: 'skipPower', player: 'a' }).state;
  assert.equal(s.current, 1);
  assert.equal(s.phase, 'draw');
  assert.equal(s.pendingPower, null);
});

test('only 7/8/9 have powers (10, 6 and jokers do not)', () => {
  for (const r of ['6', '10', 'JOKER'] as const) {
    const s = discardDrawn(ready(), 'a', C(r));
    assert.equal(s.phase, 'draw', r);
  }
});

// ------------------------------------------------------------------ cut ---

function cutScene() {
  // top of discard is a 7. a has a 7 in slot 0, b has a 7 in slot 2, c has none.
  return rig(ready(3), {
    hands: {
      a: [C('7', 'H'), C('2'), C('3'), C('4')],
      b: [C('5'), C('6'), C('7', 'C'), C('8')],
      c: four('A', '9', '10', 'J'),
    },
    discard: [C('Q'), C('7', 'D')],
    draw: [C('K'), C('K'), C('K')],
  });
}

test('cut: success on your own card leaves a gap and the card becomes the new top', () => {
  const s0 = cutScene();
  const cutCard = player(s0, 'b').slots[2]!;
  const r = act(s0, { type: 'cut', player: 'b', target: { player: 'b', slot: 2 } });
  const s = r.state;
  assert.equal(player(s, 'b').slots[2], null);
  assert.equal(count(player(s, 'b').slots), 3);
  assert.equal(s.discardPile.at(-1)!.id, cutCard.id);
  assert.equal(s.cutOpen, false);
  // a cut is out-of-turn: the turn and phase don't move
  assert.equal(s.current, 0);
  assert.equal(s.phase, 'draw');
  assert.equal(r.events[0].type, 'cutSucceeded');
});

test('cut: only once per discard, reopens after the next discard', () => {
  let s = act(cutScene(), { type: 'cut', player: 'b', target: { player: 'b', slot: 2 } }).state;
  fails(s, { type: 'cut', player: 'a', target: { player: 'a', slot: 0 } }, 'CUT_CLOSED');
  s = rig(s, { draw: [C('5', 'H')] });
  s = act(s, { type: 'draw', player: 'a' }).state;
  s = act(s, { type: 'discard', player: 'a' }).state;
  assert.equal(s.cutOpen, true); // a normal discard re-opens the pile
  // b's slot 0 is a 5, so cutting it now succeeds
  s = act(s, { type: 'cut', player: 'b', target: { player: 'b', slot: 0 } }).state;
  assert.equal(player(s, 'b').slots[0], null);
  assert.equal(s.cutOpen, false);
});

test('cut: success on an opponent hands them one of your own cards', () => {
  const s0 = cutScene();
  const given = player(s0, 'a').slots[1]!;
  const taken = player(s0, 'b').slots[2]!;
  fails(s0, { type: 'cut', player: 'a', target: { player: 'b', slot: 2 }, give: 9 }, 'NEED_GIVE_CARD');
  const s = act(s0, { type: 'cut', player: 'a', target: { player: 'b', slot: 2 }, give: 1 }).state;
  assert.equal(player(s, 'b').slots[2]!.id, given.id); // filled the gap
  assert.equal(player(s, 'a').slots[1], null); // your deck shrank
  assert.equal(count(player(s, 'a').slots), 3);
  assert.equal(count(player(s, 'b').slots), 4);
  assert.equal(s.discardPile.at(-1)!.id, taken.id);
  assert.equal(s.cutOpen, false);
});

test('cut: handed-over card stays hidden from the receiver, known to the giver', () => {
  const s0 = cutScene();
  s0.players[0].known = [player(s0, 'a').slots[1]!.id]; // a knows slot 1
  const s = act(s0, { type: 'cut', player: 'a', target: { player: 'b', slot: 2 }, give: 1 }).state;
  assert.equal(viewFor(s, 'a').players[1].slots[2].kind, 'up'); // a still knows where it went
  assert.equal(viewFor(s, 'b').players[1].slots[2].kind, 'down');
});

test('cut: wrong guess = flipped card seen by the cutter only, stays put, penalty 5th card', () => {
  const s0 = cutScene();
  const penalty = s0.drawPile.at(-1)!;
  const r = act(s0, { type: 'cut', player: 'a', target: { player: 'b', slot: 0 }, give: 1 });
  const s = r.state;
  assert.equal(player(s, 'b').slots[0]!.rank, '5'); // unchanged
  assert.equal(player(s, 'a').slots.length, 5);
  assert.equal(player(s, 'a').slots[4]!.id, penalty.id); // appended at the end
  assert.equal(count(player(s, 'a').slots), 5); // nothing handed over on a miss
  assert.equal(viewFor(s, 'a').players[1].slots[0].kind, 'up');
  assert.equal(viewFor(s, 'a').players[0].slots[4].kind, 'down'); // penalty card is unseen
  assert.equal(viewFor(s, 'b').players[1].slots[0].kind, 'down');
  assert.equal(viewFor(s, 'c').players[1].slots[0].kind, 'down');
  assert.equal(s.cutOpen, true); // a miss doesn't consume the discard
  const ev = r.events[0] as Extract<GameEvent, { type: 'cutFailed' }>;
  assert.equal(ev.type, 'cutFailed');
  assert.equal(ev.card, undefined); // event must not leak the card
  assert.equal(ev.penaltySlot, 4);
});

test('cut: the penalty card fills the first gap before a new slot is added', () => {
  const s0 = cutScene();
  player(s0, 'a').slots[1] = null;
  player(s0, 'a').slots[3] = null;
  const penalty = s0.drawPile.at(-1)!;
  const r = act(s0, { type: 'cut', player: 'a', target: { player: 'b', slot: 0 }, give: 0 });
  const a = player(r.state, 'a');
  assert.equal(a.slots.length, 4, 'no new slot while a gap exists');
  assert.equal(a.slots[1]!.id, penalty.id);
  assert.equal(a.slots[3], null, 'the later gap stays empty');
  assert.equal((r.events[0] as Extract<GameEvent, { type: 'cutFailed' }>).penaltySlot, 1);
});

test('cut: rule option makes a wrong flip visible to everyone', () => {
  const s0 = cutScene();
  s0.rules.wrongCutRevealedToAll = true;
  const s = act(s0, { type: 'cut', player: 'a', target: { player: 'b', slot: 0 }, give: 1 }).state;
  assert.equal(viewFor(s, 'c').players[1].slots[0].kind, 'up');
  assert.equal(viewFor(s, 'b').players[1].slots[0].kind, 'up');
});

test('cut: wrong guess on your own card works too, and you see it', () => {
  const s = act(cutScene(), { type: 'cut', player: 'a', target: { player: 'a', slot: 2 } }).state;
  assert.equal(player(s, 'a').slots.length, 5);
  assert.equal(viewFor(s, 'a').players[0].slots[2].kind, 'up');
});

test('cut: rejects gaps, empty discard, peek phase', () => {
  const g = rig(cutScene(), { hands: { b: [C('5'), null, C('7'), C('8')] } });
  fails(g, { type: 'cut', player: 'a', target: { player: 'b', slot: 1 }, give: 1 }, 'EMPTY_SLOT');
  fails(g, { type: 'cut', player: 'a', target: { player: 'b', slot: 7 }, give: 1 }, 'BAD_SLOT');
  fails(g, { type: 'cut', player: 'a', target: { player: 'zed', slot: 0 }, give: 1 }, 'BAD_TARGET');
  fails(ready(), { type: 'cut', player: 'a', target: { player: 'a', slot: 0 } }, 'NO_DISCARD');
  const p = createGame([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }], { seed: 3 });
  fails(p, { type: 'cut', player: 'a', target: { player: 'a', slot: 0 } }, 'WRONG_PHASE');
});

test('cut: allowed during your own turn (holding a drawn card) and on your own discard', () => {
  const held = C('4');
  let s = rig(cutScene(), { draw: [held] });
  s = act(s, { type: 'draw', player: 'a' }).state;
  s = act(s, { type: 'cut', player: 'a', target: { player: 'a', slot: 0 } }).state; // own turn
  assert.equal(s.phase, 'drawn');
  assert.equal(s.held!.id, held.id); // held card untouched
  // own discard
  let t = rig(ready(), { hands: { a: [C('5'), C('2'), C('3'), C('4')] }, draw: [C('5', 'H')] });
  t = act(t, { type: 'draw', player: 'a' }).state;
  t = act(t, { type: 'discard', player: 'a' }).state;
  t = act(t, { type: 'cut', player: 'a', target: { player: 'a', slot: 0 } }).state;
  assert.equal(count(player(t, 'a').slots), 3);
});

test('cut: cut cards never trigger 7/8/9 powers', () => {
  const s = act(cutScene(), { type: 'cut', player: 'b', target: { player: 'b', slot: 2 } }).state; // cut a 7
  assert.equal(s.pendingPower, null);
  assert.equal(s.phase, 'draw');
});

test('cut: a power already pending survives someone cutting', () => {
  let s = rig(ready(), { hands: { b: [C('7'), C('2'), C('3'), C('4')] } });
  s = discardDrawn(s, 'a', C('7', 'H')); // a is now choosing a 7 power
  s = act(s, { type: 'cut', player: 'b', target: { player: 'b', slot: 0 } }).state;
  assert.equal(s.phase, 'power');
  assert.equal(s.pendingPower, 7);
  assert.equal(s.current, 0);
});

test('cut: jokers match jokers, not other cards', () => {
  const s = rig(ready(), {
    hands: { b: [C('JOKER'), C('2'), C('3'), C('4')], a: four('2', '3', '4', '5') },
    discard: [C('JOKER')],
  });
  const ok = act(s, { type: 'cut', player: 'b', target: { player: 'b', slot: 0 } }).state;
  assert.equal(player(ok, 'b').slots[0], null);
  const miss = act(s, { type: 'cut', player: 'b', target: { player: 'b', slot: 1 } }).state;
  assert.equal(player(miss, 'b').slots.length, 5);
});

test('cut: matching is by rank, suit and deck copy are irrelevant', () => {
  const s = rig(ready(), {
    hands: { b: [C('Q', 'C'), C('2'), C('3'), C('4')], a: four('2', '3', '4', '5') },
    discard: [C('Q', 'H')],
  });
  const r = act(s, { type: 'cut', player: 'b', target: { player: 'b', slot: 0 } }).state;
  assert.equal(player(r, 'b').slots[0], null);
});

// --------------------------------------------------------------- ending ---

test('end: emptying your deck by cutting ends the game immediately; lowest score wins', () => {
  const s0 = rig(ready(), {
    hands: { a: [C('5'), C('3'), null, null], b: [C('7'), null, null, null] },
    discard: [C('7', 'D')],
  });
  const r = act(s0, { type: 'cut', player: 'b', target: { player: 'b', slot: 0 } });
  const s = r.state;
  assert.equal(s.phase, 'ended');
  assert.equal(s.result!.reason, 'emptyDeck');
  assert.equal(s.result!.emptyDeckPlayer, 'b');
  assert.deepEqual(s.result!.scores, { a: 8, b: 0 });
  assert.deepEqual(s.result!.winners, ['b']);
  assert.equal(r.events.at(-1)!.type, 'gameEnded');
  fails(s, { type: 'draw', player: 'a' }, 'GAME_OVER');
});

test('end: the player who empties their deck can still lose on points', () => {
  // b empties their deck but a holds jokers/king of diamonds and scores lower
  const s0 = rig(ready(), {
    hands: { a: [C('K', 'D'), C('JOKER'), null, null], b: [C('7'), null, null, null] },
    discard: [C('7', 'D')],
  });
  const s = act(s0, { type: 'cut', player: 'b', target: { player: 'b', slot: 0 } }).state;
  assert.deepEqual(s.result!.scores, { a: -3, b: 0 });
  assert.deepEqual(s.result!.winners, ['a']);
});

test('end: cutting away a card while you still hold others does NOT end the game', () => {
  const t0 = rig(ready(3), {
    hands: { a: [C('2'), null, null, null], b: [C('2'), C('7'), null, null], c: [C('9'), null, null, null] },
    discard: [C('7', 'D')],
  });
  const t = act(t0, { type: 'cut', player: 'b', target: { player: 'b', slot: 1 } }).state;
  assert.equal(t.phase, 'draw');
});

test('end: handing your last card to an opponent empties your deck and ends the game', () => {
  const u0 = rig(ready(3), {
    hands: { a: [C('2'), null, null, null], b: [C('7'), C('2', 'H'), null, null], c: [C('9'), null, null, null] },
    discard: [C('7', 'D')],
  });
  const u = act(u0, { type: 'cut', player: 'a', target: { player: 'b', slot: 0 }, give: 0 }).state;
  assert.equal(u.phase, 'ended');
  assert.equal(u.result!.emptyDeckPlayer, 'a');
  assert.deepEqual(u.result!.scores, { a: 0, b: 4, c: 9 });
  assert.deepEqual(u.result!.winners, ['a']);
});

test('end: a tie for lowest gives everyone tied a win', () => {
  const s0 = rig(ready(), {
    hands: { a: [C('3'), null, null, null], b: [C('7'), C('3', 'H'), null, null] },
    discard: [C('7', 'D')],
  });
  // b cuts own 7 -> b has [gap, 3H], a has 3: both score 3, game continues, so force the end via Pablo instead.
  const s = act(s0, { type: 'cut', player: 'b', target: { player: 'b', slot: 0 } }).state;
  assert.equal(s.phase, 'draw');
  let t = act(s, { type: 'callPablo', player: 'a' }).state;
  t = rig(t, { draw: [C('2'), C('2')] });
  t = act(t, { type: 'draw', player: 'a' }).state;
  t = act(t, { type: 'discard', player: 'a' }).state;
  t = act(t, { type: 'draw', player: 'b' }).state;
  t = act(t, { type: 'discard', player: 'b' }).state;
  assert.equal(t.phase, 'ended');
  assert.deepEqual(t.result!.winners, ['a', 'b']);
});

// ---------------------------------------------------------------- pablo ---

test('pablo: free action, only on your own turn before drawing, only once', () => {
  let s = ready(3);
  fails(s, { type: 'callPablo', player: 'b' }, 'NOT_YOUR_TURN');
  s = act(s, { type: 'callPablo', player: 'a' }).state;
  assert.equal(s.current, 0); // turn NOT consumed
  assert.equal(s.phase, 'draw');
  fails(s, { type: 'callPablo', player: 'a' }, 'PABLO_ALREADY_CALLED');
  s = act(s, { type: 'draw', player: 'a' }).state; // they still play normally
  fails(s, { type: 'callPablo', player: 'a' }, 'WRONG_PHASE');
  assert.equal(viewFor(s, 'b').pabloCaller, 'a');
  assert.equal(viewFor(s, 'b').finalRound, true);
});

test('pablo: everyone else gets exactly one more turn, then the game ends', () => {
  let s = rig(ready(3), {
    hands: { a: four('A', 'A', 'A', 'A'), b: four('10', '10', 'J', 'Q'), c: four('3', '3', '3', '3') },
    draw: [C('2'), C('2'), C('2'), C('2')],
  });
  s = act(s, { type: 'callPablo', player: 'a' }).state;
  s = act(s, { type: 'draw', player: 'a' }).state;
  s = act(s, { type: 'discard', player: 'a' }).state;
  assert.equal(s.phase, 'draw');
  assert.equal(s.current, 1);
  s = act(s, { type: 'draw', player: 'b' }).state;
  s = act(s, { type: 'discard', player: 'b' }).state;
  assert.equal(s.phase, 'draw');
  assert.equal(s.current, 2);
  s = act(s, { type: 'draw', player: 'c' }).state;
  const r = act(s, { type: 'discard', player: 'c' });
  assert.equal(r.state.phase, 'ended'); // would have returned to the caller
  assert.equal(r.state.result!.reason, 'pablo');
  assert.equal(r.state.result!.pabloCaller, 'a');
  assert.deepEqual(r.state.result!.winners, ['a']);
});

test('pablo: the caller can lose, and there is no extra penalty beyond losing', () => {
  let s = rig(ready(), {
    hands: { a: four('10', '10', 'J', 'Q'), b: four('A', 'A', 'A', 'A') },
    draw: [C('2'), C('2')],
  });
  s = act(s, { type: 'callPablo', player: 'a' }).state;
  s = act(s, { type: 'draw', player: 'a' }).state;
  s = act(s, { type: 'discard', player: 'a' }).state;
  s = act(s, { type: 'draw', player: 'b' }).state;
  s = act(s, { type: 'discard', player: 'b' }).state;
  assert.equal(s.phase, 'ended');
  assert.deepEqual(s.result!.winners, ['b']);
  assert.deepEqual(s.result!.scores, { a: 40, b: 4 });
});

test('pablo: cutting stays open in the final round and the caller cards are not locked', () => {
  let s = rig(ready(3), {
    hands: {
      a: [C('7', 'H'), C('2'), C('3'), C('4')],
      b: four('A', '9', '10', 'J'),
      c: [C('5'), C('6'), C('7', 'C'), C('8')],
    },
    draw: [C('2'), C('2'), C('2')],
  });
  s = act(s, { type: 'callPablo', player: 'a' }).state;
  s = act(s, { type: 'draw', player: 'a' }).state;
  s = act(s, { type: 'discard', player: 'a' }).state;
  s = rig(s, { discard: [C('7', 'D')] }); // a 7 on top
  // c cuts the caller's own 7 at slot 0
  const r = act(s, { type: 'cut', player: 'c', target: { player: 'a', slot: 0 }, give: 0 });
  assert.equal(player(r.state, 'a').slots[0]!.rank, '5'); // a got c's card in the gap
  assert.equal(player(r.state, 'c').slots[0], null);
});

test('pablo: a cut that empties a deck in the final round ends the game right away', () => {
  let s = rig(ready(3), {
    hands: { a: four('A', 'A', 'A', 'A'), b: four('10', '10', '10', '10'), c: [C('7'), null, null, null] },
    draw: [C('2')],
  });
  s = act(s, { type: 'callPablo', player: 'a' }).state;
  s = act(s, { type: 'draw', player: 'a' }).state;
  s = act(s, { type: 'discard', player: 'a' }).state;
  s = rig(s, { discard: [C('7', 'D')] });
  s = act(s, { type: 'cut', player: 'c', target: { player: 'c', slot: 0 } }).state;
  assert.equal(s.phase, 'ended');
  assert.equal(s.result!.reason, 'emptyDeck');
});

// ------------------------------------------------- pablo limit (4 or less) ---

/** Caller a calls Pablo, then a and b each play one plain turn, so the final round ends. */
function pabloRound(hands: { a: (Card | null)[]; b: (Card | null)[] }, rules: Partial<GameState['rules']> = {}): GameState {
  let s = rig(ready(2, { rules }), { hands, draw: [C('2'), C('2')] });
  s = act(s, { type: 'callPablo', player: 'a' }).state;
  for (const id of ['a', 'b']) {
    s = act(s, { type: 'draw', player: id }).state;
    s = act(s, { type: 'discard', player: id }).state;
  }
  assert.equal(s.phase, 'ended');
  return s;
}

test('pablo limit: the lowest total wins only if it is 4 or less', () => {
  const s = pabloRound({ a: four('A', 'A', 'A', '2'), b: four('3', '3', '3', '3') }); // 5 vs 12
  assert.deepEqual(s.result!.scores, { a: 5, b: 12 });
  assert.deepEqual(s.result!.winners, []);
  assert.equal(s.result!.pabloLimit, 4);
});

test('pablo limit: exactly 4 still wins, and a tie at 4 gives both a win', () => {
  const one = pabloRound({ a: four('A', 'A', 'A', 'A'), b: four('3', '3', '3', '3') });
  assert.deepEqual(one.result!.winners, ['a']);
  const tie = pabloRound({ a: four('A', 'A', 'A', 'A'), b: four('2', '2', null as never, null as never) });
  assert.deepEqual(tie.result!.scores, { a: 4, b: 4 });
  assert.deepEqual(tie.result!.winners, ['a', 'b']);
});

test('pablo limit: the caller does not need to be the winner, but somebody must be within the limit', () => {
  const s = pabloRound({ a: four('10', '10', 'J', 'Q'), b: four('A', 'A', 'A', '2') });
  assert.deepEqual(s.result!.winners, []); // b has the lowest total (5) but 5 is above the limit
  const t = pabloRound({ a: four('10', '10', 'J', 'Q'), b: four('A', 'A', 'A', 'A') });
  assert.deepEqual(t.result!.winners, ['b']);
});

test('pablo limit: a host can change it, or turn it off', () => {
  const six = pabloRound({ a: four('A', 'A', 'A', '2'), b: four('3', '3', '3', '3') }, { pabloMaxScore: 6 });
  assert.deepEqual(six.result!.winners, ['a']);
  assert.equal(six.result!.pabloLimit, 6);
  const off = pabloRound({ a: four('9', '9', '9', '9'), b: four('10', '10', '10', '10') }, { pabloMaxScore: null });
  assert.deepEqual(off.result!.winners, ['a']);
  assert.equal(off.result!.pabloLimit, null);
});

test('pablo limit: rounds where nobody called Pablo are unchanged, whatever the totals', () => {
  const s0 = rig(ready(), {
    hands: { a: four('10', '10', '10', '10'), b: [C('7'), null, null, null] },
    discard: [C('7', 'D')],
  });
  const s = act(s0, { type: 'cut', player: 'b', target: { player: 'b', slot: 0 } }).state;
  assert.equal(s.result!.pabloLimit, null);
  assert.deepEqual(s.result!.winners, ['b']);
});

test('pablo limit: also applies if both piles run out in the final round', () => {
  let s = rig(ready(2), { hands: { a: four('9', '9', '9', '9'), b: four('8', '8', '8', '8') }, discard: [C('2')] });
  s.drawPile = [];
  s = act(s, { type: 'callPablo', player: 'a' }).state;
  s = act(s, { type: 'draw', player: 'a' }).state; // nothing left to draw
  assert.equal(s.phase, 'ended');
  assert.equal(s.result!.reason, 'noCards');
  assert.equal(s.result!.pabloLimit, 4);
  assert.deepEqual(s.result!.winners, []);
});

test('pablo limit: an emptied deck scores 0, so it always beats the limit', () => {
  let s = rig(ready(2), { hands: { a: four('9', '9', '9', '9'), b: [C('7'), null, null, null] }, draw: [C('2')] });
  s = act(s, { type: 'callPablo', player: 'a' }).state;
  s = act(s, { type: 'draw', player: 'a' }).state;
  s = act(s, { type: 'discard', player: 'a' }).state;
  s = rig(s, { discard: [C('7', 'D')] });
  s = act(s, { type: 'cut', player: 'b', target: { player: 'b', slot: 0 } }).state;
  assert.equal(s.result!.reason, 'emptyDeck');
  assert.deepEqual(s.result!.winners, ['b']);
  assert.equal(viewFor(s, 'a').pabloMaxScore, 4);
});

// ----------------------------------- two-step cut: decide first, hand over next ---

function oppCut(): GameState {
  return act(cutScene(), { type: 'cut', player: 'a', target: { player: 'b', slot: 2 } }).state;
}

test('cut (two-step): an opponent cut without `give` is decided now and waits for the hand-over', () => {
  const s0 = cutScene();
  const taken = player(s0, 'b').slots[2]!;
  const r = act(s0, { type: 'cut', player: 'a', target: { player: 'b', slot: 2 } });
  const s = r.state;
  assert.deepEqual(s.pendingGive, { cutter: 'a', owner: 'b', slot: 2 });
  assert.equal(player(s, 'b').slots[2], null); // the card is gone, waiting for the replacement
  assert.equal(count(player(s, 'a').slots), 4); // the cutter has not paid yet
  assert.equal(s.discardPile.at(-1)!.id, taken.id);
  assert.equal(s.cutOpen, false);
  const ev = r.events[0] as Extract<GameEvent, { type: 'cutSucceeded' }>;
  assert.equal(ev.awaitsGive, true);
  assert.equal(ev.gave, undefined);
  assert.equal(s.phase, 'draw'); // the turn did not move
  assert.deepEqual(viewFor(s, 'c').pendingGive, { cutter: 'a', owner: 'b', slot: 2 });
  assert.equal(viewFor(s, 'c').cutAvailable, false);
});

test('cut (two-step): until the hand-over, nobody can do anything else', () => {
  const s = oppCut();
  for (const player_ of ['a', 'b', 'c']) {
    fails(s, { type: 'draw', player: player_ }, 'AWAITING_GIVE');
    fails(s, { type: 'callPablo', player: player_ }, 'AWAITING_GIVE');
    fails(s, { type: 'skipPower', player: player_ }, 'AWAITING_GIVE');
    fails(s, { type: 'cut', player: player_, target: { player: 'c', slot: 0 } }, 'AWAITING_GIVE');
  }
});

test('cut (two-step): only the cutter hands over, and only a real card of theirs', () => {
  const s = oppCut();
  fails(s, { type: 'giveCard', player: 'b', slot: 0 }, 'NOT_CUTTER');
  fails(s, { type: 'giveCard', player: 'c', slot: 0 }, 'NOT_CUTTER');
  fails(s, { type: 'giveCard', player: 'a', slot: 9 }, 'NEED_GIVE_CARD');
  fails(s, { type: 'giveCard', player: 'a', slot: -1 }, 'NEED_GIVE_CARD');
  fails(s, { type: 'giveCard', player: 'a', slot: 1.5 }, 'NEED_GIVE_CARD');
  fails(cutScene(), { type: 'giveCard', player: 'a', slot: 0 }, 'NO_PENDING_GIVE');
});

test('cut (two-step): the hand-over fills the gap face-down and play carries on', () => {
  const s0 = oppCut();
  const given = player(s0, 'a').slots[1]!;
  const r = act(s0, { type: 'giveCard', player: 'a', slot: 1 });
  const s = r.state;
  assert.equal(s.pendingGive, null);
  assert.equal(player(s, 'b').slots[2]!.id, given.id);
  assert.equal(player(s, 'a').slots[1], null);
  assert.deepEqual(r.events.map((e) => e.type), ['cutGave']);
  assert.equal(s.phase, 'draw');
  assert.equal(s.current, 0);
  assert.equal(viewFor(s, 'a').players[1].slots[2].kind, 'down'); // a gave it away and never saw it as known
  assert.equal(act(s, { type: 'draw', player: 'a' }).state.phase, 'drawn');
});

test('cut (two-step): handing over a card you remembered keeps it known to you', () => {
  const s0 = cutScene();
  s0.players[0].known = [player(s0, 'a').slots[1]!.id];
  const s = act(act(s0, { type: 'cut', player: 'a', target: { player: 'b', slot: 2 } }).state, { type: 'giveCard', player: 'a', slot: 1 }).state;
  assert.equal(viewFor(s, 'a').players[1].slots[2].kind, 'up');
  assert.equal(viewFor(s, 'b').players[1].slots[2].kind, 'down');
});

test('cut (two-step): handing over your last card empties your deck and ends the game', () => {
  const s0 = rig(ready(2), {
    hands: { a: [C('3'), null, null, null], b: [C('7'), C('2'), null, null] },
    discard: [C('7', 'D')],
  });
  const mid = act(s0, { type: 'cut', player: 'a', target: { player: 'b', slot: 0 } }).state;
  assert.equal(mid.phase, 'draw'); // not over yet: a still holds the card
  const end = act(mid, { type: 'giveCard', player: 'a', slot: 0 });
  assert.equal(end.state.phase, 'ended');
  assert.equal(end.state.result!.emptyDeckPlayer, 'a');
  assert.deepEqual(end.state.result!.winners, ['a']);
  assert.deepEqual(end.events.map((e) => e.type), ['cutGave', 'gameEnded']);
});

test('cut (two-step): a wrong guess needs no hand-over and costs a card as usual', () => {
  const s = act(cutScene(), { type: 'cut', player: 'a', target: { player: 'b', slot: 0 } }).state;
  assert.equal(s.pendingGive, null);
  assert.equal(player(s, 'a').slots.length, 5);
});

test('cut (two-step): cutting your own card never waits for a hand-over', () => {
  const s = act(cutScene(), { type: 'cut', player: 'b', target: { player: 'b', slot: 2 } }).state;
  assert.equal(s.pendingGive, null);
});

test('cut (two-step): sending `give` up front still completes the cut in one action', () => {
  const s = act(cutScene(), { type: 'cut', player: 'a', target: { player: 'b', slot: 2 }, give: 1 }).state;
  assert.equal(s.pendingGive, null);
  assert.equal(player(s, 'a').slots[1], null);
});

// ------------------------------------------ stale pile: latency never costs a card ---

test('cut: a cut aimed at a discard that has since changed is refused with no penalty', () => {
  const s0 = cutScene();
  const seen = s0.discardPile.at(-1)!.id;
  const r = applyAction(s0, { type: 'cut', player: 'a', target: { player: 'a', slot: 1 }, top: seen + 12345 });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.error.code, 'STALE_PILE');
  assert.equal(player(s0, 'a').slots.length, 4); // nothing was drawn
  // with the right id it is judged as usual
  const ok = act(s0, { type: 'cut', player: 'b', target: { player: 'b', slot: 2 }, top: seen });
  assert.equal(player(ok.state, 'b').slots[2], null);
  // after a successful cut the pile is closed, whatever the second cutter saw
  fails(ok.state, { type: 'cut', player: 'a', target: { player: 'a', slot: 0 }, top: seen }, 'CUT_CLOSED');
});

// ------------------------------------------------------------- reshuffle ---

test('reshuffle: empty draw pile gets the discard pile minus its top card', () => {
  const [d1, d2, d3] = [C('2'), C('3'), C('4')];
  let s = rig(ready(), { discard: [d1, d2, d3] });
  s.drawPile = [];
  s.players[0].known = [d1.id, d2.id];
  const r = act(s, { type: 'draw', player: 'a' });
  assert.deepEqual(r.state.discardPile.map((c) => c.id), [d3.id]); // top stays
  assert.equal(r.state.drawPile.length, 1);
  assert.ok([d1.id, d2.id].includes(r.state.held!.id));
  assert.equal(r.events.find((e) => e.type === 'reshuffled')!.type, 'reshuffled');
  assert.deepEqual(r.state.players[0].known, []); // reshuffled cards are forgotten
});

test('reshuffle: nothing left to draw ends the game', () => {
  let s = rig(ready(), { discard: [C('2')] });
  s.drawPile = [];
  s = act(s, { type: 'draw', player: 'a' }).state;
  assert.equal(s.phase, 'ended');
  assert.equal(s.result!.reason, 'noCards');
});

test('reshuffle: a wrong cut with nothing to draw just skips the penalty', () => {
  let s = rig(ready(), {
    hands: { a: four('2', '3', '4', '5'), b: four('6', '8', '9', '10') },
    discard: [C('Q')],
  });
  s.drawPile = [];
  const r = act(s, { type: 'cut', player: 'a', target: { player: 'a', slot: 0 } });
  assert.equal(player(r.state, 'a').slots.length, 4);
  const ev = r.events[0] as Extract<GameEvent, { type: 'cutFailed' }>;
  assert.equal(ev.penaltySlot, null);
});

// --------------------------------------------------------------- rematch ---

test('rematch: the first player rotates each game', () => {
  let s = createGame([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }], {
    seed: 5,
    firstPlayer: 1,
  });
  const firsts: number[] = [s.firstPlayer];
  for (let i = 0; i < 3; i++) {
    s = nextGame(s, { seed: i });
    firsts.push(s.firstPlayer);
  }
  assert.deepEqual(firsts, [1, 2, 0, 1]);
  assert.equal(s.phase, 'peek');
});

// ----------------------------------------------------------------- views ---

test('view: opponents face-down cards never carry card data', () => {
  let s = ready(3);
  for (const id of IDS.slice(0, 3)) {
    const v = viewFor(s, id);
    for (const p of v.players) {
      for (const slot of p.slots) {
        if (slot.kind !== 'up') assert.deepEqual(Object.keys(slot), ['kind']);
      }
    }
    // only the 2 opening peeks are visible, and only on your own side
    const up = v.players.flatMap((p, i) => p.slots.map((x) => ({ x, mine: p.id === id })).filter((y) => y.x.kind === 'up'));
    assert.equal(up.length, 2);
    assert.ok(up.every((y) => y.mine));
  }
  s = act(s, { type: 'draw', player: 'a' }).state;
  assert.ok(viewFor(s, 'a').held);
  assert.equal(viewFor(s, 'b').held, null);
  assert.equal(viewFor(s, 'b').someoneHolding, true);
  assert.equal(JSON.stringify(viewFor(s, 'b')).includes(`"id":${s.held!.id},`), false);
});

test('view: everything is revealed when the game ends', () => {
  let s = rig(ready(), {
    hands: { a: [C('5'), C('3'), null, null], b: [C('7'), null, null, null] },
    discard: [C('7', 'D')],
  });
  s = act(s, { type: 'cut', player: 'b', target: { player: 'b', slot: 0 } }).state;
  const v = viewFor(s, 'b');
  assert.equal(v.players[0].slots[0].kind, 'up');
  assert.equal(v.players[0].slots[2].kind, 'gap');
  assert.ok(v.result);
});

// ------------------------------------------------------------------ fuzz ---

function rngFn(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function assertConserved(s: GameState): void {
  const cards: Card[] = [...s.drawPile, ...s.discardPile];
  if (s.held) cards.push(s.held);
  for (const p of s.players) for (const c of p.slots) if (c) cards.push(c);
  assert.equal(cards.length, 108, 'card count');
  assert.equal(new Set(cards.map((c) => c.id)).size, 108, 'duplicate card id');
  for (const p of s.players) for (const id of p.known) assert.ok(id >= 0 && id < 108);
}

test('fuzz: 300 random games keep every card accounted for and always terminate', () => {
  let endedByEmpty = 0;
  let endedByPablo = 0;
  for (let seed = 1; seed <= 300; seed++) {
    const rnd = rngFn(seed);
    const pick = <T>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)];
    const n = 2 + Math.floor(rnd() * 3);
    let s = createGame(
      IDS.slice(0, n).map((id) => ({ id, name: id })),
      { seed },
    );
    // Even seeds: a bot that peeks at the real state and cuts matching own cards, rarely calls Pablo,
    // so games end by emptying a deck. Odd seeds: blind random play that ends by Pablo.
    const smart = seed % 2 === 0;
    const pabloRate = smart ? 0.002 : 0.04;
    let steps = 0;
    while (s.phase !== 'ended') {
      assert.ok(++steps < 20000, `game ${seed} did not end`);
      const cur = s.players[s.current];
      let a: Action;
      const roll = rnd();
      let smartCut: Action | null = null;
      if (smart && s.phase !== 'peek' && s.cutOpen && s.discardPile.length) {
        const top = s.discardPile[s.discardPile.length - 1];
        for (const p of s.players) {
          const i = p.slots.findIndex((c) => c !== null && c.rank === top.rank);
          if (i >= 0) {
            smartCut = { type: 'cut', player: p.id, target: { player: p.id, slot: i } };
            break;
          }
        }
      }
      if (s.pendingGive) {
        const c = s.players.find((q) => q.id === s.pendingGive!.cutter)!;
        const idx = c.slots.map((x, i) => (x ? i : -1)).filter((i) => i >= 0);
        a = rnd() < 0.15
          ? { type: 'draw', player: pick(s.players).id } // must be refused while the table waits
          : { type: 'giveCard', player: c.id, slot: pick(idx) };
      } else if (s.phase === 'peek') {
        const p = pick(s.players.filter((q) => !q.peeked));
        a = { type: 'peekInitial', player: p.id, slots: [0, 1 + Math.floor(rnd() * 3)] };
      } else if (smartCut && rnd() < 0.7) {
        a = smartCut;
      } else if (!smart && roll < 0.12) {
        // random cut attempt from anyone
        const who = pick(s.players);
        const tgt = pick(s.players);
        a = {
          type: 'cut',
          player: who.id,
          target: { player: tgt.id, slot: Math.floor(rnd() * tgt.slots.length) },
          ...(rnd() < 0.5 ? { give: Math.floor(rnd() * who.slots.length) } : {}),
        };
      } else if (s.phase === 'draw') {
        a = rnd() < pabloRate ? { type: 'callPablo', player: cur.id } : { type: 'draw', player: cur.id };
      } else if (s.phase === 'drawn') {
        a = rnd() < 0.5
          ? { type: 'discard', player: cur.id }
          : { type: 'keep', player: cur.id, slot: Math.floor(rnd() * cur.slots.length) };
      } else {
        const t = pick(s.players);
        const t2 = pick(s.players);
        a = rnd() < 0.3
          ? { type: 'skipPower', player: cur.id }
          : {
              type: 'usePower',
              player: cur.id,
              target: { player: t.id, slot: Math.floor(rnd() * t.slots.length) },
              second: { player: t2.id, slot: Math.floor(rnd() * t2.slots.length) },
            };
      }
      const r = applyAction(s, a);
      if (r.ok) {
        s = r.state;
        assertConserved(s);
        // players can only ever see cards they are entitled to
        for (const p of s.players) {
          const v = viewFor(s, p.id);
          for (const vp of v.players)
            for (const slot of vp.slots) if (slot.kind === 'down') assert.equal('card' in slot, false);
        }
      }
    }
    if (s.result!.reason === 'emptyDeck') endedByEmpty++;
    if (s.result!.reason === 'pablo') endedByPablo++;
    const r = s.result!;
    if (r.pabloLimit === null) assert.ok(r.winners.length >= 1, 'a normal round always has a winner');
    else if (Math.min(...Object.values(r.scores)) > r.pabloLimit) assert.equal(r.winners.length, 0);
    else assert.ok(r.winners.length >= 1);
    const min = Math.min(...Object.values(s.result!.scores));
    for (const w of s.result!.winners) assert.equal(s.result!.scores[w], min);
  }
  // both end conditions should be reachable in practice
  assert.ok(endedByEmpty > 0 && endedByPablo > 0, `empty=${endedByEmpty} pablo=${endedByPablo}`);
});

// keep unused-import checkers quiet
void handScore;
