// Home, lobby and the rules text.
import { useState } from 'react';
import type { ClientToServerEvents, ServerToClientEvents, Snapshot } from '../../shared';
import type { Socket } from 'socket.io-client';
import { cx } from '../util';
import { artUrl, PCard } from './cards';
import { FeedbackButton } from './Feedback';
import { LangPicker } from './LangPicker';
import { rich, t, useLang } from './i18n';
import { inviteBase, normalizeServer } from './config';
import { PLAYER_COLORS } from './theme';

type Sock = Socket<ServerToClientEvents, ClientToServerEvents>;
type Say = (t: string, tone?: 'info' | 'error') => void;

const NAME_KEY = 'pablo.name';
export function store(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}
export function put(key: string, value: string | null): void {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    /* blocked storage: the page still works, it just can not resume after a refresh */
  }
}
export { NAME_KEY };

const FAN = [
  { rank: 'K', suit: 'D', id: 1 },
  { rank: '7', suit: 'H', id: 2 },
  { rank: 'JOKER', suit: null, id: 3 },
  { rank: 'Q', suit: 'S', id: 4 },
  { rank: '9', suit: 'C', id: 5 },
] as const;

export function Rules({ limit }: { limit: number | null }) {
  useLang();
  return (
    <ul className="rulelist">
      <li>{t('rules.turn')}</li>
      <li>{t('rules.powers')}</li>
      <li>{rich(t('rules.cut'))}</li>
      <li>{t('rules.pablo', { tail: limit === null ? t('rules.tailNone') : t('rules.tailLimit', { n: limit }) })}</li>
      <li>{t('rules.scores')}</li>
    </ul>
  );
}

export function Home({
  onCreate,
  onJoin,
  enabled,
  server,
  onChangeServer,
  onLearn,
}: {
  onLearn?: () => void;
  onCreate: (n: string) => void;
  onJoin: (c: string, n: string) => void;
  enabled: boolean;
  server?: string | null;
  onChangeServer?: () => void;
}) {
  const [name, setName] = useState(() => store(NAME_KEY) ?? '');
  const [code, setCode] = useState(() => {
    try {
      return (new URLSearchParams(window.location.search).get('room') ?? '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
    } catch {
      return '';
    }
  });
  const trimmed = name.trim();
  useLang();
  return (
    <div className="home">
      <LangPicker className="langpick atcorner" />
      <div className="fan" aria-hidden="true">
        {FAN.map((c, i) => (
          <span key={c.id} className="fancard" style={{ ['--i' as string]: i - 2 }}>
            <PCard card={c as never} up />
          </span>
        ))}
      </div>
      <h1 className="wordmark logo">
        <img src={artUrl('wordmark')} alt="Pablo" draggable={false} />
        <span className="beta big">{t('common.beta')}</span>
      </h1>
      <p className="lede">{t('home.lede')}</p>
      {onLearn && (
        <button type="button" className={cx('btn learnbtn', store('pablo.learned') ? '' : 'primary')} onClick={onLearn}>
          {t('home.learn')}
        </button>
      )}
      <p className="muted betanote">{t('home.betaNote')}</p>
      <FeedbackButton className="btn feedbackbtn" name={name} />

      <label className="field" htmlFor="your-name">
        <span>{t('home.name')}</span>
        <input id="your-name" value={name} maxLength={14} autoComplete="nickname" onChange={(e) => setName(e.target.value)} />
      </label>

      <div className="homegrid">
        <fieldset>
          <legend>{t('home.startRoom')}</legend>
          <p className="hint">{t('home.startHint')}</p>
          <button type="button" className="btn primary big" disabled={!enabled || !trimmed} onClick={() => onCreate(trimmed)}>
            {t('home.create')}
          </button>
        </fieldset>
        <fieldset>
          <legend>{t('home.joinRoom')}</legend>
          <label className="field" htmlFor="room-code">
            <span>{t('home.code')}</span>
            <input
              id="room-code"
              className="codeinput"
              value={code}
              maxLength={4}
              autoCapitalize="characters"
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z]/g, ''))}
            />
          </label>
          <button type="button" className="btn primary big" disabled={!enabled || !trimmed || code.length !== 4} onClick={() => onJoin(code, trimmed)}>
            {t('home.join')}
          </button>
        </fieldset>
      </div>
      {!trimmed && <p className="hint">{t('home.typeName')}</p>}
      {server && (
        <p className="serverline">
          <span className={cx('dot', enabled && 'on')} aria-hidden="true" />
          <span>{server.replace(/^https?:\/\//, '')}</span>
          <button type="button" className="btn ghost" onClick={onChangeServer}>
            {t('home.changeServer')}
          </button>
        </p>
      )}
      {server && (
        <a className="hint" href="./pablo.html">
          {t('home.onePhone')}
        </a>
      )}
    </div>
  );
}

const LIMITS = [1, 2, 3, 4, 5, 6, 8, 10];

