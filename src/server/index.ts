// HTTP + Socket.IO server. All game logic lives in Room and the shared engine; this file only
// moves messages, hands every player their own snapshot, and cleans up old rooms.

import { readFileSync } from 'node:fs';
import { createServer, type Server as HttpServer } from 'node:http';
import { join, resolve } from 'node:path';
import { Server, type Socket } from 'socket.io';
import type { Ack, ClientToServerEvents, ServerToClientEvents } from '../shared/protocol';
import { CutBatch, describeRace, holdMs } from './arbiter';
import { MAX_PLAYERS, Room, cleanName } from './room';
import { MAX_BODY, parseFeedback, RateLimit, storeFeedback } from './feedback';

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ'; // no I, L or O: they look like 1 and 0
const MAX_ROOMS = 500;
const IDLE_ROOM_MS = 3 * 60 * 60 * 1000;
const ABANDONED_ROOM_MS = 30 * 60 * 1000;
const SWEEP_MS = 10_000;
const RATE_WINDOW_MS = 1000;
const RATE_MAX = 30;
const GIVE_TIMEOUT_MS = 12_000;
/** Used until a connection has been measured. */
const DEFAULT_ONE_WAY_MS = 10;
const LATENCY_SAMPLES = 8;
const PROBE_EVERY_MS = 2000;

export interface ServerOptions {
  port?: number;
  host?: string;
  /** Folder holding online.html and pablo.html. Defaults to the folder of the bundled server. */
  distDir?: string;
  /** How long a player has to choose the card to hand over after cutting an opponent. */
  giveTimeoutMs?: number;
  /** Where tester feedback is forwarded (a Discord webhook URL). Also read from FEEDBACK_WEBHOOK. */
  feedbackWebhook?: string;
  /** Tests only: how many feedback messages one sender may send per 10 minutes. */
  feedbackRateMax?: number;
  /** A file that feedback is appended to, one JSON line each. Also read from FEEDBACK_FILE. */
  feedbackFile?: string;
  /** ntfy.sh topic (or URL) that also receives each feedback. Also read from NTFY_TOPIC. */
  feedbackNtfy?: string;
  /** Tests only: pretend a connection has this one-way delay (ms) instead of the measured one. */
  latencyOverride?: (code: string, seat: string) => number | undefined;
}

export interface RunningServer {
  port: number;
  http: HttpServer;
  rooms: Map<string, Room>;
  close(): Promise<void>;
}

type Sock = Socket<ClientToServerEvents, ServerToClientEvents>;

interface CutItem {
  action: unknown;
  ack: (r: unknown) => void;
}
interface Queued extends CutItem {
  seat: string;
}
/** Timers and waiting messages that belong to one room. */
interface Runtime {
  batch: CutBatch<CutItem>;
  /** Other moves that arrived while cuts were waiting. They run after the cuts, in arrival order. */
  queue: Queued[];
  flushTimer?: ReturnType<typeof setTimeout>;
  giveTimer?: ReturnType<typeof setTimeout>;
  giveKey?: string;
}

function newCode(rooms: Map<string, Room>): string | null {
  for (let tries = 0; tries < 50; tries++) {
    let c = '';
    for (let i = 0; i < 4; i++) c += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
    if (!rooms.has(c)) return c;
  }
  return null;
}

export function normalizeCode(raw: unknown): string {
  return typeof raw === 'string' ? raw.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4) : '';
}

/** Small static files next to the pages: the web-app manifest and its icons. */
const ASSETS: Record<string, string> = {
  '/manifest.webmanifest': 'application/manifest+json',
  '/icon-192.png': 'image/png',
  '/icon-512.png': 'image/png',
  '/apple-touch-icon.png': 'image/png',
};

