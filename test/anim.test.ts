import { test } from 'node:test';
import assert from 'node:assert/strict';
import { anchorKey, planDeal, planEvents, type Anchor } from '../src/ui/v2/anim';
import { ANGLE, seatLayout } from '../src/ui/v2/theme';
import type { Card, GameEvent } from '../src/shared';

const K: Card = { id: 5, rank: 'K', suit: 'D' };
const SEVEN: Card = { id: 9, rank: '7', suit: 'S' };
const ctx = (you: string, held: Card | null = null) => ({ you, view: { held } });
const keys = (as: Anchor[]) => as.map(anchorKey);

// ----------------------------------------------------------------- seats ---

test('seats: you are always at the bottom and the next player sits on your right (counter-clockwise)', () => {
  const four = ['p1', 'p2', 'p3', 'p4'].map((id) => ({ id }));
  assert.deepEqual(seatLayout(four, 'p1').map((s) => s.pos), ['me', 'right', 'top', 'left']);
  assert.deepEqual(seatLayout(four, 'p3').map((s) => s.pos), ['top', 'left', 'me', 'right']);
  assert.deepEqual(seatLayout(four.slice(0, 3), 'p2').map((s) => s.pos), ['left', 'me', 'right']);
  assert.deepEqual(seatLayout(four.slice(0, 2), 'p2').map((s) => s.pos), ['top', 'me']);
  for (const you of ['p1', 'p2', 'p3', 'p4']) {
    const mine = seatLayout(four, you);
    assert.equal(mine.filter((s) => s.pos === 'me').length, 1);
    assert.equal(mine.find((s) => s.id === you)!.pos, 'me');
    assert.equal(new Set(mine.map((s) => s.pos)).size, 4);
  }
});

test('seats: colours belong to the seat, not to the viewer', () => {
  const three = ['p1', 'p2', 'p3'].map((id) => ({ id }));
  const a = seatLayout(three, 'p1');
  const b = seatLayout(three, 'p3');
  for (const id of ['p1', 'p2', 'p3']) assert.equal(a.find((s) => s.id === id)!.color, b.find((s) => s.id === id)!.color);
  assert.equal(new Set(a.map((s) => s.color)).size, 3);
});

test('seats: the turn pointer angles go clockwise round the compass', () => {
  assert.deepEqual([ANGLE.top, ANGLE.right, ANGLE.me, ANGLE.left], [0, 90, 180, 270]);
});

// ---------------------------------------------------------------- events ---

test('drawing: the card flies from the deck to the player, face up only for the one who drew it', () => {
  const mine = planEvents([{ type: 'drew', player: 'p1' }], ctx('p1', K)).flights[0];
  assert.deepEqual([anchorKey(mine.from), anchorKey(mine.to)], ['draw', 'held:p1']);
  assert.equal(mine.toFace, 'up');
  assert.equal(mine.card, K);
  assert.deepEqual(keys(mine.hide), ['held:p1']);
  const theirs = planEvents([{ type: 'drew', player: 'p2' }], ctx('p1', K)).flights[0];
  assert.equal(theirs.toFace, 'down');
  assert.equal(theirs.card, null); // someone else's card is never given to the animation
});

test('keeping: the drawn card goes into the slot while the old card goes to the discard pile', () => {
  const plan = planEvents([{ type: 'kept', player: 'p2', slot: 3, replaced: SEVEN }], ctx('p1'));
  const [into, out] = plan.flights;
  assert.deepEqual([anchorKey(into.from), anchorKey(into.to)], ['held:p2', 'slot:p2:3']);
  assert.deepEqual(keys(into.hide), ['slot:p2:3']);
  assert.deepEqual([anchorKey(out.from), anchorKey(out.to)], ['slot:p2:3', 'discard']);
  assert.equal(out.card, SEVEN);
  assert.equal(out.toFace, 'up');
  assert.equal(out.holdDiscard, true);
  const gap = planEvents([{ type: 'kept', player: 'p2', slot: 0, replaced: null }], ctx('p1'));
  assert.equal(gap.flights.length, 1); // nothing to discard
});

test('discarding: you see your own card leave your hand, others see it turn over in the air', () => {
  const me = planEvents([{ type: 'discarded', player: 'p1', card: SEVEN }], ctx('p1', SEVEN)).flights[0];
  assert.deepEqual([me.fromFace, me.toFace], ['up', 'up']);
  const them = planEvents([{ type: 'discarded', player: 'p2', card: SEVEN }], ctx('p1')).flights[0];
  assert.deepEqual([them.fromFace, them.toFace], ['down', 'up']);
  assert.equal(them.card, SEVEN); // public: it is on the discard pile now
});

test('cutting your own card: an arrow, a burst, and the card flies to the discard pile', () => {
  const plan = planEvents([{ type: 'cutSucceeded', player: 'p2', target: { player: 'p2', slot: 1 }, card: SEVEN }], ctx('p1'));
  const arrow = plan.arrows[0];
  assert.equal(arrow.kind, 'cut');
  assert.equal(arrow.actor, 'p2');
  assert.deepEqual([anchorKey(arrow.from), anchorKey(arrow.to)], ['seat:p2', 'slot:p2:1']);
  assert.equal(plan.bursts[0].text, 'Cut!');
  const fly = plan.flights[0];
  assert.deepEqual([anchorKey(fly.from), anchorKey(fly.to)], ['slot:p2:1', 'discard']);
  assert.ok(fly.delay > arrow.delay, 'the card moves after the arrow lands');
  assert.equal(plan.flights.length, 1);
});

