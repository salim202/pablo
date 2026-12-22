// Turns game events into an animation plan. Pure data in, pure data out: no DOM, so it can be unit tested.
// The table component later finds where each anchor is on screen and plays the plan.

import type { Card, GameEvent, PlayerView, SlotRef } from '../../shared';
import { t as tr } from './i18n';

export type Anchor =
  | { kind: 'slot'; player: string; slot: number }
  | { kind: 'held'; player: string }
  | { kind: 'seat'; player: string }
  | { kind: 'draw' }
  | { kind: 'discard' };

export const slotAnchor = (r: SlotRef): Anchor => ({ kind: 'slot', player: r.player, slot: r.slot });
export const anchorKey = (a: Anchor): string => {
  switch (a.kind) {
    case 'slot':
      return `slot:${a.player}:${a.slot}`;
    case 'held':
      return `held:${a.player}`;
    case 'seat':
      return `seat:${a.player}`;
    default:
      return a.kind;
  }
};

export type Face = 'up' | 'down';

export interface Flight {
  id: string;
  from: Anchor;
  to: Anchor;
  /** Milliseconds after the plan starts. */
  delay: number;
  dur: number;
  /** The card to show when it is face up. null = we do not know it, so it only ever shows its back. */
  card: Card | null;
  fromFace: Face;
  toFace: Face;
  /** Anchors that stay invisible until this card lands on them. */
  hide: Anchor[];
  /** The discard pile keeps showing its old top card until this card lands. */
  holdDiscard?: boolean;
  /** 0 = straight line, 1 = high arc. */
  arc: number;
}

export type ArrowKind = 'cut' | 'miss' | 'give' | 'swap' | 'peek' | 'claim' | 'wait';

export interface Arrow {
  id: string;
  from: Anchor;
  to: Anchor;
  kind: ArrowKind;
  /** The player whose colour it wears. */
  actor: string;
  label?: string;
  delay: number;
  dur: number;
  /** Stays until removed (claims and "waiting for the hand-over"). */
  persist?: boolean;
}

export type BurstKind = 'pablo' | 'cut' | 'miss' | 'swap' | 'shuffle';

export interface Burst {
  id: string;
  at: Anchor;
  text: string;
  kind: BurstKind;
  actor?: string;
  delay: number;
  dur: number;
}

export interface Plan {
  flights: Flight[];
  arrows: Arrow[];
  bursts: Burst[];
  /** When the last item finishes (ms). */
  length: number;
}

export const emptyPlan = (): Plan => ({ flights: [], arrows: [], bursts: [], length: 0 });

export interface PlanContext {
  /** The viewer. Only the viewer may see the card they drew. */
  you: string;
  /** The view after the events, to read the viewer's held card from. */
  view: Pick<PlayerView, 'held'> | null;
}

const FLY = 620;
const ARROW = 1100;

/** How long each kind of event keeps the table busy before the next one starts. */
const SPAN = {
  drew: 340,
  kept: 420,
  discarded: 380,
  peek: 1100,
  swapped: 1300,
  pablo: 520,
  cutSucceeded: 1000,
  cutGave: 800,
  cutFailed: 1000,
  reshuffled: 480,
};

