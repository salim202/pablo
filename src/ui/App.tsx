// Hot-seat PABLO table. One screen, 2-4 players, everything goes through the shared rules engine.
// Privacy model: every card is shown face-down at all times. A peek (opening, 7, 8, wrong cut)
// opens a private "reveal" sheet for the player who earned it, built from viewFor(), which the
// player dismisses before the device moves on.

import { useEffect, useRef, useState } from 'react';
import {
  applyAction,
  createGame,
  nextGame,
  viewFor,
  type Action,
  type Card,
  type GameEvent,
  type GameState,
  type SlotRef,
} from '../shared';
import { CardBack, CardFace, cardName } from './cards';
import { cx, describe, posName, type LogLine } from './util';

type Mode = { kind: 'idle' } | { kind: 'cut'; cutter: string; target: SlotRef | null };

type Overlay =
  | null
  | { kind: 'handoff'; who: string; opening: boolean }
  | { kind: 'reveal'; viewer: string; slots: SlotRef[]; title: string; after: Overlay }
  | { kind: 'cutWho' };

interface Notice {
  id: number;
  text: string;
  tone: 'info' | 'error';
}



function nextOverlay(prev: GameState, next: GameState, handoffOn: boolean): Overlay {
  if (next.phase === 'ended') return null;
  if (next.phase === 'peek') {
    const p = next.players.find((q) => !q.peeked)!;
    return { kind: 'handoff', who: p.id, opening: true };
  }
  const turnChanged = prev.phase === 'peek' || next.current !== prev.current;
  if (turnChanged && (handoffOn || prev.phase === 'peek')) {
    return { kind: 'handoff', who: next.players[next.current].id, opening: false };
  }
  return null;
}

// ---------------------------------------------------------------- setup ---

function Setup({ onStart }: { onStart: (names: string[], wrongCutPublic: boolean) => void }) {
  const [n, setN] = useState(2);
  const [names, setNames] = useState(['Ana', 'Ben', 'Cleo', 'Dev']);
  const [wrongCutPublic, setWrongCutPublic] = useState(false);
  return (
    <div className="setup">
      <h1 className="wordmark">PABLO</h1>
      <p className="lede">Hot-seat table for playtesting the rules. Everyone shares this screen.</p>

      <fieldset>
        <legend>Players</legend>
        <div className="seg" role="group" aria-label="Number of players">
          {[2, 3, 4].map((k) => (
            <button key={k} type="button" className={cx('btn', n === k && 'primary')} onClick={() => setN(k)} aria-pressed={n === k}>
              {k}
            </button>
          ))}
        </div>
        <div className="names">
          {names.slice(0, n).map((name, i) => (
            <label key={i} htmlFor={`name-${i}`}>
              <span>Seat {i + 1}</span>
              <input
                id={`name-${i}`}
                value={name}
                maxLength={14}
                onChange={(e) => setNames((xs) => xs.map((x, j) => (j === i ? e.target.value : x)))}
              />
            </label>
          ))}
        </div>
        <p className="hint">Turns go in seat order, counter-clockwise. The starting player is picked at random.</p>
      </fieldset>

      <label className="check" htmlFor="wrongcut">
        <input id="wrongcut" type="checkbox" checked={wrongCutPublic} onChange={(e) => setWrongCutPublic(e.target.checked)} />
        <span>After a wrong cut, show the flipped card to everyone (default: only the cutter sees it)</span>
      </label>

      <button
        type="button"
        className="btn primary big"
        onClick={() => onStart(names.slice(0, n).map((s, i) => s.trim() || `Player ${i + 1}`), wrongCutPublic)}
      >
        Deal the cards
      </button>
    </div>
  );
}

// ------------------------------------------------------------------ app ---

