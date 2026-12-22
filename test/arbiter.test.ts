import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CutBatch,
  JITTER_MS,
  MAX_COMPENSATION_MS,
  clickTime,
  describeRace,
  holdMs,
  orderByClick,
  type Entry,
} from '../src/server/arbiter';

const e = (seat: string, arrival: number, oneWay: number): Entry<string> => ({ seat, arrival, oneWay, item: seat });

test('click time is arrival minus the connection delay', () => {
  assert.equal(clickTime(e('a', 200, 30)), 170);
  assert.equal(clickTime(e('a', 200, 0)), 200);
});

test('compensation is capped, so a faked slow connection gains at most 150 ms', () => {
  assert.equal(clickTime(e('a', 1000, 5000)), 1000 - MAX_COMPENSATION_MS);
  assert.equal(clickTime(e('a', 1000, -50)), 1000);
});

test('the faster click wins even when it arrives later', () => {
  // Ana: fast connection, clicked at 80, arrives at 100. Ben: slow connection (100 ms), clicked at 50, arrives at 150.
  const ordered = orderByClick([e('ana', 100, 20), e('ben', 150, 100)]);
  assert.deepEqual(ordered.map((x) => x.seat), ['ben', 'ana']);
  const race = describeRace(ordered)!;
  assert.equal(race.winner, 'ben');
  assert.equal(race.loser, 'ana');
  assert.equal(race.marginMs, 30);
  assert.equal(race.overturned, true);
});

test('with equal connections the first to arrive wins, and ties fall back to arrival order', () => {
  const ordered = orderByClick([e('b', 130, 20), e('a', 120, 20)]);
  assert.deepEqual(ordered.map((x) => x.seat), ['a', 'b']);
  assert.equal(describeRace(ordered)!.overturned, false);
  const tie = orderByClick([e('x', 100, 10), e('y', 110, 20)]); // both clicked at 90
  assert.deepEqual(tie.map((x) => x.seat), ['x', 'y']);
});

test('no race without a second player', () => {
  assert.equal(describeRace(orderByClick([e('a', 1, 0)])), null);
  assert.equal(describeRace(orderByClick([e('a', 1, 0), e('a', 5, 0)])), null);
  assert.equal(describeRace([]), null);
});

test('hold: the fast player waits for the slowest connection, the slow player barely waits', () => {
  assert.equal(holdMs(10, [10]), JITTER_MS);
  assert.equal(holdMs(10, [90, 40]), 80 + JITTER_MS);
  assert.equal(holdMs(90, [10, 40]), JITTER_MS);
  assert.equal(holdMs(0, [9999]), MAX_COMPENSATION_MS + JITTER_MS); // never longer than the cap
});

test('hold is long enough for any earlier click to arrive', () => {
  // Property: for any delays, a click that is earlier by even 1 ms arrives inside the hold window.
  for (let la = 0; la <= 140; la += 20) {
    for (let lb = 0; lb <= 140; lb += 20) {
      const aArrival = 1000;
      const aClick = aArrival - la;
      const bClick = aClick - 1; // b clicked just before a
      const bArrival = bClick + lb;
      const deadline = aArrival + holdMs(la, [lb]);
      assert.ok(bArrival <= deadline, `la=${la} lb=${lb}: b arrives at ${bArrival}, window closes at ${deadline}`);
    }
  }
});

test('a batch decides at the earliest deadline and hands back cuts in click order', () => {
  const batch = new CutBatch<string>();
  assert.equal(batch.open, false);
  batch.add(e('ana', 100, 20), 110);
  batch.add(e('ben', 150, 100), 20);
  assert.equal(batch.open, true);
  assert.equal(batch.deadline, 170); // min(100 + 110, 150 + 20)
  assert.deepEqual(batch.drain().map((x) => x.seat), ['ben', 'ana']);
  assert.equal(batch.open, false);
  assert.equal(batch.deadline, Infinity);
  assert.deepEqual(batch.drain(), []);
});