export function startServer(opts: ServerOptions = {}): Promise<RunningServer> {
  const feedbackLimit = new RateLimit(opts.feedbackRateMax ?? 5);
  // The bundled server (dist/server.cjs) finds the pages next to itself, wherever it is started from.
  const beside = typeof __dirname !== 'undefined' ? __dirname : join(process.cwd(), 'dist');
  const dist = resolve(opts.distDir ?? process.env.PABLO_DIST ?? beside);
  const page = (file: string): string | null => {
    try {
      return readFileSync(join(dist, file), 'utf8');
    } catch {
      return null;
    }
  };

  const rooms = new Map<string, Room>();
  const runtimes = new WeakMap<Room, Runtime>();
  const runtime = (r: Room): Runtime => {
    let rt = runtimes.get(r);
    if (!rt) runtimes.set(r, (rt = { batch: new CutBatch<CutItem>(), queue: [] }));
    return rt;
  };
  const clearTimers = (r: Room) => {
    const rt = runtimes.get(r);
    if (!rt) return;
    if (rt.flushTimer) clearTimeout(rt.flushTimer);
    if (rt.giveTimer) clearTimeout(rt.giveTimer);
    rt.flushTimer = rt.giveTimer = undefined;
  };
  /** The match is over for good: drop held cuts and queued moves (their senders are told) and stop the timers. */
  const dropPending = (r: Room) => {
    clearTimers(r);
    const rt = runtimes.get(r);
    if (!rt) return;
    const gone = { ok: false, code: 'NO_GAME', error: 'The match was ended.' };
    for (const e of rt.batch.drain()) e.item.ack(gone);
    for (const q of rt.queue.splice(0)) q.ack(gone);
    rt.giveKey = undefined;
  };
  /** Recent round-trip times per seat. */
  const rtts = new Map<string, number[]>();
  const oneWayOf = (r: Room, seat: string): number => {
    const forced = opts.latencyOverride?.(r.code, seat);
    if (forced !== undefined) return forced;
    const samples = rtts.get(`${r.code}/${seat}`);
    return samples && samples.length ? Math.min(...samples) / 2 : DEFAULT_ONE_WAY_MS;
  };
  const clock = () => performance.now();

  const http = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0];
    const headers = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' };
    if (path === '/healthz') {
      // Open to any origin so the Android app can test an address before it connects.
      res.writeHead(200, { 'Content-Type': 'text/plain', 'Access-Control-Allow-Origin': '*' }).end('ok');
      return;
    }
    if (path === '/feedback') {
      const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400' };
      if (req.method === 'OPTIONS') {
        res.writeHead(204, cors).end();
        return;
      }
      const reply = (code: number, body: object) => res.writeHead(code, { ...cors, 'Content-Type': 'application/json' }).end(JSON.stringify(body));
      if (req.method !== 'POST') return reply(405, { ok: false, error: 'Use POST.' });
      const who = String(req.headers['x-forwarded-for'] ?? req.socket.remoteAddress ?? '').split(',')[0].trim();
      if (!feedbackLimit.allow(who)) return reply(429, { ok: false, error: 'That is a lot of feedback at once. Try again in a few minutes.' });
      const chunks: Buffer[] = [];
      let size = 0;
      let tooBig = false;
      req.on('data', (c: Buffer) => {
        size += c.length;
        if (size > MAX_BODY) tooBig = true;
        else chunks.push(c);
      });
      req.on('end', () => {
        if (tooBig) return reply(413, { ok: false, error: 'That message is too long.' });
        let parsed: unknown;
        try {
          parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          return reply(400, { ok: false, error: 'That did not look like feedback.' });
        }
        const f = parseFeedback(parsed);
        if (typeof f === 'string') return reply(400, { ok: false, error: f });
        void storeFeedback(f, { webhook: opts.feedbackWebhook ?? process.env.FEEDBACK_WEBHOOK, file: opts.feedbackFile ?? process.env.FEEDBACK_FILE, ntfy: opts.feedbackNtfy ?? process.env.NTFY_TOPIC }).then(() => reply(200, { ok: true }));
      });
      return;
    }
    const art = /^\/art\/([a-z0-9-]+\.webp)$/.exec(path);
    if (art) {
      let data: Buffer | null = null;
      try {
        data = readFileSync(join(dist, 'art', art[1]));
      } catch {
        data = null;
      }
      // Read first, answer after: a missing file must give a 404, never a half-sent response.
      if (data) res.writeHead(200, { 'Content-Type': 'image/webp', 'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff' }).end(data);
      else res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
      return;
    }
    const asset = ASSETS[path];
    if (asset) {
      let data: Buffer | null = null;
      try {
        data = readFileSync(join(dist, path.slice(1)));
      } catch {
        data = null;
      }
      if (data) res.writeHead(200, { 'Content-Type': asset, 'Cache-Control': 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff' }).end(data);
      else res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
      return;
    }
    const body = path === '/' ? page('online.html') : path === '/hotseat' ? page('pablo.html') : null;
    if (body === null) {
      res.writeHead(404, { 'Content-Type': 'text/plain' }).end(path === '/' ? 'online.html is missing. Run: npm run build' : 'Not found');
      return;
    }
    res.writeHead(200, headers).end(body);
  });

  const io = new Server<ClientToServerEvents, ServerToClientEvents>(http, {
    maxHttpBufferSize: 10_000,
    pingInterval: 10_000,
    pingTimeout: 10_000,
    serveClient: false,
    // The Android app loads its page from the phone itself, so its origin is not this server's.
    // There are no cookies or accounts here, so allowing any origin exposes nothing.
    cors: { origin: '*' },
  });

  const channel = (code: string, seatId: string) => `${code}/${seatId}`;

  /** Send each seat its own snapshot. */
  function broadcast(room: Room, withEvents: boolean): void {
    for (const s of room.seats) {
      io.to(channel(room.code, s.id)).emit('state', room.snapshot(s.id, withEvents));
    }
  }

  /** Keep a single "choose a card to hand over" timer per room, and run it out if the cutter goes quiet. */
  function syncGiveTimer(r: Room): void {
    const rt = runtime(r);
    const g = r.game?.pendingGive ?? null;
    if (!g) {
      if (rt.giveTimer) clearTimeout(rt.giveTimer);
      rt.giveTimer = rt.giveKey = undefined;
      return;
    }
    const key = `${g.cutter}/${g.owner}/${g.slot}/${r.game!.discardPile.length}`;
    if (rt.giveTimer && rt.giveKey === key) return;
    if (rt.giveTimer) clearTimeout(rt.giveTimer);
    rt.giveKey = key;
    rt.giveTimer = setTimeout(() => {
      rt.giveTimer = rt.giveKey = undefined;
      const pending = r.game?.pendingGive;
      if (!pending) return;
      const cutter = r.game!.players.find((p) => p.id === pending.cutter)!;
      const options = cutter.slots.flatMap((c, i) => (c ? [i] : []));
      if (!options.length) return;
      const slot = options[Math.floor(Math.random() * options.length)];
      if (r.act(pending.cutter, { type: 'giveCard', slot }).ok) afterChange(r);
    }, opts.giveTimeoutMs ?? GIVE_TIMEOUT_MS);
    rt.giveTimer.unref?.();
  }

  function afterChange(r: Room): void {
    broadcast(r, true);
    syncGiveTimer(r);
  }

  /** Decide every cut that has waited out its hold, fastest click first, then the moves queued behind them. */
  function flush(r: Room): void {
    const rt = runtime(r);
    if (rt.flushTimer) clearTimeout(rt.flushTimer);
    rt.flushTimer = undefined;
    const entries = rt.batch.drain();
    const queued = rt.queue.splice(0);
    if (!entries.length && !queued.length) return;
    const items = [
      ...entries.map((e) => ({ seat: e.seat, action: e.item.action })),
      ...queued.map((q) => ({ seat: q.seat, action: q.action })),
    ];
    const results = r.actMany(items);
    items.forEach((_, i) => (i < entries.length ? entries[i].item : queued[i - entries.length]).ack(results[i]));
    if (!results.some((x) => x.ok)) return;
    // Tell everyone when the fastest click beat a cut that arrived earlier (or at all).
    const race = describeRace(entries);
    if (race) {
      const won = results[entries.findIndex((e) => e.seat === race.winner)];
      const lostIdx = entries.findIndex((e) => e.seat === race.loser);
      const lost = results[lostIdx];
      if (won?.ok && lost && !lost.ok && lost.code === 'CUT_CLOSED') r.lastRace = race;
    }
    afterChange(r);
  }

  function scheduleFlush(r: Room): void {
    const rt = runtime(r);
    if (rt.flushTimer) clearTimeout(rt.flushTimer);
    rt.flushTimer = setTimeout(() => flush(r), Math.max(0, rt.batch.deadline - clock()));
  }

  io.on('connection', (socket: Sock) => {
    let room: Room | null = null;
    let seatId = '';
    let hits: number[] = [];

    const limited = (): boolean => {
      const now = Date.now();
      hits = hits.filter((t) => now - t < RATE_WINDOW_MS);
      hits.push(now);
      return hits.length > RATE_MAX;
    };

    /** Wrap a handler: rate limit, tolerate a missing ack, never let an exception kill the server. */
    const on = <A extends unknown[]>(handler: (ack: (r: Ack<never>) => void, ...a: A) => void) =>
      (...raw: unknown[]) => {
        const last = raw[raw.length - 1];
        const ack = (typeof last === 'function' ? last : () => undefined) as (r: unknown) => void;
        const args = (typeof last === 'function' ? raw.slice(0, -1) : raw) as A;
        if (limited()) return ack({ ok: false, code: 'RATE_LIMIT', error: 'Slow down.' });
        try {
          handler(ack as (r: Ack<never>) => void, ...args);
        } catch (err) {
          console.error('handler error', err);
          ack({ ok: false, code: 'SERVER_ERROR', error: 'Something went wrong on the server.' });
        }
      };

    let probe: ReturnType<typeof setInterval> | undefined;
    const stopProbing = () => {
      if (probe) clearInterval(probe);
      probe = undefined;
    };
    const startProbing = (r: Room, id: string) => {
      stopProbing(); // a socket can enter several rooms over its life: one probe at a time
      const sample = () => {
        if (!socket.connected) return stopProbing();
        const t0 = clock();
        (socket.timeout(3000) as unknown as { emit: (ev: 'latency', cb: (err?: Error) => void) => void }).emit('latency', (err) => {
          if (err) return;
          const key = `${r.code}/${id}`;
          const list = rtts.get(key) ?? [];
          list.push(clock() - t0);
          rtts.set(key, list.slice(-LATENCY_SAMPLES));
        });
      };
      sample();
      setTimeout(sample, 250);
      probe = setInterval(sample, PROBE_EVERY_MS);
      probe.unref?.();
    };

    const enter = (r: Room, id: string) => {
      room = r;
      seatId = id;
      void socket.join(channel(r.code, id));
      r.attach(id);
      r.roster();
      broadcast(r, false);
      startProbing(r, id);
    };

    const exit = () => {
      stopProbing();
      if (!room) return;
      void socket.leave(channel(room.code, seatId));
      room.detach(seatId);
      room.roster();
      broadcast(room, false);
      room = null;
      seatId = '';
    };

    socket.on(
      'create',
      on((ack, p: { name?: unknown }) => {
        if (room) return ack({ ok: false, code: 'IN_ROOM', error: 'You are already in a room.' });
        if (rooms.size >= MAX_ROOMS) return ack({ ok: false, code: 'BUSY', error: 'The server is full. Try again later.' });
        const code = newCode(rooms);
        if (!code) return ack({ ok: false, code: 'BUSY', error: 'Could not make a room code. Try again.' });
        const r = new Room(code);
        const j = r.join(p?.name);
        if (!j.ok) return ack(j);
        rooms.set(code, r);
        ack({ ok: true, code, token: j.seat.token } as never);
        enter(r, j.seat.id);
      }),
    );

    socket.on(
      'join',
      on((ack, p: { code?: unknown; name?: unknown }) => {
        if (room) return ack({ ok: false, code: 'IN_ROOM', error: 'You are already in a room.' });
        const code = normalizeCode(p?.code);
        const r = rooms.get(code);
        if (!r) return ack({ ok: false, code: 'NO_ROOM', error: `No room with code ${code || '(empty)'}.` });
        const j = r.join(p?.name);
        if (!j.ok) return ack(j);
        ack({ ok: true, code, token: j.seat.token } as never);
        enter(r, j.seat.id);
      }),
    );

    socket.on(
      'rejoin',
      on((ack, p: { code?: unknown; token?: unknown }) => {
        if (room) return ack({ ok: false, code: 'IN_ROOM', error: 'You are already in a room.' });
        const code = normalizeCode(p?.code);
        const r = rooms.get(code);
        const seat = r?.byToken(p?.token);
        if (!r || !seat) return ack({ ok: false, code: 'NO_SEAT', error: 'That seat is gone. Join the room again.' });
        ack({ ok: true, code } as never);
        enter(r, seat.id);
        // The reconnecting seat gets its snapshot again so it is current even if nothing else changed.
        socket.emit('state', r.snapshot(seat.id, false));
      }),
    );

    socket.on(
      'rules',
      on((ack, patch: object) => {
        if (!room) return ack({ ok: false, code: 'NO_ROOM', error: 'Join a room first.' });
        const r = room.setRules(seatId, patch ?? {});
        ack(r as never);
        if (r.ok) broadcast(room, false);
      }),
    );

    socket.on(
      'start',
      on((ack) => {
        if (!room) return ack({ ok: false, code: 'NO_ROOM', error: 'Join a room first.' });
        const r = room.start(seatId);
        ack(r as never);
        if (r.ok) afterChange(room);
      }),
    );

    socket.on(
      'rematch',
      on((ack) => {
        if (!room) return ack({ ok: false, code: 'NO_ROOM', error: 'Join a room first.' });
        const r = room.rematch(seatId);
        ack(r as never);
        if (r.ok) afterChange(room);
      }),
    );

    socket.on(
      'endMatch',
      on((ack) => {
        if (!room) return ack({ ok: false, code: 'NO_ROOM', error: 'Join a room first.' });
        const r = room.endMatch(seatId);
        if (r.ok) dropPending(room);
        ack(r as never);
        if (r.ok) broadcast(room, false);
      }),
    );

    socket.on(
      'act',
      on((ack, action: unknown) => {
        if (!room) return ack({ ok: false, code: 'NO_ROOM', error: 'Join a room first.' });
        const r = room;
        const rt = runtime(r);
        const isCut = typeof action === 'object' && action !== null && (action as { type?: unknown }).type === 'cut';
        if (isCut) {
          // Cuts are races. Hold them briefly so a faster click on a slower connection can still win.
          const mine = oneWayOf(r, seatId);
          const others = r.seats.filter((x) => x.id !== seatId).map((x) => oneWayOf(r, x.id));
          rt.batch.add({ seat: seatId, arrival: clock(), oneWay: mine, item: { action, ack: ack as (x: unknown) => void } }, holdMs(mine, others));
          scheduleFlush(r);
          return;
        }
        if (rt.batch.open) {
          rt.queue.push({ seat: seatId, action, ack: ack as (x: unknown) => void });
          return;
        }
        const res = r.act(seatId, action);
        ack(res as never);
        if (res.ok) afterChange(r);
      }),
    );

    socket.on(
      'leave',
      on((ack) => {
        if (!room) return ack({ ok: true } as never);
        const r = room.leave(seatId);
        if (!r.ok) return ack(r as never);
        const left = room;
        if (!left.game) dropPending(left);
        stopProbing();
        void socket.leave(channel(left.code, seatId));
        room = null;
        seatId = '';
        ack({ ok: true } as never);
        if (left.empty) {
          clearTimers(left);
          rooms.delete(left.code);
        }
        else {
          left.roster();
          broadcast(left, false);
        }
      }),
    );

    socket.on('disconnect', () => exit());
  });

  // Housekeeping: release ghost seats, delete abandoned and idle rooms.
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [code, r] of rooms) {
      if (r.pruneLobby(now)) {
        r.roster();
        broadcast(r, false);
      }
      const abandoned = !r.anyoneConnected && now - r.lastActive > ABANDONED_ROOM_MS;
      if (r.empty || abandoned || now - r.lastActive > IDLE_ROOM_MS) {
        clearTimers(r);
        rooms.delete(code);
      }
    }
  }, SWEEP_MS);
  sweep.unref();

  return new Promise((resolveStart) => {
    http.listen(opts.port ?? 3000, opts.host, () => {
      const addr = http.address();
      const port = typeof addr === 'object' && addr ? addr.port : (opts.port ?? 3000);
      resolveStart({
        port,
        http,
        rooms,
        close: () =>
          new Promise<void>((done) => {
            clearInterval(sweep);
            for (const r of rooms.values()) clearTimers(r);
            void io.close(() => done());
          }),
      });
    });
  });
}

export { MAX_PLAYERS, cleanName };
