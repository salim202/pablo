import { test } from 'node:test';
import assert from 'node:assert/strict';
import { soundsFor } from '../src/ui/v2/sound';
import type { GameEvent } from '../src/shared';

const card = { id: 1, rank: '5', suit: 'S' } as const;

test('sounds: each kind of event has a sound, and only my own turn chimes', () => {
  const ev: GameEvent[] = [
    { type: 'turnStarted', player: 'a' },
    { type: 'turnStarted', player: 'b' },
    { type: 'drew', player: 'a' },
    { type: 'discarded', player: 'a', card },
    { type: 'peekedOwn', player: 'a', slot: 0 },
    { type: 'swapped', player: 'a', a: { player: 'a', slot: 0 }, b: { player: 'b', slot: 1 } },
    { type: 'cutSucceeded', player: 'b', target: { player: 'b', slot: 0 }, card },
    { type: 'cutFailed', player: 'a', target: { player: 'b', slot: 0 }, penaltySlot: 4 },
    { type: 'pabloCalled', player: 'a' },
  ];
  assert.deepEqual(soundsFor(ev, 'a'), ['turn', 'draw', 'place', 'peek', 'swap', 'cut', 'miss', 'pablo']);
  assert.deepEqual(soundsFor([{ type: 'turnStarted', player: 'a' }], 'b'), []);
});

test('sounds: the end of a game is a win for a winner and a loss for everyone else', () => {
  const result = { reason: 'pablo', scores: { a: 3, b: 9 }, winners: ['a'], pabloCaller: 'a', pabloLimit: 4, hands: {} } as never;
  const end: GameEvent[] = [{ type: 'gameEnded', result }];
  assert.deepEqual(soundsFor(end, 'a'), ['win']);
  assert.deepEqual(soundsFor(end, 'b'), ['lose']);
});
