// Who clicked first? The fairness rule for cuts.
//
// A cut is a race, but the server only sees when each message ARRIVED, and a player on a slow connection
// can click first and still arrive last. So the server
//   1. measures every connection's delay (half the round-trip time),
//   2. estimates when each click really happened: arrival time minus that delay,
//   3. holds a cut for a moment so that an earlier click that is still on its way can catch up,
//   4. then applies the cuts in the order of the estimated click times.
// The engine does the rest: the first valid cut closes the pile, the others are told they were too slow.
//
// The compensation is capped, because a modified client could pretend to be slow to gain an advantage.
// With the cap the most it can gain is MAX_COMPENSATION_MS. That is fine for a game with friends.

export const MAX_COMPENSATION_MS = 150;
/** Extra wait for network jitter on top of the difference between players' delays. */
export const JITTER_MS = 20;

export interface Entry<T> {
  seat: string;
  /** Server clock (ms) when the message arrived. */
  arrival: number;
  /** Measured one-way delay of that player's connection (ms). */
  oneWay: number;
  item: T;
}

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

/** Estimated moment of the click on the server's clock. */
export function clickTime(e: { arrival: number; oneWay: number }): number {
  return e.arrival - clamp(e.oneWay, 0, MAX_COMPENSATION_MS);
}

/**
 * How long to hold a cut from a player whose delay is `oneWay`. Anyone who clicked earlier than this
 * cut but has a slower connection can still arrive within this window.
 */
export function holdMs(oneWay: number, everyoneElse: number[]): number {
  const mine = clamp(oneWay, 0, MAX_COMPENSATION_MS);
  const worst = Math.max(mine, ...everyoneElse.map((l) => clamp(l, 0, MAX_COMPENSATION_MS)));
  return worst - mine + JITTER_MS;
}

/** Earliest estimated click first. Equal times fall back to who arrived first. */
export function orderByClick<T>(entries: Entry<T>[]): Entry<T>[] {
  return [...entries].sort((a, b) => clickTime(a) - clickTime(b) || a.arrival - b.arrival);
}

export interface RaceInfo {
  winner: string;
  loser: string;
  marginMs: number;
  overturned: boolean;
}

/** Summarise a race between the two fastest clicks of different players. */
export function describeRace<T>(ordered: Entry<T>[]): RaceInfo | null {
  const first = ordered[0];
  const second = ordered.find((e) => e.seat !== first?.seat);
  if (!first || !second) return null;
  return {
    winner: first.seat,
    loser: second.seat,
    marginMs: Math.max(0, Math.round(clickTime(second) - clickTime(first))),
    overturned: first.arrival > second.arrival,
  };
}

/** Cuts waiting out their hold. One per room. */
export class CutBatch<T> {
  entries: Entry<T>[] = [];
  /** Server clock (ms) at which the batch must be decided. */
  deadline = Infinity;

  get open(): boolean {
    return this.entries.length > 0;
  }

  add(e: Entry<T>, hold: number): void {
    this.entries.push(e);
    this.deadline = Math.min(this.deadline, e.arrival + hold);
  }

  /** Take everything, in click order, and reset. */
  drain(): Entry<T>[] {
    const out = orderByClick(this.entries);
    this.entries = [];
    this.deadline = Infinity;
    return out;
  }
}