export function App() {
  const [game, setGame] = useState<GameState | null>(null);
  const [log, setLog] = useState<LogLine[]>([]);
  const [mode, setMode] = useState<Mode>({ kind: 'idle' });
  const [overlay, setOverlay] = useState<Overlay>(null);
  const [picked, setPicked] = useState<number[]>([]);
  const [swapPicks, setSwapPicks] = useState<SlotRef[]>([]);
  const [look, setLook] = useState(false);
  const [handoff, setHandoff] = useState(false);
  const [god, setGod] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [quitAsk, setQuitAsk] = useState(false);
  const noticeId = useRef(0);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 4200);
    return () => clearTimeout(t);
  }, [notice]);

  const say = (text: string, tone: Notice['tone'] = 'info') => setNotice({ id: ++noticeId.current, text, tone });

  function begin(g: GameState) {
    setGame(g);
    setLog([]);
    setMode({ kind: 'idle' });
    setPicked([]);
    setSwapPicks([]);
    setLook(false);
    setQuitAsk(false);
    setOverlay({ kind: 'handoff', who: g.players[0].id, opening: true });
  }

  if (!game) {
    return (
      <div className="app">
        <Setup
          onStart={(names, wrongCutRevealedToAll) =>
            begin(
              createGame(
                names.map((name, i) => ({ id: `p${i + 1}`, name })),
                { rules: { wrongCutRevealedToAll } },
              ),
            )
          }
        />
      </div>
    );
  }

  const nameOf = (id: string) => game.players.find((p) => p.id === id)!.name;
  const cur = game.players[game.current];
  const opener = game.phase === 'peek' ? (game.players.find((p) => !p.peeked) ?? null) : null;
  const view = viewFor(game, cur.id);
  const ended = game.phase === 'ended';

  // ---- run an action through the engine and decide what the screen shows next
  function run(action: Action): boolean {
    const g = game!;
    const r = applyAction(g, action);
    if (!r.ok) {
      say(r.error.message, 'error');
      return false;
    }
    const nm = (id: string) => r.state.players.find((p) => p.id === id)!.name;
    const lines: LogLine[] = [];
    for (const e of r.events) {
      const l = describe(e, nm);
      if (l) lines.push(l);
    }

    let reveal: { slots: SlotRef[]; title: string } | null = null;
    const actor = nm(action.player);
    if (action.type === 'peekInitial') {
      reveal = {
        slots: action.slots.map((slot) => ({ player: action.player, slot })),
        title: `${actor}, here are your two cards`,
      };
    } else if (action.type === 'usePower' && action.target && (g.pendingPower === 7 || g.pendingPower === 8)) {
      reveal = {
        slots: [action.target],
        title:
          g.pendingPower === 7
            ? `${actor}, here is your card`
            : `${actor}, here is ${nm(action.target.player)}'s card`,
      };
    } else if (action.type === 'cut') {
      const ok = r.events.find((e) => e.type === 'cutSucceeded');
      if (ok && ok.type === 'cutSucceeded') say(`Cut. ${cardName(ok.card)} matched the discard.`);
      if (r.events.some((e) => e.type === 'cutFailed')) {
        reveal = { slots: [action.target], title: `${actor} guessed wrong` };
      }
    }

    const after = nextOverlay(g, r.state, handoff);
    setGame(r.state);
    setLog((old) => [...[...lines].reverse(), ...old].slice(0, 80));
    setMode({ kind: 'idle' });
    setPicked([]);
    setSwapPicks([]);
    setLook(false);
    setQuitAsk(false);
    setOverlay(reveal ? { kind: 'reveal', viewer: action.player, slots: reveal.slots, title: reveal.title, after } : after);
    return true;
  }

  // ---- what can be clicked right now
  function clickable(pid: string, i: number): boolean {
    if (overlay || ended) return false;
    const card = game!.players.find((p) => p.id === pid)!.slots[i];
    if (mode.kind === 'cut') {
      if (!mode.target) return card !== null;
      return pid === mode.cutter && card !== null;
    }
    if (game!.phase === 'peek') return !!opener && pid === opener.id;
    if (game!.phase === 'drawn') return pid === cur.id; // gaps allowed: a kept card may fill one
    if (game!.phase === 'power') {
      if (card === null) return false;
      if (game!.pendingPower === 7) return pid === cur.id;
      if (game!.pendingPower === 8) return pid !== cur.id;
      return true;
    }
    return false;
  }

  function isSelected(pid: string, i: number): boolean {
    if (mode.kind === 'cut' && mode.target) return mode.target.player === pid && mode.target.slot === i;
    if (opener && pid === opener.id && picked.includes(i)) return true;
    return swapPicks.some((s) => s.player === pid && s.slot === i);
  }

  function onSlot(pid: string, i: number) {
    if (!clickable(pid, i)) return;
    if (mode.kind === 'cut') {
      if (!mode.target) {
        if (pid === mode.cutter) run({ type: 'cut', player: mode.cutter, target: { player: pid, slot: i } });
        else setMode({ ...mode, target: { player: pid, slot: i } });
      } else {
        run({ type: 'cut', player: mode.cutter, target: mode.target, give: i });
      }
      return;
    }
    if (game!.phase === 'peek') {
      setPicked((p) => (p.includes(i) ? p.filter((x) => x !== i) : p.length < 2 ? [...p, i] : p));
      return;
    }
    if (game!.phase === 'drawn') {
      run({ type: 'keep', player: cur.id, slot: i });
      return;
    }
    if (game!.phase === 'power') {
      if (game!.pendingPower === 9) {
        setSwapPicks((s) => {
          const has = s.some((x) => x.player === pid && x.slot === i);
          if (has) return s.filter((x) => !(x.player === pid && x.slot === i));
          return s.length < 2 ? [...s, { player: pid, slot: i }] : s;
        });
      } else {
        run({ type: 'usePower', player: cur.id, target: { player: pid, slot: i } });
      }
    }
  }

  // ---- status sentence
  function statusText(): string {
    if (ended) return 'Game over';
    if (mode.kind === 'cut') {
      const top = view.discardTop ? cardName(view.discardTop) : '';
      return mode.target
        ? `${nameOf(mode.cutter)}: now pick one of your own cards to hand over if you're right`
        : `${nameOf(mode.cutter)}: pick the card you think matches the ${top}`;
    }
    if (game!.phase === 'peek') {
      return opener ? `${opener.name}: pick two of your cards to memorize` : '';
    }
    const who = cur.name;
    const last = game!.pabloCaller !== null ? ` Final round: ${nameOf(game!.players[game!.pabloCaller].id)} called Pablo.` : '';
    if (game!.phase === 'draw') return `${who}, draw a card.${last}`;
    if (game!.phase === 'drawn') return `${who}, click one of your cards to swap the drawn card in, or discard it.${last}`;
    if (game!.pendingPower === 7) return `${who}: 7. Peek at one of your own cards, or skip.`;
    if (game!.pendingPower === 8) return `${who}: 8. Peek at an opponent's card, or skip.`;
    return `${who}: 9. Pick any two cards to swap blind, or skip.`;
  }

  const topCard = view.discardTop;
  const showHeld = look || god;

  return (
    <div className="app">
      <header className="bar">
        <h1 className="wordmark small">PABLO</h1>
        <div className="toggles">
          <label className="check" htmlFor="t-handoff">
            <input id="t-handoff" type="checkbox" checked={handoff} onChange={(e) => setHandoff(e.target.checked)} />
            <span>Pass-the-device screen each turn</span>
          </label>
          <label className="check" htmlFor="t-god">
            <input id="t-god" type="checkbox" checked={god} onChange={(e) => setGod(e.target.checked)} />
            <span>God view (shows every card, for testing)</span>
          </label>
          {quitAsk ? (
            <span className="quit">
              Leave this game?
              <button type="button" className="btn" onClick={() => { setGame(null); setOverlay(null); }}>
                Leave
              </button>
              <button type="button" className="btn" onClick={() => setQuitAsk(false)}>
                Keep playing
              </button>
            </span>
          ) : (
            <button type="button" className="btn" onClick={() => setQuitAsk(true)}>
              New game
            </button>
          )}
        </div>
      </header>

      <p className="status" aria-live="polite">
        {statusText()}
      </p>
      <div className="noticebar">
        {notice && (
          <p className={cx('notice', notice.tone)} role="status" key={notice.id}>
            {notice.text}
          </p>
        )}
      </div>

      {!ended && (
        <section className="table" aria-label="Table">
          <div className="piles">
            <div className="pile">
              <button
                type="button"
                className="slot can-draw"
                disabled={!(game.phase === 'draw' && !overlay && mode.kind === 'idle')}
                onClick={() => run({ type: 'draw', player: cur.id })}
                aria-label={`Draw pile, ${view.drawCount} cards. Draw a card`}
              >
                <CardBack />
              </button>
              <span className="plabel">
                Draw pile <b>{view.drawCount}</b>
              </span>
            </div>
            <div className="pile">
              {topCard ? <CardFace card={topCard} /> : <span className="hole" aria-label="Discard pile is empty" />}
              <span className="plabel">
                Discard <b>{view.discardCount}</b>
                {topCard && !game.cutOpen ? <em className="used"> already cut</em> : null}
              </span>
            </div>
            <div className="pile">
              {game.phase === 'drawn' && game.held ? (
                showHeld ? <CardFace card={game.held} /> : <CardBack />
              ) : (
                <span className="hole" aria-label="No card in hand" />
              )}
              <span className="plabel">In hand</span>
            </div>
          </div>

          <div className="controls">
            {game.phase === 'peek' && opener && !overlay && (
              <button type="button" className="btn primary" disabled={picked.length !== 2} onClick={() => run({ type: 'peekInitial', player: opener.id, slots: [picked[0], picked[1]] })}>
                Peek at these 2 cards
              </button>
            )}
            {game.phase === 'draw' && mode.kind === 'idle' && (
              <>
                <button type="button" className="btn primary" disabled={!!overlay} onClick={() => run({ type: 'draw', player: cur.id })}>
                  Draw card
                </button>
                <button type="button" className="btn seal" disabled={!!overlay || game.pabloCaller !== null} onClick={() => run({ type: 'callPablo', player: cur.id })}>
                  {game.pabloCaller === null ? 'Call PABLO' : 'Pablo called'}
                </button>
              </>
            )}
            {game.phase === 'drawn' && mode.kind === 'idle' && (
              <>
                <button type="button" className="btn" disabled={!!overlay} onClick={() => setLook((l) => !l)}>
                  {look ? 'Hide my card' : 'Look at my card'}
                </button>
                <button type="button" className="btn primary" disabled={!!overlay} onClick={() => run({ type: 'discard', player: cur.id })}>
                  Discard it
                </button>
              </>
            )}
            {game.phase === 'power' && mode.kind === 'idle' && (
              <>
                {game.pendingPower === 9 && (
                  <button
                    type="button"
                    className="btn primary"
                    disabled={swapPicks.length !== 2 || !!overlay}
                    onClick={() => run({ type: 'usePower', player: cur.id, target: swapPicks[0], second: swapPicks[1] })}
                  >
                    Swap these 2 cards
                  </button>
                )}
                <button type="button" className="btn" disabled={!!overlay} onClick={() => run({ type: 'skipPower', player: cur.id })}>
                  Skip power
                </button>
              </>
            )}
            {mode.kind === 'cut' && (
              <button type="button" className="btn" onClick={() => setMode({ kind: 'idle' })}>
                Cancel cut
              </button>
            )}
            {view.cutAvailable && mode.kind === 'idle' && game.phase !== 'peek' && (
              <button type="button" className="btn cut" disabled={!!overlay} onClick={() => setOverlay({ kind: 'cutWho' })}>
                Cut
              </button>
            )}
          </div>
        </section>
      )}

      {ended && game.result && <Result game={game} onNext={() => begin(nextGame(game))} />}

      <section className="players" aria-label="Players">
        {game.players.map((p, pi) => {
          const n = p.slots.filter(Boolean).length;
          const active = !ended && game.phase !== 'peek' && pi === game.current;
          return (
            <div key={p.id} className={cx('player', active && 'turn')} aria-label={`${p.name}${active ? ', current turn' : ''}`}>
              <div className="phead">
                <h2>{p.name}</h2>
                {active && <span className="tag turn">turn</span>}
                {game.pabloCaller === pi && <span className="tag pablo">called Pablo</span>}
              </div>
              <div className="hand">
                {p.slots.map((card, i) => {
                  const can = clickable(p.id, i);
                  const sel = isSelected(p.id, i);
                  const label = `${p.name}, ${posName(i)}${card ? '' : ', empty'}`;
                  return (
                    <button
                      key={i}
                      type="button"
                      className={cx('slot', !card && 'gap', can && 'can', sel && 'sel')}
                      disabled={!can}
                      aria-pressed={sel}
                      aria-label={label}
                      onClick={() => onSlot(p.id, i)}
                    >
                      {!card ? <span className="hole" /> : ended ? <CardFace card={card} /> : <CardBack hint={god ? card : null} />}
                    </button>
                  );
                })}
              </div>
              <p className="count">
                {n} {n === 1 ? 'card' : 'cards'}
              </p>
            </div>
          );
        })}
      </section>

      <section className="logbox" aria-label="Play log">
        <h2>Play log</h2>
        <ol className="log">
          {log.length === 0 && <li className="muted">Nothing has happened yet.</li>}
          {log.map((l, i) => (
            <li key={i} className={cx(l.turn && 'turnline')}>
              {l.text}
            </li>
          ))}
        </ol>
      </section>

      <details className="rules">
        <summary>Rules at a glance</summary>
        <ul>
          <li>Each turn: draw a card, then swap it into one of your cards (the old card is discarded) or discard it.</li>
          <li>Discard the card you just drew and it is a 7 (peek at yours), 8 (peek at an opponent's) or 9 (swap any two cards blind). Optional.</li>
          <li>Cut: when the top discard is open, anyone may pick a card they think has the same rank. Right: it is discarded (an opponent's card is replaced by one of yours). Wrong: you see it and take a penalty card. One cut per discard.</li>
          <li>Call PABLO at the start of your turn. Everyone else gets one more turn, then the lowest total wins, but only with {game.rules.pabloMaxScore ?? 'any'} points or fewer (otherwise nobody wins). Emptying your deck ends the game at once.</li>
          <li>Scores: Ace 1, 2 to 10 face value, J Q K 10, King of Diamonds -2, Joker -1. Gaps count 0. Ties all win.</li>
        </ul>
      </details>

      {overlay?.kind === 'handoff' && (
        <div className="overlay cover" role="dialog" aria-modal="true" aria-labelledby="ho-title">
          <div className="sheet">
            <h2 id="ho-title">Pass the device to {nameOf(overlay.who)}</h2>
            {overlay.opening && <p>You will memorize two of your four cards. Everyone else, look away.</p>}
            <button type="button" className="btn primary big" autoFocus onClick={() => setOverlay(null)}>
              I'm {nameOf(overlay.who)}
            </button>
          </div>
        </div>
      )}

      {overlay?.kind === 'reveal' && (
        <RevealSheet game={game} overlay={overlay} onDone={() => setOverlay(overlay.after)} />
      )}

      {overlay?.kind === 'cutWho' && (
        <div className="overlay" role="dialog" aria-modal="true" aria-labelledby="cw-title">
          <div className="sheet">
            <h2 id="cw-title">Who is cutting?</h2>
            <p>
              The top discard is <b>{topCard ? cardName(topCard) : ''}</b>. The cutter then picks any card they think has the same rank.
            </p>
            <div className="choices">
              {game.players.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className="btn primary"
                  onClick={() => {
                    setMode({ kind: 'cut', cutter: p.id, target: null });
                    setOverlay(null);
                  }}
                >
                  {p.name}
                </button>
              ))}
            </div>
            <button type="button" className="btn" onClick={() => setOverlay(null)}>
              Never mind
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------- private reveal ---

function RevealSheet({
  game,
  overlay,
  onDone,
}: {
  game: GameState;
  overlay: Extract<Overlay, { kind: 'reveal' }>;
  onDone: () => void;
}) {
  const v = viewFor(game, overlay.viewer); // only what this player is allowed to know
  const owners = [...new Set(overlay.slots.map((s) => s.player))];
  return (
    <div className="overlay cover" role="dialog" aria-modal="true" aria-labelledby="rv-title">
      <div className="sheet wide">
        <h2 id="rv-title">{overlay.title}</h2>
        <div className="minis">
          {owners.map((id) => {
            const pv = v.players.find((p) => p.id === id)!;
            return (
              <div key={id} className="mini">
                <h3>{pv.name}</h3>
                <div className="hand">
                  {pv.slots.map((s, i) => {
                    const shown = overlay.slots.some((x) => x.player === id && x.slot === i);
                    if (s.kind === 'gap') return <span key={i} className="hole" />;
                    if (shown && s.kind === 'up') return <CardFace key={i} card={s.card} />;
                    return <CardBack key={i} />;
                  })}
                </div>
              </div>
            );
          })}
        </div>
        <p className="muted">Remember it. After you hide it, it goes back face-down.</p>
        <button type="button" className="btn primary big" autoFocus onClick={onDone}>
          Hide cards
        </button>
      </div>
    </div>
  );
}

// --------------------------------------------------------------- result ---

function Result({ game, onNext }: { game: GameState; onNext: () => void }) {
  const r = game.result!;
  const nm = (id: string) => game.players.find((p) => p.id === id)!.name;
  const why =
    r.reason === 'emptyDeck'
      ? `${nm(r.emptyDeckPlayer!)} emptied their deck.`
      : r.reason === 'pablo'
        ? `${nm(r.pabloCaller!)} called Pablo and the final round is over.`
        : 'Both piles ran out.';
  const rows = [...game.players].sort((a, b) => r.scores[a.id] - r.scores[b.id]);
  const lowest = Math.min(...Object.values(r.scores));
  const next = game.players[(game.firstPlayer + 1) % game.players.length];
  return (
    <section className="result" aria-label="Result">
      <p className="why">{why}</p>
      {r.winners.length === 0 && (
        <p className="why nowinner">
          Nobody wins this round. The lowest total ({lowest}) is above the Pablo limit of {r.pabloLimit}.
        </p>
      )}
      <ul className="scores">
        {rows.map((p) => {
          const win = r.winners.includes(p.id);
          return (
            <li key={p.id} className={cx(win && 'win')}>
              <span className="who">
                {p.name}
                {win && <b className="tag pablo">winner</b>}
              </span>
              <span className="mini-hand">
                {(r.hands[p.id] as (Card | null)[]).map((c, i) => (c ? <CardFace key={i} card={c} /> : <span key={i} className="hole" />))}
              </span>
              <span className="pts">{r.scores[p.id]}</span>
            </li>
          );
        })}
      </ul>
      <button type="button" className="btn primary big" onClick={onNext}>
        Next game ({next.name} starts)
      </button>
    </section>
  );
}