export function planEvents(events: GameEvent[], ctx: PlanContext): Plan {
  const plan = emptyPlan();
  let t = 0;
  let n = 0;
  const id = (p: string) => `${p}${n++}`;
  const flight = (f: Omit<Flight, 'id' | 'arc'> & { arc?: number }) => {
    plan.flights.push({ arc: 0.5, ...f, id: id('f') });
    plan.length = Math.max(plan.length, f.delay + f.dur);
  };
  const arrow = (a: Omit<Arrow, 'id'>) => {
    plan.arrows.push({ ...a, id: id('a') });
    plan.length = Math.max(plan.length, a.delay + a.dur);
  };
  const burst = (b: Omit<Burst, 'id'>) => {
    plan.bursts.push({ ...b, id: id('b') });
    plan.length = Math.max(plan.length, b.delay + b.dur);
  };
  const DRAW: Anchor = { kind: 'draw' };
  const DISCARD: Anchor = { kind: 'discard' };

  for (const e of events) {
    switch (e.type) {
      case 'pabloCalled':
        burst({ at: { kind: 'seat', player: e.player }, text: 'Pablo!', kind: 'pablo', actor: e.player, delay: t, dur: 1300 });
        t += SPAN.pablo;
        break;

      case 'drew': {
        const mine = e.player === ctx.you;
        const held: Anchor = { kind: 'held', player: e.player };
        flight({
          from: DRAW,
          to: held,
          delay: t,
          dur: FLY,
          card: mine ? (ctx.view?.held ?? null) : null,
          fromFace: 'down',
          toFace: mine ? 'up' : 'down',
          hide: [held],
        });
        t += SPAN.drew;
        break;
      }

      case 'kept': {
        const mine = e.player === ctx.you;
        const held: Anchor = { kind: 'held', player: e.player };
        const slot: Anchor = { kind: 'slot', player: e.player, slot: e.slot };
        flight({ from: held, to: slot, delay: t + 60, dur: FLY, card: null, fromFace: mine ? 'up' : 'down', toFace: 'down', hide: [slot] });
        if (e.replaced) {
          flight({ from: slot, to: DISCARD, delay: t, dur: FLY, card: e.replaced, fromFace: 'down', toFace: 'up', hide: [], holdDiscard: true });
        }
        t += SPAN.kept;
        break;
      }

      case 'discarded': {
        const mine = e.player === ctx.you;
        flight({
          from: { kind: 'held', player: e.player },
          to: DISCARD,
          delay: t,
          dur: FLY,
          card: e.card,
          fromFace: mine ? 'up' : 'down',
          toFace: 'up',
          hide: [],
          holdDiscard: true,
        });
        t += SPAN.discarded;
        break;
      }

      case 'peekedOwn':
      case 'peekedOpponent': {
        const target: SlotRef = e.type === 'peekedOwn' ? { player: e.player, slot: e.slot } : e.target;
        arrow({ from: { kind: 'seat', player: e.player }, to: slotAnchor(target), kind: 'peek', actor: e.player, delay: t, dur: ARROW });
        t += SPAN.peek;
        break;
      }

      case 'swapped': {
        const a = slotAnchor(e.a);
        const b = slotAnchor(e.b);
        arrow({ from: a, to: b, kind: 'swap', actor: e.player, label: tr('fx.swap'), delay: t, dur: ARROW });
        flight({ from: a, to: b, delay: t + 200, dur: FLY + 80, card: null, fromFace: 'down', toFace: 'down', hide: [a, b], arc: 0.9 });
        flight({ from: b, to: a, delay: t + 200, dur: FLY + 80, card: null, fromFace: 'down', toFace: 'down', hide: [a, b], arc: 0.9 });
        t += SPAN.swapped;
        break;
      }

      case 'cutSucceeded': {
        const target = slotAnchor(e.target);
        const actor: Anchor = { kind: 'seat', player: e.player };
        arrow({ from: actor, to: target, kind: 'cut', actor: e.player, label: tr('fx.cut'), delay: t, dur: ARROW });
        burst({ at: target, text: 'Cut!', kind: 'cut', actor: e.player, delay: t + 380, dur: 1300 });
        flight({ from: target, to: DISCARD, delay: t + 420, dur: FLY, card: e.card, fromFace: 'down', toFace: 'up', hide: [], holdDiscard: true });
        if (e.gave) {
          const from: Anchor = { kind: 'slot', player: e.player, slot: e.gave.fromSlot };
          arrow({ from, to: target, kind: 'give', actor: e.player, label: tr('fx.give'), delay: t + 900, dur: ARROW });
          flight({ from, to: target, delay: t + 960, dur: FLY, card: null, fromFace: 'down', toFace: 'down', hide: [target], arc: 0.7 });
        }
        t += SPAN.cutSucceeded + (e.gave ? 500 : 0);
        break;
      }

      case 'cutGave': {
        const from: Anchor = { kind: 'slot', player: e.player, slot: e.fromSlot };
        const to = slotAnchor(e.to);
        arrow({ from, to, kind: 'give', actor: e.player, label: tr('fx.give'), delay: t, dur: ARROW });
        flight({ from, to, delay: t + 80, dur: FLY + 40, card: null, fromFace: 'down', toFace: 'down', hide: [to], arc: 0.7 });
        t += SPAN.cutGave;
        break;
      }

      case 'cutFailed': {
        const target = slotAnchor(e.target);
        arrow({ from: { kind: 'seat', player: e.player }, to: target, kind: 'miss', actor: e.player, label: tr('fx.miss'), delay: t, dur: ARROW });
        burst({ at: target, text: 'Miss', kind: 'miss', actor: e.player, delay: t + 380, dur: 1300 });
        if (e.penaltySlot !== null) {
          const slot: Anchor = { kind: 'slot', player: e.player, slot: e.penaltySlot };
          flight({ from: DRAW, to: slot, delay: t + 640, dur: FLY, card: null, fromFace: 'down', toFace: 'down', hide: [slot] });
        }
        t += SPAN.cutFailed;
        break;
      }

      case 'reshuffled': {
        burst({ at: DRAW, text: 'Shuffle', kind: 'shuffle', delay: t, dur: 900 });
        for (let i = 0; i < 4; i++) {
          flight({ from: DISCARD, to: DRAW, delay: t + i * 90, dur: 380, card: null, fromFace: 'down', toFace: 'down', hide: [], arc: 0.3 + i * 0.15 });
        }
        t += SPAN.reshuffled;
        break;
      }

      default:
        break; // turnStarted, peekedInitial, powerStarted, powerSkipped, gameEnded: nothing to fly
    }
  }
  return plan;
}

/** Dealing: one card at a time from the deck to every slot, round and round. */
export function planDeal(players: { id: string; slots: number }[]): Plan {
  const plan = emptyPlan();
  const most = Math.max(0, ...players.map((p) => p.slots));
  let k = 0;
  for (let round = 0; round < most; round++) {
    for (const p of players) {
      if (round >= p.slots) continue;
      const to: Anchor = { kind: 'slot', player: p.id, slot: round };
      const delay = k++ * 70;
      plan.flights.push({ id: `d${k}`, from: { kind: 'draw' }, to, delay, dur: 440, card: null, fromFace: 'down', toFace: 'down', hide: [to], arc: 0.25 });
      plan.length = Math.max(plan.length, delay + 440);
    }
  }
  return plan;
}
