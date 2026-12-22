// Online PABLO client, v2: socket handling. The server decides, this page only draws.
// Acks are only used to show errors; every control is derived from the latest snapshot, because an ack and
// the state update it caused can arrive in either order.

import { useEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import type { ClientAction, ClientToServerEvents, ServerToClientEvents, Snapshot } from '../../shared';
import { cx, describe, type LogLine } from '../util';
import { cardName, preloadArt } from './cards';
import { checkServer, isApp, saveServer, serverUrl } from './config';
import { t, tErr, useLang } from './i18n';
import { buzz, useWakeLock } from './native';
import { playEvents } from './sound';
import { Tutorial } from './Tutorial';
import { Home, Lobby, NAME_KEY, put, ServerSetup, store } from './screens';
import { Table, type Batch } from './Table';

type Sock = Socket<ServerToClientEvents, ClientToServerEvents>;
interface Notice {
  id: number;
  text: string;
  tone: 'info' | 'error';
}

const SESSION_KEY = 'pablo.session';
const OPENING_REVEAL_MS = 8000;
const PEEK_REVEAL_MS = 5000;

function loadSession(): { code: string; token: string } | null {
  try {
    const s = JSON.parse(store(SESSION_KEY) ?? 'null');
    return s && typeof s.code === 'string' && typeof s.token === 'string' ? s : null;
  } catch {
    return null;
  }
}
const saveSession = (s: { code: string; token: string } | null) => put(SESSION_KEY, s ? JSON.stringify(s) : null);
const key = (player: string, slot: number) => `${player}:${slot}`;

export function Online() {
  useLang();
  const sockRef = useRef<Sock | null>(null);
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [batch, setBatch] = useState<Batch | null>(null);
  const [online, setOnline] = useState(false);
  const [booting, setBooting] = useState(true);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [log, setLog] = useState<LogLine[]>([]);
  const [reveal, setReveal] = useState<string[]>([]);
  const [server, setServer] = useState<string | null>(() => serverUrl());
  const [editServer, setEditServer] = useState(false);
  const noticeId = useRef(0);
  const lastSeq = useRef(0);
  useEffect(() => preloadArt(), []);
  const [learning, setLearning] = useState(false);
  const lastCode = useRef('');
  const hadView = useRef(false);
  const revealTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const say = (text: string, tone: Notice['tone'] = 'error') => setNotice({ id: ++noticeId.current, text: tone === 'error' ? tErr(text) : text, tone });

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 4500);
    return () => clearTimeout(t);
  }, [notice]);

  const showReveal = (keys: string[], ms: number) => {
    if (revealTimer.current) clearTimeout(revealTimer.current);
    setReveal(keys);
    revealTimer.current = setTimeout(() => setReveal([]), ms);
  };
  const hideReveal = () => {
    if (revealTimer.current) clearTimeout(revealTimer.current);
    setReveal([]);
  };

  useWakeLock(!!snap?.view);

  useEffect(() => {
    if (server === null) return setBooting(false); // the app has no server address yet
    setBooting(true);
    setOnline(false);
    const sock: Sock = io(server || undefined, { reconnectionDelayMax: 3000, transports: ['websocket', 'polling'] });
    sockRef.current = sock;

    // The server times the round trip to each player to make cuts fair. Answer at once.
    sock.on('latency', (ack) => ack());

    sock.on('connect', () => {
      setOnline(true);
      const s = loadSession();
      if (!s) return setBooting(false);
      sock.emit('rejoin', s, (r) => {
        if (!r.ok) {
          saveSession(null);
          setSnap(null);
        }
        setBooting(false);
      });
    });
    sock.on('disconnect', () => setOnline(false));
    sock.on('connect_error', () => setBooting(false));

    sock.on('state', (s) => {
      if (hadView.current && !s.view) {
        // The match was ended (by the host, or because someone left): start the next one from a clean table.
        setLog([]);
        setBatch(null);
        hideReveal();
        say(t('notice.ended'), 'info');
      }
      hadView.current = !!s.view;
      if (lastCode.current !== s.room.code) {
        lastCode.current = s.room.code;
        lastSeq.current = 0;
        setLog([]);
        setBatch(null);
        hideReveal();
      }
      const fresh = s.seq > lastSeq.current;
      lastSeq.current = Math.max(lastSeq.current, s.seq);
      setSnap(s);
      if (!fresh || s.events.length === 0) return;
      if (s.view) setBatch({ seq: s.seq, events: s.events, view: s.view });
      playEvents(s.events, s.you);

      const nm = (id: string) => s.room.players.find((p) => p.id === id)?.name ?? s.view?.players.find((p) => p.id === id)?.name ?? id;
      const lines: LogLine[] = [];
      for (const e of s.events) {
        const l = describe(e, nm);
        if (l) lines.push(l);
      }
      setLog((old) => [...lines.reverse(), ...old].slice(0, 80));

      if (s.race) {
        const { winner, marginMs, overturned } = s.race;
        say(t('notice.race', { name: nm(winner), ms: marginMs }) + (overturned ? t('notice.raceDelay') : ''), 'info');
      }

      // Private information becomes a short, local reveal.
      const me = s.you;
      const mine = s.view?.players.find((p) => p.id === me);
      for (const e of s.events) {
        if (e.type === 'peekedInitial' && e.player === me && mine) {
          showReveal(mine.slots.flatMap((sl, i) => (sl.kind === 'up' ? [key(me, i)] : [])), OPENING_REVEAL_MS);
        } else if (e.type === 'peekedOwn' && e.player === me) {
          showReveal([key(me, e.slot)], PEEK_REVEAL_MS);
        } else if (e.type === 'peekedOpponent' && e.player === me) {
          showReveal([key(e.target.player, e.target.slot)], PEEK_REVEAL_MS);
        } else if (e.type === 'cutFailed' && (e.player === me || e.card)) {
          showReveal([key(e.target.player, e.target.slot)], PEEK_REVEAL_MS);
        } else if (e.type === 'cutSucceeded' && e.player === me && !s.race) {
          say(t('notice.cut', { card: cardName(e.card) }), 'info');
        } else if (e.type === 'gameEnded') {
          hideReveal();
        }
        // A short buzz when it is your turn, a longer one when a cut went wrong.
        if (e.type === 'turnStarted' && e.player === me && s.view?.phase !== 'peek') buzz(35);
        if (e.type === 'cutFailed' && e.player === me) buzz([60, 40, 60]);
      }
    });

    return () => {
      if (revealTimer.current) clearTimeout(revealTimer.current);
      sock.close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [server]);

  const sock = () => sockRef.current!;
  const changeServer = (url: string | null) => {
    saveSession(null); // a seat belongs to one server
    saveServer(url);
    setSnap(null);
    setLog([]);
    setBatch(null);
    lastCode.current = '';
    hadView.current = false;
    setServer(url ?? serverUrl());
    setEditServer(false);
  };
  const createRoom = (name: string) => {
    put(NAME_KEY, name);
    sock().emit('create', { name }, (r) => (r.ok ? saveSession({ code: r.code, token: r.token }) : say(r.error)));
  };
  const joinRoom = (code: string, name: string) => {
    put(NAME_KEY, name);
    sock().emit('join', { code, name }, (r) => (r.ok ? saveSession({ code: r.code, token: r.token }) : say(r.error)));
  };
  const leaveRoom = () =>
    sock().emit('leave', (r) => {
      if (r.ok) {
        saveSession(null);
        setSnap(null);
        setLog([]);
        setBatch(null);
        hideReveal();
        lastCode.current = '';
        hadView.current = false;
      } else say(r.error);
    });
  const send = (a: ClientAction) => sock().emit('act', a, (r) => (r.ok ? undefined : say(r.error)));

  return (
    <div className="app">
      {!online && !booting && server !== null && !editServer && (
        <p className="banner" role="status">
          {snap ? t('net.lost') : t('net.cant')}
        </p>
      )}
      {notice && (
        <p className={cx('notice', notice.tone)} role="status" key={notice.id}>
          {notice.text}
        </p>
      )}
      {learning ? (
        <Tutorial onExit={() => setLearning(false)} />
      ) : isApp() && (server === null || editServer) ? (
        <ServerSetup current={server} onSave={changeServer} onCancel={server === null ? undefined : () => setEditServer(false)} check={checkServer} />
      ) : booting ? (
        <p className="lede center">{t('net.connecting')}</p>
      ) : !snap ? (
        <Home onLearn={() => setLearning(true)} onCreate={createRoom} onJoin={joinRoom} enabled={online} server={isApp() ? server : undefined} onChangeServer={() => setEditServer(true)} />
      ) : !snap.view ? (
        <Lobby snap={snap} sock={sock} onLeave={leaveRoom} say={say} />
      ) : (
        <Table snap={snap} view={snap.view} batch={batch} log={log} reveal={reveal} onHideReveal={hideReveal} send={send} sock={sock} onLeave={leaveRoom} say={say} />
      )}
    </div>
  );
}
