// The stage: finds where things are on screen and plays an animation Plan on top of the table.
// Cards fly as clones (Web Animations API), arrows are an SVG overlay, bursts are HTML.
// Destination anchors stay hidden until the clone lands, so a card never appears twice.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Card } from '../../shared';
import { anchorKey, type Anchor, type Arrow, type Burst, type Flight, type Plan } from './anim';
import { PCard } from './cards';

export interface R {
  x: number;
  y: number;
  w: number;
  h: number;
}
interface RFlight {
  key: string;
  f: Flight;
  from: R;
  to: R;
}
interface RArrow {
  key: string;
  a: Arrow;
  from: R;
  to: R;
  color: string;
}
interface RBurst {
  key: string;
  b: Burst;
  at: R;
  color: string;
}

const reducedMotion = () => {
  try {
    return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  } catch {
    return false;
  }
};

export function useStage(colorOf: (player: string | undefined) => string) {
  const nodes = useRef(new Map<string, HTMLElement>());
  const refs = useRef(new Map<string, (el: HTMLElement | null) => void>());
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const seq = useRef(0);
  const colors = useRef(colorOf);
  colors.current = colorOf;
  const [hide, setHide] = useState<Record<string, number>>({});
  const [flights, setFlights] = useState<RFlight[]>([]);
  const [arrows, setArrows] = useState<RArrow[]>([]);
  const [bursts, setBursts] = useState<RBurst[]>([]);

  useEffect(() => {
    const t = timers.current;
    return () => t.forEach(clearTimeout);
  }, []);

  /** A ref callback for an anchor. The same function is handed out every time, so React does not churn. */
  const reg = useCallback((a: Anchor) => {
    const k = anchorKey(a);
    let fn = refs.current.get(k);
    if (!fn) {
      fn = (el) => {
        if (el) nodes.current.set(k, el);
        else nodes.current.delete(k);
      };
      refs.current.set(k, fn);
    }
    return fn;
  }, []);

  const rect = useCallback((a: Anchor): R | null => {
    const el = nodes.current.get(anchorKey(a));
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  }, []);

  const later = (ms: number, fn: () => void) => {
    const t = setTimeout(() => {
      timers.current.delete(t);
      fn();
    }, ms);
    timers.current.add(t);
  };

  const bump = (keys: string[], by: number) =>
    setHide((h) => {
      const n = { ...h };
      for (const k of keys) {
        const v = (n[k] ?? 0) + by;
        if (v > 0) n[k] = v;
        else delete n[k];
      }
      return n;
    });

  /** Play a plan. Returns how long the discard pile has to keep showing its old card (0 = no need). */
  const play = useCallback((plan: Plan): number => {
    if (reducedMotion()) return 0;
    let holdDiscard = 0;
    for (const f of plan.flights) {
      const from = rect(f.from);
      const to = rect(f.to);
      if (!from || !to) continue;
      const key = `f${++seq.current}`;
      const keys = f.hide.map(anchorKey);
      const end = f.delay + f.dur + 40;
      setFlights((x) => [...x, { key, f, from, to }]);
      bump(keys, 1);
      if (f.holdDiscard) holdDiscard = Math.max(holdDiscard, end);
      later(end, () => {
        setFlights((x) => x.filter((i) => i.key !== key));
        bump(keys, -1);
      });
    }
    for (const a of plan.arrows) {
      const from = rect(a.from);
      const to = rect(a.to);
      if (!from || !to) continue;
      const key = `a${++seq.current}`;
      setArrows((x) => [...x, { key, a, from, to, color: colors.current(a.actor) }]);
      later(a.delay + a.dur + 80, () => setArrows((x) => x.filter((i) => i.key !== key)));
    }
    for (const b of plan.bursts) {
      const at = rect(b.at);
      if (!at) continue;
      const key = `b${++seq.current}`;
      setBursts((x) => [...x, { key, b, at, color: colors.current(b.actor) }]);
      later(b.delay + b.dur + 80, () => setBursts((x) => x.filter((i) => i.key !== key)));
    }
    return holdDiscard;
  }, [rect]);

  /** An arrow that stays until `unpin(id)`, e.g. "waiting for the hand-over". */
  const pin = useCallback(
    (a: Arrow) => {
      const from = rect(a.from);
      const to = rect(a.to);
      if (!from || !to) return;
      setArrows((x) => [...x.filter((i) => i.key !== a.id), { key: a.id, a: { ...a, persist: true }, from, to, color: colors.current(a.actor) }]);
    },
    [rect],
  );
  const unpin = useCallback((id: string) => setArrows((x) => x.filter((i) => i.key !== id)), []);

  const isHidden = (a: Anchor) => (hide[anchorKey(a)] ?? 0) > 0;

  return { reg, rect, play, pin, unpin, isHidden, flights, arrows, bursts };
}

