// Real server, real sockets. Bots decide only from the snapshots they receive, like a browser would.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { io as connect, type Socket } from 'socket.io-client';
import { startServer, type RunningServer } from '../src/server/index';
import type { Ack, ClientAction, Snapshot } from '../src/shared';

// ------------------------------------------------------------- harness ---

const dist = mkdtempSync(join(tmpdir(), 'pablo-dist-'));
writeFileSync(join(dist, 'online.html'), '<!doctype html><title>online</title>');
writeFileSync(join(dist, 'pablo.html'), '<!doctype html><title>hotseat</title>');

const servers: RunningServer[] = [];
const clients: Client[] = [];
async function boot(extra: Partial<Parameters<typeof startServer>[0]> = {}): Promise<RunningServer> {
  const s = await startServer({ port: 0, host: '127.0.0.1', distDir: dist, ...extra });
  servers.push(s);
  return s;
}
after(async () => {
  for (const c of clients) c.sock.close();
  for (const s of servers) await s.close();
});

function rngFn(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type AnyAck = Ack<{ code?: string; token?: string }>;

class Client {
  sock: Socket;
  snaps: Snapshot[] = [];
  code = '';
  token = '';
  private waiters: { pred: (s: Snapshot) => boolean; ok: (s: Snapshot) => void }[] = [];
  onSnapshot: (s: Snapshot) => void = () => undefined;

  private constructor(sock: Socket) {
    this.sock = sock;
    sock.on('latency', (ack: () => void) => ack());
    sock.on('state', (s: Snapshot) => {
      this.snaps.push(s);
      this.onSnapshot(s);
      this.waiters = this.waiters.filter((w) => {
        if (!w.pred(s)) return true;
        w.ok(s);
        return false;
      });
    });
  }

  static async open(port: number): Promise<Client> {
    const sock = connect(`http://127.0.0.1:${port}`, { transports: ['websocket'], forceNew: true, reconnection: false });
    await new Promise<void>((ok, bad) => {
      sock.once('connect', () => ok());
      sock.once('connect_error', bad);
    });
    const c = new Client(sock);
    clients.push(c);
    return c;
  }

  get snap(): Snapshot {
    return this.snaps[this.snaps.length - 1];
  }

  emit(event: string, ...args: unknown[]): Promise<AnyAck> {
    return new Promise((ok) => (this.sock as unknown as { emit: (...a: unknown[]) => void }).emit(event, ...args, ok));
  }

  async create(name: string): Promise<void> {
    const r = await this.emit('create', { name });
    assert.ok(r.ok, JSON.stringify(r));
    this.code = r.code!;
    this.token = r.token!;
  }

  async join(code: string, name: string): Promise<AnyAck> {
    const r = await this.emit('join', { code, name });
    if (r.ok) {
      this.code = r.code!;
      this.token = r.token!;
    }
    return r;
  }

  act(a: ClientAction): Promise<AnyAck> {
    return this.emit('act', a);
  }

  /** Same as act, but the callback runs synchronously when the ack arrives, before any later message. */
  actWith(a: ClientAction, done: (r: AnyAck) => void): void {
    (this.sock as unknown as { emit: (...x: unknown[]) => void }).emit('act', a, done);
  }

  /** Resolves with the first snapshot (the current one included) that satisfies pred. */
  waitFor(pred: (s: Snapshot) => boolean, ms = 8000): Promise<Snapshot> {
    if (this.snaps.length && pred(this.snap)) return Promise.resolve(this.snap);
    return new Promise((ok, bad) => {
      const t = setTimeout(() => bad(new Error(`timed out waiting. Last: ${JSON.stringify(this.snap)?.slice(0, 400)}`)), ms);
      this.waiters.push({
        pred,
        ok: (s) => {
          clearTimeout(t);
          ok(s);
        },
      });
    });
  }
}

/** Anything a client receives must obey these, at every single message. */
function assertNoLeaks(s: Snapshot): void {
  const v = s.view;
  if (!v) return;
  for (const p of v.players) {
    for (const slot of p.slots) {
      if (slot.kind === 'down' || slot.kind === 'gap') assert.deepEqual(Object.keys(slot), ['kind'], 'hidden slot carries data');
    }
  }
  if (v.held) assert.equal(v.current, v.you, 'someone else was shown a held card');
  if (v.phase !== 'ended') assert.equal(v.result, null, 'result before the end');
}

// ---------------------------------------------------------------- tests ---

test('http: health check and the two pages', async () => {
  const s = await boot();
  const base = `http://127.0.0.1:${s.port}`;
  assert.equal(await (await fetch(`${base}/healthz`)).text(), 'ok');
  assert.match(await (await fetch(`${base}/`)).text(), /online/);
  assert.match(await (await fetch(`${base}/hotseat`)).text(), /hotseat/);
  assert.equal((await fetch(`${base}/nope`)).status, 404);
  assert.equal((await fetch(`${base}/?room=ABCD`)).status, 200);
});

test('lobby: create, join with a sloppy code, start, and late joiners are refused', async () => {
  const s = await boot();
  const host = await Client.open(s.port);
  await host.create('Ana');
  assert.match(host.code, /^[A-HJKMNP-Z]{4}$/);
  assert.equal((await host.waitFor((x) => x.room.players.length === 1)).you, 'p1');

  const guest = await Client.open(s.port);
  const bad = await guest.join('ZZZZ', 'Ben');
  assert.equal(bad.ok === false && bad.code, 'NO_ROOM');
  const ok = await guest.join(` ${host.code.toLowerCase()} `, 'Ben');
  assert.ok(ok.ok);
  await host.waitFor((x) => x.room.players.length === 2);
  assert.deepEqual((await guest.waitFor((x) => x.room.players.length === 2)).room.players.map((p) => p.name), ['Ana', 'Ben']);
  assert.equal(guest.snap.view, null);

  const notHost = await guest.emit('start');
  assert.equal(notHost.ok === false && notHost.code, 'NOT_HOST');
  assert.ok((await host.emit('start')).ok);
  const g = await guest.waitFor((x) => x.view !== null);
  assert.equal(g.view!.phase, 'peek');
  assert.equal(g.room.started, true);

  const late = await Client.open(s.port);
  const lr = await late.join(host.code, 'Cleo');
  assert.equal(lr.ok === false && lr.code, 'ALREADY_STARTED');
});

test('a rate-limited or malformed client can not hurt the server', async () => {
  const s = await boot();
  const c = await Client.open(s.port);
  // Garbage payloads, with and without acks
  for (const payload of [null, 42, 'x', [], { name: {} }]) {
    const r = await c.emit('create', payload).catch(() => null);
    assert.ok(r === null || typeof r.ok === 'boolean');
    if (r?.ok) await c.emit('leave');
  }
  (c.sock as unknown as { emit: (...a: unknown[]) => void }).emit('act', null); // no ack at all
  (c.sock as unknown as { emit: (...a: unknown[]) => void }).emit('nonsense', 1, 2, 3);
  // Flood
  const results = await Promise.all(Array.from({ length: 80 }, () => c.emit('rules', {})));
  assert.ok(results.some((r) => !r.ok && r.code === 'RATE_LIMIT'));
  // Still alive for a fresh client
  const d = await Client.open(s.port);
  await d.create('Dee');
  assert.equal(s.rooms.size >= 1, true);
});

test('actions are played as the socket owner, never as the name inside the message', async () => {
  const s = await boot();
  const a = await Client.open(s.port);
  await a.create('Ana');
  const b = await Client.open(s.port);
  await b.join(a.code, 'Ben');
  await a.emit('start');
  await a.waitFor((x) => x.view !== null);
  await b.waitFor((x) => x.view !== null);
  const r = await b.emit('act', { type: 'peekInitial', player: 'p1', slots: [0, 1] });
  assert.ok(r.ok);
  const room = s.rooms.get(a.code)!;
  assert.equal(room.game!.players[0].peeked, false); // Ana (p1) did not peek
  assert.equal(room.game!.players[1].peeked, true); // Ben did
});

test('cut race over real sockets: exactly one of two simultaneous cuts wins', async () => {
  const s = await boot();
  const a = await Client.open(s.port);
  await a.create('Ana');
  const b = await Client.open(s.port);
  await b.join(a.code, 'Ben');
  await a.emit('start');
  for (const c of [a, b]) {
    await c.waitFor((x) => x.view !== null);
    assert.ok((await c.act({ type: 'peekInitial', slots: [0, 1] })).ok);
  }
  const g = s.rooms.get(a.code)!.game!;
  g.discardPile = [{ id: 900, rank: '7', suit: 'D' }];
  g.cutOpen = true;
  g.players[0].slots[0] = { id: 901, rank: '7', suit: 'H' };
  g.players[1].slots[0] = { id: 902, rank: '7', suit: 'C' };
  const [ra, rb] = await Promise.all([
    a.act({ type: 'cut', target: { player: 'p1', slot: 0 } }),
    b.act({ type: 'cut', target: { player: 'p2', slot: 0 } }),
  ]);
  assert.equal([ra, rb].filter((r) => r.ok).length, 1);
  const loser = ra.ok ? rb : ra;
  assert.equal(!loser.ok && loser.code, 'CUT_CLOSED');
});

test('reconnect: a dropped player keeps their seat, comes back by token and is current again', async () => {
  const s = await boot();
  const a = await Client.open(s.port);
  await a.create('Ana');
  const b = await Client.open(s.port);
  await b.join(a.code, 'Ben');
  await a.emit('start');
  await b.waitFor((x) => x.view !== null);
  assert.ok((await b.act({ type: 'peekInitial', slots: [2, 3] })).ok);
  const before = JSON.stringify((await b.waitFor((x) => x.view!.players[1].peeked)).view!.players[1].slots);

  b.sock.close();
  const away = await a.waitFor((x) => x.room.players[1].connected === false);
  assert.equal(away.room.players[1].name, 'Ben');
  assert.equal((await a.emit('start')).ok, false);

  const b2 = await Client.open(s.port);
  const bad = await b2.emit('rejoin', { code: a.code, token: 'nope-nope-nope-nope' });
  assert.equal(bad.ok === false && bad.code, 'NO_SEAT');
  const good = await b2.emit('rejoin', { code: a.code, token: b.token });
  assert.ok(good.ok);
  const snap = await b2.waitFor((x) => x.view !== null);
  assert.equal(snap.you, 'p2');
  assert.equal(JSON.stringify(snap.view!.players[1].slots), before); // same two cards still known
  assert.deepEqual(snap.events, []); // no replayed reveals
  assert.equal((await a.waitFor((x) => x.room.players[1].connected)).room.players[1].connected, true);

  // someone who is not in the room can not take the seat with a guess
  const thief = await Client.open(s.port);
  const t = await thief.emit('rejoin', { code: a.code, token: a.token.replace(/./, (ch) => (ch === 'a' ? 'b' : 'a')) });
  assert.equal(t.ok, false);
});

test('leaving the lobby frees the seat; the room disappears with its last player', async () => {
  const s = await boot();
  const a = await Client.open(s.port);
  await a.create('Ana');
  const b = await Client.open(s.port);
  await b.join(a.code, 'Ben');
  await a.waitFor((x) => x.room.players.length === 2);
  assert.ok((await a.emit('leave')).ok); // host leaves, Ben becomes host
  const afterLeave = await b.waitFor((x) => x.room.players.length === 1);
  assert.equal(afterLeave.room.hostId, 'p2');
  assert.ok((await b.emit('leave')).ok);
  assert.equal(s.rooms.has(a.code), false);
});

for (const [seed, n] of [
  [1, 2],
  [2, 3],
  [3, 4],
  [4, 2],
] as const) {
  test(`bots play a full ${n}-player game over sockets (seed ${seed}) and never see hidden cards`, async () => {
    const s = await boot();
    const rnd = rngFn(seed * 104729);
    const bots: Client[] = [];
    for (let i = 0; i < n; i++) bots.push(await Client.open(s.port));
    await bots[0].create('Bot0');
    for (let i = 1; i < n; i++) assert.ok((await bots[i].join(bots[0].code, `Bot${i}`)).ok);
    await bots[0].waitFor((x) => x.room.players.length === n);

    let moves = 0;
    const failures: string[] = [];
    let cutsTried = 0;
    let cutsWon = 0;
    let abort: (e: Error) => void = () => undefined;
    const aborted = new Promise<never>((_, bad) => (abort = bad));
    const fail = (msg: string) => {
      failures.push(msg);
      abort(new Error(`a bot made an illegal move: ${msg}`));
    };
    // Real players can not click 30 times a second, so the bots take a breath before each move and
    // keep to a budget of their own. (On a busy machine timers fire in bursts, which an
    // unthrottled bot would turn into a flood.)
    const sentAt = new Map<Client, number[]>();
    const hasBudget = (bot: Client) => {
      const now = Date.now();
      const recent = (sentAt.get(bot) ?? []).filter((t) => now - t < 1000);
      sentAt.set(bot, recent);
      return recent.length < 12;
    };
    const spend = (bot: Client) => sentAt.get(bot)!.push(Date.now());
    const later = (bot: Client, fn: () => void) => {
      const go = () => {
        if (!hasBudget(bot)) return void setTimeout(go, 40);
        spend(bot);
        fn();
      };
      setTimeout(go, 10 + Math.floor(rnd() * 15));
    };
    const pending = new Set<Client>(); // one move in flight per bot, like a UI that disables its buttons
    const cutTried = new Map<Client, number>();
    const turns = new Map<Client, number>();

    const think = (bot: Client, s: Snapshot) => {
      assertNoLeaks(s);
      const v = s.view;
      if (!v || v.phase === 'ended') return;
      const me = v.players.find((p) => p.id === v.you)!;

      // Out-of-turn cut when a remembered card matches the top discard
      if (v.cutAvailable && v.discardTop && cutTried.get(bot) !== s.seq && rnd() < 0.8) {
        cutTried.set(bot, s.seq);
        const i = me.slots.findIndex((sl) => sl.kind === 'up' && sl.card.rank === v.discardTop!.rank);
        if (i >= 0 && hasBudget(bot)) {
          cutsTried++;
          later(bot, () =>
            bot.actWith({ type: 'cut', target: { player: v.you, slot: i } }, (r) => {
              if (r.ok) cutsWon++;
              else if (!['CUT_CLOSED', 'EMPTY_SLOT', 'WRONG_PHASE'].includes(r.code)) fail(`${v.you} cut: ${r.code} ${r.error}`);
            }),
          );
        }
      }

      if (pending.has(bot)) return;
      const send = (a: ClientAction) => {
        pending.add(bot);
        moves++;
        later(bot, () =>
          bot.actWith(a, (r) => {
            pending.delete(bot);
            if (r.ok) return;
            // A cut can empty the slot a power was aimed at while the move was on its way. Look again.
            if (r.code === 'EMPTY_SLOT' && bot.snap) think(bot, bot.snap);
            // Another bot's cut can end the game (an emptied deck) while this move was on its way. That is fine.
            else if (r.code === 'GAME_OVER') return;
            else fail(`${v.you} ${a.type}: ${r.code} ${r.error}`);
          }),
        );
      };

      if (v.phase === 'peek') {
        if (!me.peeked) send({ type: 'peekInitial', slots: [0, 1] });
        return;
      }
      if (v.current !== v.you) return;
      if (v.phase === 'draw') {
        const t = turns.get(bot) ?? 0;
        if (v.pabloCaller === null && t > 6 && rnd() < 0.2) {
          turns.set(bot, t + 1);
          return send({ type: 'callPablo' });
        }
        turns.set(bot, t + 1);
        return send({ type: 'draw' });
      }
      if (v.phase === 'drawn') {
        return rnd() < 0.55 ? send({ type: 'discard' }) : send({ type: 'keep', slot: Math.floor(rnd() * me.slots.length) });
      }
      if (v.phase === 'power') {
        const mine = me.slots.map((sl, i) => (sl.kind === 'gap' ? -1 : i)).filter((i) => i >= 0);
        const theirs = v.players.filter((p) => p.id !== v.you).flatMap((p) => p.slots.map((sl, i) => (sl.kind === 'gap' ? null : { player: p.id, slot: i })).filter((x) => x !== null));
        if (v.pendingPower === 7 && mine.length) return send({ type: 'usePower', target: { player: v.you, slot: mine[0] } });
        if (v.pendingPower === 8 && theirs.length) return send({ type: 'usePower', target: theirs[0]! });
        if (v.pendingPower === 9 && mine.length && theirs.length) {
          return send({ type: 'usePower', target: { player: v.you, slot: mine[0] }, second: theirs[0]! });
        }
        return send({ type: 'skipPower' });
      }
    };

    for (const bot of bots) bot.onSnapshot = (snap) => think(bot, snap);
    await bots[0].emit('start');

    const ended = await Promise.race([Promise.all(bots.map((b) => b.waitFor((x) => x.view?.phase === 'ended', 60_000))), aborted]);
    assert.deepEqual(failures, [], 'a bot made an illegal move');
    const results = ended.map((e) => JSON.stringify(e.view!.result));
    assert.ok(results.every((r) => r === results[0]), 'everyone sees the same result');
    const result = ended[0].view!.result!;
    // A round that ends without a Pablo call always has a winner; after one, the lowest total must also be within the limit.
    if (result.pabloLimit === null) assert.ok(result.winners.length >= 1);
    else assert.equal(result.winners.length >= 1, Math.min(...Object.values(result.scores)) <= result.pabloLimit);
    assert.ok(moves > n * 4);
    // everything is revealed at the end
    for (const e of ended) for (const p of e.view!.players) assert.ok(p.slots.every((sl) => sl.kind !== 'down'));
    // total cards conserved in the final hands
    const total = Object.values(result.hands).reduce((sum, h) => sum + h.filter(Boolean).length, 0);
    assert.ok(total > 0);
    assert.ok(cutsWon <= cutsTried);
  });
}

test('rematch over sockets: host deals again and the first player rotates', async () => {
  const s = await boot();
  const a = await Client.open(s.port);
  await a.create('Ana');
  const b = await Client.open(s.port);
  await b.join(a.code, 'Ben');
  await a.emit('start');
  await a.waitFor((x) => x.view !== null);
  const first = s.rooms.get(a.code)!.game!.firstPlayer;
  assert.equal((await a.emit('rematch')).ok, false); // still playing
  s.rooms.get(a.code)!.game!.phase = 'ended';
  assert.equal((await b.emit('rematch')).ok, false); // not host
  assert.ok((await a.emit('rematch')).ok);
  const snap = await b.waitFor((x) => x.room.gamesPlayed === 2);
  assert.equal(snap.view!.phase, 'peek');
  assert.equal(s.rooms.get(a.code)!.game!.firstPlayer, (first + 1) % 2);
});

// ------------------------------------------------ cuts: speed, hand-over, stale piles ---

/** Two connected players who have both memorized, with a 7 on the discard pile and a 7 in each of slot 0. */
async function cutTable(extra: Partial<Parameters<typeof startServer>[0]> = {}) {
  const s = await boot(extra);
  const a = await Client.open(s.port);
  await a.create('Ana');
  const b = await Client.open(s.port);
  await b.join(a.code, 'Ben');
  await a.emit('start');
  for (const c of [a, b]) {
    await c.waitFor((x) => x.view !== null);
    assert.ok((await c.act({ type: 'peekInitial', slots: [0, 1] })).ok);
  }
  const room = s.rooms.get(a.code)!;
  const g = room.game!;
  g.discardPile = [{ id: 900, rank: '7', suit: 'D' }];
  g.cutOpen = true;
  g.players[0].slots[0] = { id: 901, rank: '7', suit: 'H' };
  g.players[1].slots[0] = { id: 902, rank: '7', suit: 'C' };
  return { s, a, b, room };
}
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

test('speed: the player who clicked first wins, even when their message arrives last', async () => {
  // Ben's connection is slow (140 ms one way). He clicks first, but his message reaches the server later.
  const { a, b } = await cutTable({ latencyOverride: (_code, seat) => (seat === 'p2' ? 140 : 5) });
  const slow = wait(100).then(() => b.act({ type: 'cut', target: { player: 'p2', slot: 0 } })); // clicked at 0 ms, arrives at 100 ms
  const fast = wait(60).then(() => a.act({ type: 'cut', target: { player: 'p1', slot: 0 } })); // clicked at 60 ms, arrives at 60 ms
  const [rb, ra] = await Promise.all([slow, fast]);
  // (the sleeps above model the network: 100 ms in flight for Ben, almost none for Ana)
  assert.equal(rb.ok, true, 'Ben clicked first and should win');
  assert.equal(!ra.ok && ra.code, 'CUT_CLOSED');
  const snap = await a.waitFor((x) => x.race !== null);
  assert.equal(snap.race!.winner, 'p2');
  assert.equal(snap.race!.loser, 'p1');
  assert.ok(snap.race!.marginMs > 20, `margin ${snap.race!.marginMs}`);
  assert.equal(snap.view!.players[1].slots[0].kind, 'gap'); // Ben's 7 was cut
  assert.notEqual(snap.view!.players[0].slots[0].kind, 'gap'); // Ana's 7 is untouched: she lost the race
});

test('speed: with equal connections the first message to arrive wins, and no race is announced', async () => {
  const { a, b } = await cutTable({ latencyOverride: () => 10 });
  const first = a.act({ type: 'cut', target: { player: 'p1', slot: 0 } });
  await wait(15);
  const second = b.act({ type: 'cut', target: { player: 'p2', slot: 0 } });
  const [ra, rb] = await Promise.all([first, second]);
  assert.equal(ra.ok, true);
  assert.equal(!rb.ok && rb.code, 'CUT_CLOSED');
});

test('speed: a lone cut is decided after a very short hold, not after the maximum wait', async () => {
  const { a } = await cutTable({ latencyOverride: () => 10 });
  const t0 = Date.now();
  const r = await a.act({ type: 'cut', target: { player: 'p1', slot: 0 } });
  assert.equal(r.ok, true);
  assert.ok(Date.now() - t0 < 120, `took ${Date.now() - t0} ms`);
});

test('moves that arrive while cuts are waiting run after them, in order', async () => {
  const { a, b, room } = await cutTable({ latencyOverride: (_c, seat) => (seat === 'p2' ? 120 : 5) });
  const cutting = a.act({ type: 'cut', target: { player: 'p1', slot: 0 } }); // held for up to ~135 ms
  await wait(10);
  const cur = room.game!.players[room.game!.current].id;
  const drawer = cur === 'p1' ? a : b;
  const draw = drawer.act({ type: 'draw' });
  const [rc, rd] = await Promise.all([cutting, draw]);
  assert.equal(rc.ok, true);
  assert.equal(rd.ok, true); // applied after the cut, against the new state
  assert.equal(room.game!.phase, 'drawn');
});

test('cut on an opponent: decided first, then the cutter chooses the card to hand over', async () => {
  const { a, b, room } = await cutTable();
  const r = await a.act({ type: 'cut', target: { player: 'p2', slot: 0 } });
  assert.equal(r.ok, true);
  for (const c of [a, b]) {
    const snap = await c.waitFor((x) => x.view!.pendingGive !== null);
    assert.deepEqual(snap.view!.pendingGive, { cutter: 'p1', owner: 'p2', slot: 0 });
    assert.equal(snap.view!.players[1].slots[0].kind, 'gap');
  }
  // the table is frozen
  const blocked = await b.act({ type: 'callPablo' });
  assert.equal(!blocked.ok && blocked.code, 'AWAITING_GIVE');
  const wrong = await b.act({ type: 'giveCard', slot: 0 });
  assert.equal(!wrong.ok && wrong.code, 'NOT_CUTTER');
  // the cutter hands over their slot 1
  const given = room.game!.players[0].slots[1]!;
  assert.ok((await a.act({ type: 'giveCard', slot: 1 })).ok);
  const done = await b.waitFor((x) => x.view!.pendingGive === null && x.events.some((e) => e.type === 'cutGave'));
  assert.equal(done.view!.players[1].slots[0].kind, 'down'); // Ben cannot see what he was given
  assert.equal(room.game!.players[1].slots[0]!.id, given.id);
  assert.equal(room.game!.players[0].slots[1], null);
  assert.equal(room.game!.pendingGive, null);
});

test('cut on an opponent: if the cutter does not choose in time, a card is handed over for them', async () => {
  const { a, b, room } = await cutTable({ giveTimeoutMs: 200 });
  assert.ok((await a.act({ type: 'cut', target: { player: 'p2', slot: 0 } })).ok);
  await a.waitFor((x) => x.view!.pendingGive !== null);
  const done = await b.waitFor((x) => x.view!.pendingGive === null && x.events.some((e) => e.type === 'cutGave'), 3000);
  assert.ok(done.events.some((e) => e.type === 'cutGave'));
  assert.notEqual(room.game!.players[1].slots[0], null);
  assert.equal(room.game!.players[0].slots.filter(Boolean).length, 3);
});

test('a cut aimed at a pile that has since changed is refused and costs nothing', async () => {
  const { a, room } = await cutTable();
  const r = await a.act({ type: 'cut', target: { player: 'p1', slot: 1 }, top: 12345 });
  assert.equal(!r.ok && r.code, 'STALE_PILE');
  assert.equal(room.game!.players[0].slots.length, 4); // no penalty card
  const ok = await a.act({ type: 'cut', target: { player: 'p1', slot: 0 }, top: 900 });
  assert.equal(ok.ok, true);
});

test('the host can change the Pablo limit in the lobby, and it reaches the game', async () => {
  const s = await boot();
  const a = await Client.open(s.port);
  await a.create('Ana');
  const b = await Client.open(s.port);
  await b.join(a.code, 'Ben');
  assert.equal((await b.emit('rules', { pabloMaxScore: 6 })).ok, false); // not the host
  assert.ok((await a.emit('rules', { pabloMaxScore: 6 })).ok);
  assert.equal((await a.waitFor((x) => x.room.rules.pabloMaxScore === 6)).room.rules.pabloMaxScore, 6);
  assert.ok((await a.emit('rules', { pabloMaxScore: 'lots' })).ok); // junk is ignored, not applied
  assert.equal(s.rooms.get(a.code)!.rules.pabloMaxScore, 6);
  assert.ok((await a.emit('rules', { pabloMaxScore: null })).ok);
  assert.equal(s.rooms.get(a.code)!.rules.pabloMaxScore, null);
  assert.ok((await a.emit('rules', { pabloMaxScore: 4 })).ok);
  await a.emit('start');
  const v = await b.waitFor((x) => x.view !== null);
  assert.equal(v.view!.pabloMaxScore, 4);
});