export function Lobby({ snap, sock, onLeave, say }: { snap: Snapshot; sock: () => Sock; onLeave: () => void; say: Say }) {
  const { room, you } = snap;
  const isHost = room.hostId === you;
  const link = `${inviteBase()}/?room=${room.code}`;
  const allHere = room.players.every((p) => p.connected);
  const canStart = isHost && room.players.length >= 2 && allHere;
  const host = room.players.find((p) => p.id === room.hostId);
  useLang();
  const copy = () => {
    const done = () => say(t('lobby.copied'), 'info');
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(link).then(done, () => say(t('lobby.selectCopy'), 'info'));
    else say(t('lobby.selectCopy'), 'info');
  };
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  const share = () =>
    navigator
      .share({ title: 'Pablo', text: t('lobby.shareText', { code: room.code }), url: link })
      .catch(() => undefined); // closing the share sheet is not an error
  const setRules = (r: Parameters<ClientToServerEvents['rules']>[0]) => sock().emit('rules', r, (a) => (a.ok ? undefined : say(a.error)));
  const limit = room.rules.pabloMaxScore;
  return (
    <div className="lobby">
      <LangPicker className="langpick atcorner" />
      <h1 className="wordmark small">Pablo</h1>
      <span className="beta">{t('common.beta')}</span>
      <div className="codebox">
        <span className="plabel">{t('lobby.code')}</span>
        <p className="code" aria-label={t('lobby.codeAria', { code: room.code.split('').join(' ') })}>
          {room.code}
        </p>
        <div className="invite">
          <input id="invite-link" readOnly value={link} aria-label={t('lobby.inviteAria')} onFocus={(e) => e.currentTarget.select()} />
          <button type="button" className="btn" onClick={copy}>
            {t('lobby.copy')}
          </button>
        </div>
        {canShare && (
          <button type="button" className="btn primary" onClick={share}>
            {t('lobby.share')}
          </button>
        )}
      </div>

      <section aria-label={t('lobby.playersAria')}>
        <h2 className="sub">
          {t('lobby.players')} <span className="muted">{t('lobby.count', { n: room.players.length })}</span>
        </h2>
        <ul className="roster">
          {room.players.map((p, i) => (
            <li key={p.id} style={{ ['--seat' as string]: PLAYER_COLORS[i % 4] }}>
              <span className={cx('dot', p.connected && 'on')} aria-hidden="true" />
              <span className="rname">
                {p.name}
                {p.id === you && <em>{t('common.you')}</em>}
              </span>
              {p.id === room.hostId && <span className="chip pablo">{t('common.host')}</span>}
              {!p.connected && <span className="chip">{t('common.away')}</span>}
            </li>
          ))}
        </ul>
      </section>

      {room.started ? (
        <p className="lede">{isHost ? t('lobby.finishedHost') : t('lobby.finishedGuest', { host: host?.name ?? t('common.theHost') })}</p>
      ) : (
        <>
          <div className="options">
            <label className="check" htmlFor="rule-wrongcut">
              <input id="rule-wrongcut" type="checkbox" disabled={!isHost} checked={room.rules.wrongCutRevealedToAll} onChange={(e) => setRules({ wrongCutRevealedToAll: e.target.checked })} />
              <span>{t('lobby.wrongCut')}</span>
            </label>
            <label className="field inline" htmlFor="rule-pablolimit">
              <span>{t('lobby.limit')}</span>
              <select
                id="rule-pablolimit"
                disabled={!isHost}
                value={limit === null ? 'none' : String(limit)}
                onChange={(e) => setRules({ pabloMaxScore: e.target.value === 'none' ? null : Number(e.target.value) })}
              >
                {LIMITS.map((n) => (
                  <option key={n} value={n}>
                    {t('lobby.limitN', { n })}
                  </option>
                ))}
                <option value="none">{t('lobby.limitNone')}</option>
              </select>
            </label>
          </div>
          {isHost ? (
            <div className="row">
              <button type="button" className="btn primary big" disabled={!canStart} onClick={() => sock().emit('start', (r) => (r.ok ? undefined : say(r.error)))}>
                {t('lobby.start')}
              </button>
              {!canStart && <span className="hint">{room.players.length < 2 ? t('lobby.waitMore') : t('lobby.waitConn')}</span>}
            </div>
          ) : (
            <p className="lede">{t('lobby.waitStart', { host: host?.name ?? t('common.theHost') })}</p>
          )}
        </>
      )}
      <div className="row">
        <button type="button" className="btn" onClick={onLeave}>
          {t('lobby.leave')}
        </button>
        <FeedbackButton room={room.code} name={room.players.find((p) => p.id === you)?.name} />
      </div>
    </div>
  );
}

export function ServerSetup({
  current,
  onSave,
  onCancel,
  check,
}: {
  current: string | null;
  onSave: (url: string) => void;
  onCancel?: () => void;
  check: (origin: string) => Promise<string | null>;
}) {
  const [text, setText] = useState(current ?? '');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const url = normalizeServer(text);
  useLang();
  const connect = async () => {
    if (!url) return;
    setBusy(true);
    setProblem(null);
    const err = await check(url);
    setBusy(false);
    if (err) setProblem(err);
    else onSave(url);
  };
  return (
    <div className="home">
      <LangPicker className="langpick atcorner" />
      <h1 className="wordmark small">Pablo</h1>
      <span className="beta">{t('common.beta')}</span>
      <p className="lede">{t('setup.lede')}</p>
      <label className="field" htmlFor="server-address">
        <span>{t('setup.address')}</span>
        <input
          id="server-address"
          value={text}
          inputMode="url"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          placeholder="pablo.onrender.com, 192.168.1.20:3000"
          onChange={(e) => {
            setText(e.target.value);
            setProblem(null);
          }}
        />
      </label>
      {url && <p className="hint">{t('setup.willConnect', { url })}</p>}
      {problem && (
        <p className="notice-inline" role="alert">
          {problem}
        </p>
      )}
      <div className="row">
        <button type="button" className="btn primary big" disabled={!url || busy} onClick={connect}>
          {busy ? t('setup.checking') : t('setup.connect')}
        </button>
        {onCancel && (
          <button type="button" className="btn" onClick={onCancel}>
            {t('common.cancel')}
          </button>
        )}
      </div>
    </div>
  );
}
