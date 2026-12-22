// "Learn to play": a guided two-player game against a coach, played entirely in this browser.
// It uses the same rules engine and the same table as a real game; the "server" here is just a local object.
// The deck is arranged so each step teaches one thing: memorize, draw, a 7 power, a cut, then Pablo.

import { useEffect, useRef, useState } from 'react';
import { applyAction, createGame, DEFAULT_RULES, viewFor } from '../../shared';
import type { Action, Card, ClientAction, GameEvent, GameState, Snapshot } from '../../shared';
import { Table, type Batch } from './Table';
import { playEvents } from './sound';
import { put } from './screens';
import { t, tErr, useLang } from './i18n';
import { posName } from '../util';

export const LEARNED_KEY = 'pablo.learned';
const ME = 'you';
const COACH = 'coach';

const card = (id: number, rank: Card['rank'], suit: Card['suit']): Card => ({ id, rank, suit });

function setup(): GameState {
  const s = createGame(
    [
      { id: ME, name: t('tut.you') },
      { id: COACH, name: t('tut.coach') },
    ],
    { seed: 20260101, firstPlayer: 0 },
  );
  // Top of the pile is the end of the array: you draw the 7 of hearts, then the coach draws the 5 of spades.
  s.drawPile.push(card(9004, '5', 'S'), card(9003, '7', 'H'));
  const r = applyAction(s, { type: 'peekInitial', player: COACH, slots: [0, 1] });
  return r.ok ? r.state : s;
}

interface StepInfo {
  title: string;
  text: string;
  /** Shown as a button. Steps without one wait for you to do the thing. */
  next?: string;
}

/** Built on every render, so the guide follows the language. Steps 6 and 7 are filled in later. */
function steps(): StepInfo[] {
  return [
    { title: t('tut.s0.title'), text: t('tut.s0.text'), next: t('tut.s0.next') },
    { title: t('tut.s1.title'), text: t('tut.s1.text') },
    { title: t('tut.s2.title'), text: t('tut.s2.text') },
    { title: t('tut.s3.title'), text: t('tut.s3.text') },
    { title: t('tut.s4.title'), text: t('tut.s4.text') },
    { title: t('tut.s5.title'), text: t('tut.s5.text') },
    { title: t('tut.s6.title'), text: '' },
    { title: '', text: '' },
    { title: t('tut.s8.title'), text: t('tut.s8.text'), next: t('tut.next') },
    { title: t('tut.s9.title'), text: t('tut.s9.text'), next: t('tut.s9.next') },
  ];
}

/** What the player may do at each step: anything else is turned away with a hint. */
function allowed(step: number, a: ClientAction): boolean {
  switch (step) {
    case 1:
      return a.type === 'peekInitial';
    case 2:
      return a.type === 'draw';
    case 3:
      return a.type === 'discard' || a.type === 'keep';
    case 4:
      return a.type === 'usePower' || a.type === 'skipPower';
    case 6:
      return a.type === 'cut' || a.type === 'giveCard';
    case 0:
    case 5:
    case 7:
    case 8:
    default:
      return step >= 7;
  }
}

