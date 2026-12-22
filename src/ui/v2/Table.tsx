// The game screen. You are always at the bottom, the piles are in the middle, the others sit around them.
// Everything shown comes from the PlayerView the server sent; this file adds interaction and animation only.

import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ClientAction, ClientToServerEvents, GameEvent, PlayerView, ServerToClientEvents, SlotRef, SlotView, Snapshot } from '../../shared';
import type { Socket } from 'socket.io-client';
import { cx, posName, type LogLine } from '../util';
import { planDeal, planEvents, slotAnchor, type Anchor } from './anim';
import { avatarUrl, cardName, PCard } from './cards';
import { FeedbackButton } from './Feedback';
import { SoundToggle } from './SoundToggle';
import { ArrowLayer, BurstLayer, FlightLayer, useStage } from './fx';
import { ANGLE, seatLayout, type SeatInfo } from './theme';
import { Rules } from './screens';
import { t, tErr, useLang } from './i18n';
import { LangPicker } from './LangPicker';

type Sock = Socket<ServerToClientEvents, ClientToServerEvents>;
export interface Batch {
  seq: number;
  events: GameEvent[];
  view: PlayerView;
}
interface Props {
  snap: Snapshot;
  view: PlayerView;
  batch: Batch | null;
  log: LogLine[];
  reveal: string[];
  onHideReveal: () => void;
  send: (a: ClientAction) => void;
  sock: () => Sock;
  onLeave: () => void;
  say: (t: string, tone?: 'info' | 'error') => void;
}

const DRAW: Anchor = { kind: 'draw' };
const DISCARD: Anchor = { kind: 'discard' };
const MARK_MS = 4500;
const slotKey = (p: string, i: number) => `${p}:${i}`;
const DOUBLE_TAP_GUARD_MS = 450;