// ----------------------------------------------------------- flying cards ---

function FlyCard({ item }: { item: RFlight }) {
  const ref = useRef<HTMLDivElement>(null);
  const { f, from, to } = item;
  const shown = (face: 'up' | 'down') => face === 'up' && !!f.card;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof el.animate !== 'function') return;
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const sx = to.w / Math.max(1, from.w);
    const lift = -f.arc * Math.min(90, Math.hypot(dx, dy) * 0.35);
    const opts: KeyframeAnimationOptions = { duration: f.dur, delay: f.delay, easing: 'cubic-bezier(.3,.7,.25,1)', fill: 'forwards' };
    el.animate(
      [
        { transform: 'translate(0px,0px) scale(1)', opacity: 1 },
        { transform: `translate(${dx / 2}px,${dy / 2 + lift}px) scale(${((1 + sx) / 2) * 1.1})`, opacity: 1, offset: 0.5 },
        { transform: `translate(${dx}px,${dy}px) scale(${sx})`, opacity: 1 },
      ],
      opts,
    );
    const a = shown(f.fromFace) ? 0 : 180;
    const b = shown(f.toFace) ? 0 : 180;
    const inner = el.querySelector('.pc-in') as HTMLElement | null;
    if (inner && a !== b && typeof inner.animate === 'function') {
      inner.animate([{ transform: `rotateY(${a}deg)` }, { transform: `rotateY(${b}deg)` }], { ...opts, easing: 'ease-in-out' });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const startsUp = shown(f.fromFace);
  return (
    <div
      ref={ref}
      className="flycard"
      style={{ left: from.x, top: from.y, width: from.w, height: from.h, ['--cw' as string]: `${from.w}px`, opacity: 0 }}
    >
      <PCard card={f.card as Card | null} up={startsUp} />
    </div>
  );
}

export function FlightLayer({ items }: { items: RFlight[] }) {
  return (
    <div className="fx-fly" aria-hidden="true">
      {items.map((i) => (
        <FlyCard key={i.key} item={i} />
      ))}
    </div>
  );
}

// ----------------------------------------------------------------- arrows ---

const centre = (r: R) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });

function shape(from: R, to: R) {
  const a = centre(from);
  const b = centre(to);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const d = Math.hypot(dx, dy) || 1;
  const ux = dx / d;
  const uy = dy / d;
  const startPad = Math.min(from.w, from.h) * 0.55;
  const endPad = Math.min(to.w, to.h) * 0.62 + 4;
  const p0 = { x: a.x + ux * startPad, y: a.y + uy * startPad };
  const p1 = { x: b.x - ux * endPad, y: b.y - uy * endPad };
  const bend = Math.min(60, d * 0.16);
  const c = { x: (p0.x + p1.x) / 2 - uy * bend, y: (p0.y + p1.y) / 2 + ux * bend };
  const ang = (Math.atan2(p1.y - c.y, p1.x - c.x) * 180) / Math.PI;
  return { d: `M${p0.x},${p0.y} Q${c.x},${c.y} ${p1.x},${p1.y}`, tip: p1, ang, mid: { x: (p0.x + 2 * c.x + p1.x) / 4, y: (p0.y + 2 * c.y + p1.y) / 4 } };
}

export function ArrowLayer({ items }: { items: RArrow[] }) {
  return (
    <svg className="fx-arrows" aria-hidden="true">
      {items.map(({ key, a, from, to, color }) => {
        const s = shape(from, to);
        const style = { color, ['--delay' as string]: `${a.delay}ms`, ['--dur' as string]: `${a.dur}ms` };
        return (
          <g key={key} className={`arrow ${a.kind}${a.persist ? ' persist' : ''}`} style={style}>
            <path className="glow" d={s.d} pathLength={1} />
            <path className="line" d={s.d} pathLength={1} />
            <polygon className="head" points="0,0 -15,-8 -15,8" transform={`translate(${s.tip.x},${s.tip.y}) rotate(${s.ang})`} />
            {a.label && a.kind !== 'cut' && a.kind !== 'miss' && (
              <text className="alabel" x={s.mid.x} y={s.mid.y - 10} textAnchor="middle">
                {a.label}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}

// ----------------------------------------------------------------- bursts ---

export function BurstLayer({ items }: { items: RBurst[] }) {
  return (
    <div className="fx-bursts" aria-hidden="true">
      {items.map(({ key, b, at, color }) => (
        <div
          key={key}
          className={`burst ${b.kind}`}
          style={{ left: at.x + at.w / 2, top: at.y + at.h / 2, color, ['--delay' as string]: `${b.delay}ms`, ['--dur' as string]: `${b.dur}ms` }}
        >
          <span className="ring" />
          <span className="ring two" />
          <span className="word">{b.text}</span>
        </div>
      ))}
    </div>
  );
}