test("cutting an opponent's card: the arrow points at their card, and the hand-over comes in its own step", () => {
  const cut = planEvents([{ type: 'cutSucceeded', player: 'p1', target: { player: 'p3', slot: 2 }, card: K, awaitsGive: true }], ctx('p1'));
  assert.deepEqual([anchorKey(cut.arrows[0].from), anchorKey(cut.arrows[0].to)], ['seat:p1', 'slot:p3:2']);
  assert.equal(cut.arrows.length, 1);
  assert.equal(cut.flights.length, 1);
  const give = planEvents([{ type: 'cutGave', player: 'p1', fromSlot: 0, to: { player: 'p3', slot: 2 } }], ctx('p1'));
  assert.equal(give.arrows[0].kind, 'give');
  assert.deepEqual([anchorKey(give.flights[0].from), anchorKey(give.flights[0].to)], ['slot:p1:0', 'slot:p3:2']);
  assert.deepEqual(keys(give.flights[0].hide), ['slot:p3:2']);
  assert.equal(give.flights[0].card, null); // the card handed over stays secret
});

test('a wrong cut: a red arrow, a miss, and the penalty card flies to the new slot', () => {
  const plan = planEvents([{ type: 'cutFailed', player: 'p1', target: { player: 'p2', slot: 0 }, penaltySlot: 4 }], ctx('p1'));
  assert.equal(plan.arrows[0].kind, 'miss');
  assert.equal(plan.bursts[0].text, 'Miss');
  const pen = plan.flights[0];
  assert.deepEqual([anchorKey(pen.from), anchorKey(pen.to)], ['draw', 'slot:p1:4']);
  assert.deepEqual(keys(pen.hide), ['slot:p1:4']);
  const none = planEvents([{ type: 'cutFailed', player: 'p1', target: { player: 'p2', slot: 0 }, penaltySlot: null }], ctx('p1'));
  assert.equal(none.flights.length, 0);
});

test('a swap: two cards cross, with an arrow between them', () => {
  const plan = planEvents([{ type: 'swapped', player: 'p1', a: { player: 'p1', slot: 0 }, b: { player: 'p3', slot: 3 } }], ctx('p1'));
  assert.equal(plan.flights.length, 2);
  assert.deepEqual(plan.flights.map((f) => anchorKey(f.from)).sort(), ['slot:p1:0', 'slot:p3:3']);
  assert.ok(plan.flights.every((f) => keys(f.hide).length === 2));
  assert.equal(plan.arrows[0].kind, 'swap');
});

test('peeks draw a quiet arrow and never carry a card', () => {
  const own = planEvents([{ type: 'peekedOwn', player: 'p1', slot: 2 }], ctx('p1'));
  const opp = planEvents([{ type: 'peekedOpponent', player: 'p1', target: { player: 'p2', slot: 1 } }], ctx('p3'));
  assert.equal(own.arrows[0].kind, 'peek');
  assert.equal(opp.arrows[0].kind, 'peek');
  assert.equal(own.flights.length + opp.flights.length, 0);
});

test('calling Pablo is announced at the caller', () => {
  const plan = planEvents([{ type: 'pabloCalled', player: 'p4' }], ctx('p1'));
  assert.equal(plan.bursts[0].text, 'Pablo!');
  assert.equal(anchorKey(plan.bursts[0].at), 'seat:p4');
});

test('a reshuffle sends a few cards from the discard pile back to the deck', () => {
  const plan = planEvents([{ type: 'reshuffled', count: 40 }], ctx('p1'));
  assert.equal(plan.flights.length, 4);
  assert.ok(plan.flights.every((f) => anchorKey(f.from) === 'discard' && anchorKey(f.to) === 'draw'));
});

test('several events in one update play one after another, not all at once', () => {
  const events: GameEvent[] = [
    { type: 'cutSucceeded', player: 'p2', target: { player: 'p2', slot: 0 }, card: SEVEN },
    { type: 'discarded', player: 'p1', card: K },
  ];
  const plan = planEvents(events, ctx('p1'));
  const cutFly = plan.flights.find((f) => anchorKey(f.from) === 'slot:p2:0')!;
  const disc = plan.flights.find((f) => anchorKey(f.from) === 'held:p1')!;
  assert.ok(disc.delay > cutFly.delay);
  assert.ok(plan.length >= disc.delay + disc.dur);
});

test('events with nothing to show produce an empty plan', () => {
  const plan = planEvents([{ type: 'turnStarted', player: 'p1' }, { type: 'powerSkipped', player: 'p1' }, { type: 'peekedInitial', player: 'p2' }], ctx('p1'));
  assert.deepEqual([plan.flights.length, plan.arrows.length, plan.bursts.length, plan.length], [0, 0, 0, 0]);
});

test('dealing goes round the table one card at a time', () => {
  const plan = planDeal([{ id: 'p1', slots: 4 }, { id: 'p2', slots: 4 }, { id: 'p3', slots: 4 }]);
  assert.equal(plan.flights.length, 12);
  assert.deepEqual(plan.flights.slice(0, 4).map((f) => anchorKey(f.to)), ['slot:p1:0', 'slot:p2:0', 'slot:p3:0', 'slot:p1:1']);
  assert.ok(plan.flights.every((f, i) => i === 0 || f.delay > plan.flights[i - 1].delay));
  assert.ok(plan.flights.every((f) => anchorKey(f.from) === 'draw' && keys(f.hide).length === 1));
});