export function Table({ snap, view: v, batch, log, reveal, onHideReveal, send, sock, onLeave, say }: Props) {
  useLang();
  const me = v.players.find((p) => p.id === v.you)!;
  const room = snap.room;
  const isHost = room.hostId === v.you;
  const ended = v.phase === 'ended';
  const inPlay = v.phase !== 'peek' && !ended;
  const myTurn = inPlay && v.current === v.you;
  const nameOf = (id: string) => v.players.find((p) => p.id === id)?.name ?? id;
  const away = (id: string) => room.players.find((p) => p.id === id)?.connected === false;
  const seats = useMemo(() => seatLayout(v.players, v.you), [v.players, v.you]);
  const seatOf = (id: string) => seats.find((s) => s.id === id)!;
  const giving = v.pendingGive?.cutter === v.you;

  const stage = useStage((id) => (id ? (seats.find((s) => s.id === id)?.color ?? '#e8b04a') : '#e8b04a'));

  const [picked, setPicked] = useState<number[]>([]);
  const [swapPicks, setSwapPicks] = useState<SlotRef[]>([]);
  const [cutMode, setCutMode] = useState(false);
  const [confirmHome, setConfirmHome] = useState(false);
  // Slots that something just happened to (peeked at, swapped, wrongly cut) keep a ring for a few seconds,
  // so a player who looked away for a moment can still see which cards were involved.
  const [marks, setMarks] = useState<Record<string, string>>({});
  const markTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [drawer, setDrawer] = useState<'log' | 'rules' | null>(null);
  useEffect(() => {
    if (!drawer) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDrawer(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drawer]);
  const [hold, setHold] = useState<{ card: PlayerView['discardTop'] } | null>(null);
  const prevDiscard = useRef<PlayerView['discardTop']>(v.discardTop);
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const claimTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tapped = useRef(false);

  // ------------------------------------------------------------ animation ---

  // New events: play them. Runs before the browser paints, so the new state is never seen un-animated.
  useLayoutEffect(() => {
    if (!batch) return;
    stage.unpin('claim');
    const next: Record<string, string> = {};
    for (const e of batch.events) {
      const actor = 'player' in e ? e.player : '';
      const color = seats.find((x) => x.id === actor)?.color ?? '#e8b04a';
      if (e.type === 'peekedOwn') next[slotKey(e.player, e.slot)] = color;
      else if (e.type === 'peekedOpponent' || e.type === 'cutFailed') next[slotKey(e.target.player, e.target.slot)] = color;
      else if (e.type === 'swapped') {
        next[slotKey(e.a.player, e.a.slot)] = color;
        next[slotKey(e.b.player, e.b.slot)] = color;
      } else if (e.type === 'cutGave') next[slotKey(e.to.player, e.to.slot)] = color;
    }
    if (markTimer.current) clearTimeout(markTimer.current);
    setMarks(next);
    if (Object.keys(next).length) markTimer.current = setTimeout(() => setMarks({}), MARK_MS);
    const holdMs = stage.play(planEvents(batch.events, { you: v.you, view: batch.view }));
    if (holdMs > 0) {
      setHold({ card: prevDiscard.current });
      if (holdTimer.current) clearTimeout(holdTimer.current);
      holdTimer.current = setTimeout(() => setHold(null), holdMs);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [batch?.seq]);
  useLayoutEffect(() => {
    prevDiscard.current = v.discardTop;
  });

  // A new game: deal the cards out.
  const gameKey = `${room.code}:${room.gamesPlayed}`;
  useLayoutEffect(() => {
    if (v.phase === 'peek' && !v.players.some((p) => p.peeked)) {
      stage.play(planDeal(v.players.map((p) => ({ id: p.id, slots: p.slots.length }))));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gameKey]);

  // While a cutter is choosing which card to hand over, everybody sees a dashed arrow to the cut card.
  const pg = v.pendingGive;
  const pgKey = pg ? `${pg.cutter}:${pg.owner}:${pg.slot}` : '';
  useLayoutEffect(() => {
    if (pg) {
      stage.pin({
        id: 'wait',
        from: { kind: 'seat', player: pg.cutter },
        to: { kind: 'slot', player: pg.owner, slot: pg.slot },
        kind: 'wait',
        actor: pg.cutter,
        label: pg.cutter === v.you ? t('fx.pickGive') : t('fx.choosing'),
        delay: 700,
        dur: 0,
      });
    } else stage.unpin('wait');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pgKey]);

  useEffect(
    () => () => {
      if (holdTimer.current) clearTimeout(holdTimer.current);
      if (claimTimer.current) clearTimeout(claimTimer.current);
    },
    [],
  );

  // ------------------------------------------------------------ selection ---

  useEffect(() => {
    if (me.peeked) setPicked([]);
  }, [me.peeked]);
  useEffect(() => {
    if (!(myTurn && v.phase === 'power')) setSwapPicks([]);
  }, [myTurn, v.phase]);
  useEffect(() => {
    if (!v.cutAvailable) setCutMode(false);
  }, [v.cutAvailable]);

  const startCut = () => {
    if (v.cutAvailable && !giving) setCutMode((c) => !c);
  };
  const keys = useRef({ startCut, send, v, myTurn });
  keys.current = { startCut, send, v, myTurn };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA')) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const k = keys.current;
      if (e.key === 'c' || e.key === 'C') k.startCut();
      else if (e.key === 'Escape') setCutMode(false);
      else if ((e.key === 'd' || e.key === 'D') && k.myTurn && k.v.phase === 'draw') k.send({ type: 'draw' });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  function clickable(pid: string, slot: SlotView): boolean {
    if (ended || slot.kind === 'gap') return false;
    if (giving) return pid === v.you;
    if (v.pendingGive) return false;
    if (cutMode) return true;
    if (v.phase === 'peek') return pid === v.you && !me.peeked;
    if (!myTurn) return false;
    if (v.phase === 'drawn') return pid === v.you;
    if (v.phase === 'power') {
      if (v.pendingPower === 7) return pid === v.you;
      if (v.pendingPower === 8) return pid !== v.you;
      return true;
    }
    return false;
  }
  function selected(pid: string, i: number): boolean {
    if (v.phase === 'peek' && pid === v.you) return picked.includes(i);
    return swapPicks.some((s) => s.player === pid && s.slot === i);
  }

  function act(pid: string, i: number, slot: SlotView) {
    if (!clickable(pid, slot)) return;
    if (giving) return send({ type: 'giveCard', slot: i });
    if (cutMode) {
      // Sent the instant the card is touched. `top` says which discard we were looking at, so being a bit
      // slow can never cost a penalty card: the server just says the pile moved on.
      send({ type: 'cut', target: { player: pid, slot: i }, top: v.discardTop?.id });
      setCutMode(false);
      stage.pin({ id: 'claim', from: { kind: 'seat', player: v.you }, to: slotAnchor({ player: pid, slot: i }), kind: 'claim', actor: v.you, label: t('fx.claim'), delay: 0, dur: 0 });
      if (claimTimer.current) clearTimeout(claimTimer.current);
      claimTimer.current = setTimeout(() => stage.unpin('claim'), 2500);
      return;
    }
    if (v.phase === 'peek') {
      setPicked((p) => (p.includes(i) ? p.filter((x) => x !== i) : p.length < 2 ? [...p, i] : p));
      return;
    }
    if (v.phase === 'drawn') return send({ type: 'keep', slot: i });
    if (v.phase === 'power') {
      if (v.pendingPower === 9) {
        setSwapPicks((s) => {
          if (s.some((x) => x.player === pid && x.slot === i)) return s.filter((x) => !(x.player === pid && x.slot === i));
          return s.length < 2 ? [...s, { player: pid, slot: i }] : s;
        });
      } else send({ type: 'usePower', target: { player: pid, slot: i } });
    }
  }

  // ---------------------------------------------------------------- text ---

  function status(): string {
    if (ended) return t('st.over');
    if (giving) return t('st.giveYou');
    if (v.pendingGive) return t('st.giveOther', { cutter: nameOf(v.pendingGive.cutter), owner: nameOf(v.pendingGive.owner) });
    if (cutMode) return t('st.cutMode', { card: v.discardTop ? cardName(v.discardTop) : t('table.discardWord') });
    if (v.phase === 'peek') {
      if (!me.peeked) return t('st.peekPick');
      return t('st.peekWait', { names: v.players.filter((p) => !p.peeked).map((p) => p.name).join(t('common.and')) });
    }
    const last = v.pabloCaller !== null ? t('st.final', { name: nameOf(v.pabloCaller) }) : '';
    const who = nameOf(v.current);
    if (!myTurn) return `${t('st.playing', { who })}${away(v.current) ? t('st.disconnected', { who }) : ''}${last}`;
    if (v.phase === 'draw') return `${t('st.draw')}${last}`;
    if (v.phase === 'drawn') return `${t('st.drawn')}${last}`;
    if (v.pendingPower === 7) return t('st.p7');
    if (v.pendingPower === 8) return t('st.p8');
    return t('st.p9');
  }

  // -------------------------------------------------------------- pieces ---

  const revealKeys = new Set(reveal);
  const frozen = !!v.pendingGive;

  // Plain render functions, not components: a component defined inside render would be remounted every time.
  function Slot({ pid, i, slot }: { pid: string; i: number; slot: SlotView }) {
    const can = clickable(pid, slot);
    const sel = selected(pid, i);
    const gap = slot.kind === 'gap';
    const anchor: Anchor = { kind: 'slot', player: pid, slot: i };
    const up = slot.kind === 'up' && (ended || revealKeys.has(slotKey(pid, i)));
    const name = nameOf(pid);
    const fire = () => act(pid, i, slot);
    return (
      <button
        ref={stage.reg(anchor)}
        type="button"
        className={cx('slot', gap && 'gap', can && 'can', cutMode && can && 'target', sel && 'sel', marks[slotKey(pid, i)] && 'marked', stage.isHidden(anchor) && 'ghost')}
        style={marks[slotKey(pid, i)] ? { ['--mark' as string]: marks[slotKey(pid, i)] } : undefined}
        disabled={!can}
        aria-pressed={sel}
        aria-label={`${name}, ${posName(i)}${gap ? t('table.empty') : ''}`}
        onPointerDown={() => {
          // Cutting is a race: act on the press itself instead of waiting for the finger to lift.
          if (cutMode && can) {
            tapped.current = true;
            setTimeout(() => (tapped.current = false), DOUBLE_TAP_GUARD_MS);
            fire();
          }
        }}
        onClick={() => {
          if (tapped.current) {
            tapped.current = false;
            return;
          }
          fire();
        }}
      >
        {gap ? <span className="hole" /> : <PCard card={slot.kind === 'up' ? slot.card : null} up={up} />}
      </button>
    );
  }

  function Held({ pid }: { pid: string }) {
    const anchor: Anchor = { kind: 'held', player: pid };
    const mine = pid === v.you;
    const has = mine ? !!v.held : v.someoneHolding && v.current === pid;
    return (
      <span ref={stage.reg(anchor)} className={cx('held', has && 'has', stage.isHidden(anchor) && 'ghost')} aria-label={mine ? (v.held ? t('table.yourDrawn', { card: cardName(v.held) }) : t('table.handEmpty')) : undefined}>
        {has ? <PCard card={mine ? v.held : null} up={mine} /> : <span className="hole" />}
      </span>
    );
  }

  function Seat({ s }: { s: SeatInfo }) {
    const p = v.players.find((x) => x.id === s.id)!;
    const active = inPlay && p.id === v.current;
    const mine = s.pos === 'me';
    const count = p.slots.filter((x) => x.kind !== 'gap').length;
    return (
      <section
        className={cx('seat', `pos-${s.pos}`, active && 'turn', mine && 'mine', frozen && v.pendingGive?.cutter === p.id && 'cutter')}
        style={{ ['--seat' as string]: s.color }}
        aria-label={`${p.name}${mine ? t('common.you') : ''}${active ? t('table.currentTurn') : ''}`}
      >
        <div className="plate">
          <span ref={stage.reg({ kind: 'seat', player: p.id })} className="avatar" aria-hidden="true">
            <img src={avatarUrl(Math.max(0, v.players.findIndex((x) => x.id === p.id)))} alt="" draggable={false} />
          </span>
          <span className="pname">
            {p.name}
            {mine && <em>{t('common.you')}</em>}
          </span>
          <span className="pcount" title={t('table.cardsLeft')}>
            {count}
          </span>
          {v.pabloCaller === p.id && <span className="chip pablo">{t('table.pabloChip')}</span>}
          {away(p.id) && <span className="chip">{t('common.away')}</span>}
          {!mine && Held({ pid: p.id })}
        </div>
        <div className="handrow">
          <div className="hand" style={{ gridTemplateColumns: 'repeat(2, var(--cw))' }}>
            {p.slots.map((slot, i) => (
              <Fragment key={i}>{Slot({ pid: p.id, i, slot })}</Fragment>
            ))}
          </div>
          {mine && Held({ pid: p.id })}
        </div>
      </section>
    );
  }

  const current = seats.find((s) => s.id === v.current);
  const shownDiscard = hold ? hold.card : v.discardTop;
  const cutUsed = !!v.discardTop && !v.cutAvailable && inPlay;
  const ownSeat = seats.find((s) => s.pos === 'me')!;
  const others = seats.filter((s) => s.pos !== 'me');

  return (
    <main className={cx('felt', cutMode && 'cutting', giving && 'giving')} data-players={v.players.length}>
      <header className="bar">
        <button type="button" className="btn ghost homebtn" onClick={() => setConfirmHome(true)} aria-label={t('table.homeAria')}>
          {t('table.home')}
        </button>
        <h1 className="wordmark small">Pablo</h1>
        <span className="beta">{t('common.beta')}</span>
        <span className="roomtag">
          <span className="rl">{t('table.room')} </span>
          <b>{room.code}</b>
        </span>
        <span className="grow" />
        <SoundToggle />
        <button type="button" className="btn ghost" onClick={() => setDrawer(drawer === 'log' ? null : 'log')} aria-expanded={drawer === 'log'}>
          {t('table.log')}
        </button>
        <button type="button" className="btn ghost" onClick={() => setDrawer(drawer === 'rules' ? null : 'rules')} aria-expanded={drawer === 'rules'}>
          {t('table.rules')}
        </button>
      </header>

      <div className="board">
        {others.map((s) => (
          <Fragment key={s.id}>{Seat({ s })}</Fragment>
        ))}

        <div className="core" aria-label={t('table.table')}>
          {!ended && inPlay && current && (
            <span className="compass" style={{ transform: `rotate(${ANGLE[current.pos]}deg)`, color: current.color }} aria-hidden="true">
              <i />
            </span>
          )}
          <div className="pile drawpile">
            <button
              ref={stage.reg(DRAW)}
              type="button"
              className="stack can-draw"
              disabled={!(myTurn && v.phase === 'draw' && !cutMode && !frozen)}
              onClick={() => send({ type: 'draw' })}
              aria-label={t('table.drawAria', { n: v.drawCount })}
            >
              <PCard card={null} up={false} />
            </button>
            <span className="plabel">
              {t('table.drawPile')} <b>{v.drawCount}</b>
            </span>
          </div>
          <div className={cx('pile discardpile', v.cutAvailable && 'open', cutUsed && 'used')}>
            <span ref={stage.reg(DISCARD)} className="stack">
              {shownDiscard ? <PCard card={shownDiscard} up /> : <span className="hole" aria-label={t('table.discardEmpty')} />}
            </span>
            <span className="plabel">
              {t('table.discard')} <b>{v.discardCount}</b>
              {cutUsed && <em className="used">{t('table.alreadyCut')}</em>}
            </span>
          </div>
        </div>

        <div className="dock">
          <p className="status" aria-live="polite">
            {status()}
          </p>
          <div className="controls">
            {v.phase === 'peek' && !me.peeked && (
              <button type="button" className="btn primary" disabled={picked.length !== 2} onClick={() => send({ type: 'peekInitial', slots: [picked[0], picked[1]] })}>
                {t('btn.memorize')}
              </button>
            )}
            {myTurn && v.phase === 'draw' && !cutMode && !frozen && (
              <>
                <button type="button" className="btn primary" onClick={() => send({ type: 'draw' })}>
                  {t('btn.draw')}
                </button>
                <button type="button" className="btn seal" disabled={v.pabloCaller !== null} onClick={() => send({ type: 'callPablo' })}>
                  {v.pabloCaller === null ? t('btn.pablo') : t('btn.pabloCalled')}
                </button>
              </>
            )}
            {myTurn && v.phase === 'drawn' && !cutMode && !frozen && (
              <button type="button" className="btn primary" onClick={() => send({ type: 'discard' })}>
                {t('btn.discard')}
              </button>
            )}
            {myTurn && v.phase === 'power' && !cutMode && !frozen && (
              <>
                {v.pendingPower === 9 && (
                  <button type="button" className="btn primary" disabled={swapPicks.length !== 2} onClick={() => send({ type: 'usePower', target: swapPicks[0], second: swapPicks[1] })}>
                    {t('btn.swap2')}
                  </button>
                )}
                <button type="button" className="btn" onClick={() => send({ type: 'skipPower' })}>
                  {t('btn.skip')}
                </button>
              </>
            )}
            {cutMode && (
              <button type="button" className="btn" onClick={() => setCutMode(false)}>
                {t('btn.cancelCut')}
              </button>
            )}
            {v.cutAvailable && !cutMode && !giving && (
              <button type="button" className="btn cut" onClick={startCut} title={t('btn.cutTitle')}>
                {t('btn.cut')}
              </button>
            )}
            {reveal.length > 0 && (
              <button type="button" className="btn" onClick={onHideReveal}>
                {t('btn.hide')}
              </button>
            )}
          </div>
        </div>

        {Seat({ s: ownSeat })}
      </div>

      {confirmHome && (
        <div className="veil" role="dialog" aria-modal="true" aria-label={t('leave.aria')}>
          <div className="result confirm">
            <h2 className="why">{ended ? t('leave.room?') : t('leave.match?')}</h2>
            {!ended && (
              <p className="hint">
                {isHost ? t('leave.hostHint') : t('leave.guestHint')}
              </p>
            )}
            <div className="controls">
              {isHost && (
                <button
                  type="button"
                  className="btn primary"
                  onClick={() => sock().emit('endMatch', (r) => (r.ok ? setConfirmHome(false) : say(r.error)))}
                >
                  {t('leave.endAll')}
                </button>
              )}
              <button type="button" className="btn" onClick={onLeave}>
                {t('leave.toHome')}
              </button>
              <button type="button" className="btn ghost" onClick={() => setConfirmHome(false)}>
                {t('leave.keep')}
              </button>
            </div>
          </div>
        </div>
      )}
      {drawer && <div className="drawer-scrim" onClick={() => setDrawer(null)} aria-hidden="true" />}
      {drawer === 'log' && (
        <aside className="drawer" aria-label={t('log.title')}>
          <button type="button" className="btn ghost drawer-close" onClick={() => setDrawer(null)} aria-label={t('common.close')}>
            {t('common.close')}
          </button>
          <h2>{t('log.title')}</h2>
          <ol className="log">
            {log.length === 0 && <li className="muted">{t('log.empty')}</li>}
            {log.map((l, i) => (
              <li key={i} className={cx(l.turn && 'turnline')}>
                {l.text}
              </li>
            ))}
          </ol>
        </aside>
      )}
      {drawer === 'rules' && (
        <aside className="drawer" aria-label={t('rules.title')}>
          <button type="button" className="btn ghost drawer-close" onClick={() => setDrawer(null)} aria-label={t('common.close')}>
            {t('common.close')}
          </button>
          <h2>{t('rules.title')}</h2>
          <Rules limit={v.pabloMaxScore} />
          <LangPicker className="langpick block" />
          <FeedbackButton className="btn feedbackbtn" room={room.code} name={nameOf(v.you)} />
        </aside>
      )}

      {ended && v.result && <Result view={v} isHost={isHost} hostName={nameOf(room.hostId)} sock={sock} onLeave={onLeave} say={say} />}

      <FlightLayer items={stage.flights} />
      <ArrowLayer items={stage.arrows} />
      <BurstLayer items={stage.bursts} />
    </main>
  );
}

// -------------------------------------------------------------- result ---

function Result({
  view: v,
  isHost,
  hostName,
  sock,
  onLeave,
  say,
}: {
  view: PlayerView;
  isHost: boolean;
  hostName: string;
  sock: () => Sock;
  onLeave: () => void;
  say: (t: string, tone?: 'info' | 'error') => void;
}) {
  const r = v.result!;
  const nm = (id: string) => v.players.find((p) => p.id === id)?.name ?? id;
  useLang();
  const why =
    r.reason === 'emptyDeck' ? t('res.emptyDeck', { name: nm(r.emptyDeckPlayer!) }) : r.reason === 'pablo' ? t('res.pablo', { name: nm(r.pabloCaller!) }) : t('res.both');
  const rows = [...v.players].sort((a, b) => r.scores[a.id] - r.scores[b.id]);
  const lowest = rows.length ? r.scores[rows[0].id] : 0;
  return (
    <div className="veil">
      <section className="result" aria-label={t('res.aria')}>
        <p className="why">{why}</p>
        {r.winners.length === 0 && (
          <p className="nowinner">
            {t('res.nobody', { limit: r.pabloLimit ?? 0, low: lowest })}
          </p>
        )}
        <ul className="scores">
          {rows.map((p) => {
            const win = r.winners.includes(p.id);
            return (
              <li key={p.id} className={cx(win && 'win')}>
                <span className="who">
                  {p.name}
                  {win && <b className="chip pablo">{t('res.winner')}</b>}
                </span>
                <span className="mini-hand">{(r.hands[p.id] ?? []).map((c, i) => (c ? <PCard key={i} card={c} up /> : <span key={i} className="hole" />))}</span>
                <span className="pts">{r.scores[p.id]}</span>
              </li>
            );
          })}
        </ul>
        <div className="row">
          {isHost ? (
            <button type="button" className="btn primary big" onClick={() => sock().emit('rematch', (res) => (res.ok ? undefined : say(res.error)))}>
              {t('res.next')}
            </button>
          ) : (
            <p className="hint">{t('res.waitNext', { host: hostName })}</p>
          )}
          <button type="button" className="btn" onClick={onLeave}>
            {t('res.leave')}
          </button>
        </div>
      </section>
    </div>
  );
}