export function Tutorial({ onExit }: { onExit: () => void }) {
  useLang();
  const stateRef = useRef<GameState>(null as unknown as GameState);
  if (!stateRef.current) stateRef.current = setup();
  const seqRef = useRef(1);
  const [model, setModel] = useState<{ state: GameState; seq: number; events: GameEvent[] }>(() => ({ state: stateRef.current, seq: 1, events: [] }));
  const [batch, setBatch] = useState<Batch | null>(null);
  const [step, setStepState] = useState(0);
  const stepRef = useRef(0);
  const [cutResult, setCutResult] = useState<'hit' | 'miss' | null>(null);
  const [oops, setOops] = useState('');
  const [reveal, setReveal] = useState<string[]>([]);
  const revealTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cutSlot = useRef(0);

  const go = (n: number) => {
    stepRef.current = n;
    setStepState(n);
    setOops('');
  };
  const showReveal = (keys: string[], ms: number) => {
    if (revealTimer.current) clearTimeout(revealTimer.current);
    setReveal(keys);
    revealTimer.current = setTimeout(() => setReveal([]), ms);
  };
  useEffect(
    () => () => {
      if (revealTimer.current) clearTimeout(revealTimer.current);
    },
    [],
  );

  /** Run one action through the real engine and publish the result like a server would. */
  const run = (a: Action): string | null => {
    let s = stateRef.current;
    if (a.type === 'peekInitial' && a.player === ME) {
      // Whatever two cards you pick, the first one is a 5 of clubs, so the cut lesson works for everyone.
      s = JSON.parse(JSON.stringify(s)) as GameState;
      s.players[0].slots[a.slots[0]] = card(9001, '5', 'C');
      s.players[0].slots[a.slots[1]] = card(9002, '3', 'S');
      cutSlot.current = a.slots[0];
    }
    const r = applyAction(s, a);
    if (!r.ok) return tErr(r.error.message);
    stateRef.current = r.state;
    const seq = ++seqRef.current;
    const view = viewFor(r.state, ME);
    setModel({ state: r.state, seq, events: r.events });
    if (r.events.length) setBatch({ seq, events: r.events, view });
    playEvents(r.events, ME);

    const mine = view.players.find((p) => p.id === ME);
    for (const e of r.events) {
      if (e.type === 'peekedInitial' && e.player === ME && mine) {
        showReveal(mine.slots.flatMap((sl, i) => (sl.kind === 'up' ? [`${ME}:${i}`] : [])), 8000);
      } else if (e.type === 'peekedOwn' && e.player === ME) showReveal([`${ME}:${e.slot}`], 5000);
      else if (e.type === 'cutFailed' && e.player === ME) showReveal([`${e.target.player}:${e.target.slot}`], 5000);
    }
    const has = (f: (e: GameEvent) => boolean) => r.events.some(f);
    switch (stepRef.current) {
      case 1:
        if (has((e) => e.type === 'peekedInitial' && e.player === ME)) go(2);
        break;
      case 2:
        if (has((e) => e.type === 'drew' && e.player === ME)) go(3);
        break;
      case 3:
        if (has((e) => e.type === 'powerStarted' && e.player === ME)) go(4);
        else if (has((e) => e.type === 'kept' && e.player === ME)) go(5);
        break;
      case 4:
        if (has((e) => (e.type === 'peekedOwn' || e.type === 'powerSkipped') && e.player === ME)) go(5);
        break;
      case 5:
        if (has((e) => e.type === 'discarded' && e.player === COACH)) go(6);
        break;
      case 6:
        if (has((e) => e.type === 'cutSucceeded' && e.player === ME)) {
          setCutResult('hit');
          go(7);
        } else if (has((e) => e.type === 'cutFailed' && e.player === ME)) {
          setCutResult('miss');
          go(7);
        }
        break;
    }
    return null;
  };

  // The coach: draw, discard what it drew, skip any power. It waits a moment so you can follow.
  useEffect(() => {
    const s = model.state;
    if (s.phase === 'ended' || s.players[s.current]?.id !== COACH || s.pendingGive) return;
    let a: Action | null = null;
    if (s.pendingPower) a = { type: 'skipPower', player: COACH };
    else if (s.held) a = { type: 'discard', player: COACH };
    else if (s.phase === 'draw') a = { type: 'draw', player: COACH };
    if (!a) return;
    const act = a;
    const t = setTimeout(() => void run(act), 1300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model.seq]);

  const snap: Snapshot = {
    you: ME,
    room: {
      code: 'LEARN',
      hostId: COACH,
      started: true,
      players: [
        { id: ME, name: t('tut.you'), connected: true },
        { id: COACH, name: t('tut.coach'), connected: true },
      ],
      gamesPlayed: 1,
      rules: DEFAULT_RULES,
    },
    view: viewFor(model.state, ME),
    seq: model.seq,
    events: model.events,
    race: null,
  };

  const finish = () => {
    put(LEARNED_KEY, '1');
    onExit();
  };

  const send = (a: ClientAction) => {
    if (!allowed(stepRef.current, a)) {
      setOops(stepRef.current === 0 ? t('tut.pressStart') : t('tut.follow'));
      return;
    }
    const err = run({ ...a, player: ME } as Action);
    if (err) setOops(err);
  };

  const all = steps();
  const info = all[step];
  let title = info.title;
  let text = info.text;
  let next = info.next;
  if (step === 6) {
    text = t('tut.s6.text', { pos: cutSlot.current < 4 ? posName(cutSlot.current) : t('tut.posFallback') });
  } else if (step === 7) {
    title = cutResult === 'hit' ? t('tut.hit.title') : t('tut.miss.title');
    text = cutResult === 'hit' ? t('tut.hit.text') : t('tut.miss.text');
    next = t('tut.next');
  }

  const onNext = () => {
    if (step === all.length - 1) finish();
    else if (step === 0) go(1);
    else go(step + 1);
  };

  const sock = () => ({ emit: () => undefined }) as never;
  const say = (t: string) => setOops(t);

  return (
    <div className="tutorial">
      <div className="coach" role="region" aria-label={t('tut.guide')} aria-live="polite">
        <div className="coach-head">
          <strong>{title}</strong>
          <button type="button" className="btn ghost coach-skip" onClick={finish}>
            {t('tut.skip')}
          </button>
        </div>
        <p>{text}</p>
        {oops && <p className="coach-oops">{oops}</p>}
        {next && (
          <button type="button" className="btn primary" onClick={onNext}>
            {next}
          </button>
        )}
      </div>
      <Table
        snap={snap}
        view={snap.view!}
        batch={batch}
        log={[]}
        reveal={reveal}
        onHideReveal={() => setReveal([])}
        send={send}
        sock={sock}
        onLeave={onExit}
        say={say}
      />
    </div>
  );
}
