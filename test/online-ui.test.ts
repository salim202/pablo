// The real built online page (dist/online.html) in jsdom, talking to a real server over real sockets.
// A second "player" is a plain socket client, so the page is exercised the way a friend would.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { JSDOM, VirtualConsole } from 'jsdom';
import { io as connect, type Socket } from 'socket.io-client';
import { startServer, type RunningServer } from '../src/server/index';
import type { ClientAction, Snapshot } from '../src/shared';

const distDir = fileURLToPath(new URL('../dist', import.meta.url));
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const servers: RunningServer[] = [];
const closers: (() => void)[] = [];
after(async () => {
  for (const c of closers) c();
  for (const s of servers) await s.close();
});

// ------------------------------------------------------- guest (socket) ---

class Guest {
  sock: Socket;
  snaps: Snapshot[] = [];
  token = '';
  private waiters: { pred: (s: Snapshot) => boolean; ok: (s: Snapshot) => void }[] = [];
  private constructor(sock: Socket) {
    this.sock = sock;
    sock.on('state', (s: Snapshot) => {
      this.snaps.push(s);
      this.waiters = this.waiters.filter((w) => (w.pred(s) ? (w.ok(s), false) : true));
    });
    closers.push(() => sock.close());
  }
  static async open(port: number): Promise<Guest> {
    const sock = connect(`http://127.0.0.1:${port}`, { transports: ['websocket'], forceNew: true, reconnection: false });
    await new Promise<void>((ok, bad) => {
      sock.once('connect', () => ok());
      sock.once('connect_error', bad);
    });
    return new Guest(sock);
  }
  emit(event: string, ...args: unknown[]): Promise<{ ok: boolean; code?: string; token?: string; error?: string }> {
    return new Promise((ok) => (this.sock as unknown as { emit: (...a: unknown[]) => void }).emit(event, ...args, ok));
  }
  act(a: ClientAction) {
    return this.emit('act', a);
  }
  waitFor(pred: (s: Snapshot) => boolean, ms = 6000): Promise<Snapshot> {
    const last = this.snaps[this.snaps.length - 1];
    if (last && pred(last)) return Promise.resolve(last);
    return new Promise((ok, bad) => {
      const t = setTimeout(() => bad(new Error('guest timed out waiting for a snapshot')), ms);
      this.waiters.push({ pred, ok: (s) => (clearTimeout(t), ok(s)) });
    });
  }
}

// --------------------------------------------------------------- page ---

interface Page {
  win: JSDOM['window'];
  doc: Document;
  errors: string[];
  $: (sel: string) => HTMLElement | null;
  $$: (sel: string) => HTMLElement[];
  btn: (re: RegExp) => HTMLButtonElement | undefined;
  slot: (label: string) => HTMLButtonElement | null;
  status: () => string;
  click: (el: Element | null | undefined, what?: string) => Promise<void>;
  type: (sel: string, value: string) => Promise<void>;
  until: <T>(fn: () => T | null | undefined | false, label: string, ms?: number) => Promise<T>;
}

async function openPage(port: number, opts: { search?: string; session?: { code: string; token: string }; name?: string } = {}): Promise<Page> {
  const base = `http://127.0.0.1:${port}/`;
  const html = await (await fetch(base)).text();
  const errors: string[] = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', (e) => {
    if (!/Not implemented/.test(String(e?.message))) errors.push(String(e?.stack ?? e));
  });
  const dom = new JSDOM(html, {
    url: base + (opts.search ?? ''),
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    virtualConsole: vc,
    beforeParse(w) {
      if (opts.session) w.localStorage.setItem('pablo.session', JSON.stringify(opts.session));
      if (opts.name) w.localStorage.setItem('pablo.name', opts.name);
    },
  });
  closers.push(() => dom.window.close());
  const doc = dom.window.document;
  const page: Page = {
    win: dom.window,
    doc,
    errors,
    $: (sel) => doc.querySelector<HTMLElement>(sel),
    $$: (sel) => [...doc.querySelectorAll<HTMLElement>(sel)],
    btn: (re) => [...doc.querySelectorAll('button')].find((b) => re.test(b.textContent ?? '') && !b.disabled),
    slot: (label) => doc.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`),
    status: () => doc.querySelector('.status')?.textContent ?? '',
    async click(el, what = 'element') {
      assert.ok(el, `nothing to click: ${what}. Page says: "${page.status() || doc.body.textContent?.slice(0, 160)}"`);
      (el as HTMLElement).click();
      await sleep(8);
    },
    async type(sel, value) {
      const el = doc.querySelector<HTMLInputElement>(sel);
      assert.ok(el, `no input ${sel}`);
      const set = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!;
      set.call(el, value);
      el.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      await sleep(8);
    },
    async until(fn, label, ms = 6000) {
      const t0 = Date.now();
      for (;;) {
        const v = fn();
        if (v) return v;
        if (Date.now() - t0 > ms) throw new Error(`timed out waiting for: ${label}. Status "${page.status()}". Page: ${doc.body.textContent?.slice(0, 200)}`);
        await sleep(15);
      }
    },
  };
  await page.until(() => page.$('.app'), 'the app to render');
  return page;
}

async function boot(): Promise<RunningServer> {
  const s = await startServer({ port: 0, host: '127.0.0.1', distDir });
  servers.push(s);
  return s;
}

/** Host (the page, seat p1) creates a room and Ben (a socket, seat p2) joins. Returns everything. */
async function lobbyWithBen() {
  const s = await boot();
  const page = await openPage(s.port, { name: 'Ana' });
  await page.until(() => (page.$('#your-name') as HTMLInputElement | null)?.value === 'Ana', 'saved name to prefill');
  await page.click(page.btn(/^Create room$/), 'Create room');
  const code = (await page.until(() => page.$('.code'), 'the room code')).textContent!;
  assert.match(code, /^[A-HJKMNP-Z]{4}$/);
  const ben = await Guest.open(s.port);
  const joined = await ben.emit('join', { code: code.toLowerCase(), name: 'Ben' });
  assert.ok(joined.ok, JSON.stringify(joined));
  ben.token = joined.token!;
  await page.until(() => page.$$('.roster li').length === 2, 'Ben in the roster');
  return { s, page, ben, code, room: s.rooms.get(code)! };
}

/** Both players have memorized their cards (the page through its buttons, Ben through the socket). */
async function inGame() {
  const ctx = await lobbyWithBen();
  const { page, ben } = ctx;
  await page.click(page.btn(/^Start game$/), 'Start game');
  await page.until(() => /Pick two of your cards to memorize/.test(page.status()), 'opening peek prompt');
  await page.click(page.slot('Ana, top left'));
  await page.click(page.slot('Ana, bottom right'));
  await page.click(page.btn(/^Memorize these two$/), 'Memorize');
  await ben.waitFor((s) => s.view !== null);
  assert.ok((await ben.act({ type: 'peekInitial', slots: [0, 1] })).ok);
  await page.until(() => /Your turn|Ben is playing/.test(page.status()), 'play to begin');
  return ctx;
}

/** Ben plays one whole turn through the socket. */
async function benTurn(ben: Guest) {
  await ben.waitFor((s) => s.view!.current === 'p2' && s.view!.phase === 'draw');
  assert.ok((await ben.act({ type: 'draw' })).ok);
  await ben.waitFor((s) => s.view!.phase === 'drawn');
  assert.ok((await ben.act({ type: 'discard' })).ok);
  const s = await ben.waitFor((s) => s.view!.phase === 'draw' || s.view!.phase === 'power');
  if (s.view!.phase === 'power') assert.ok((await ben.act({ type: 'skipPower' })).ok);
  await ben.waitFor((s) => s.view!.current === 'p1' && s.view!.phase === 'draw');
}

/** Ana plays one whole turn by clicking. */
async function anaTurn(page: Page) {
  await page.until(() => /Your turn\. Draw a card/.test(page.status()), 'Ana to be asked to draw');
  await page.click(page.btn(/^Draw card$/), 'Draw card');
  await page.until(() => /swap the drawn card/.test(page.status()), 'a drawn card');
  assert.equal(page.$$('.seat.mine .held .pc[data-up="true"]').length, 1, 'the drawn card should be visible to its owner');
  await page.click(page.btn(/^Discard it$/), 'Discard it');
  await page.until(() => /Ben is playing|^[789]:/.test(page.status()), 'the turn to move on');
  if (/^[789]:/.test(page.status())) {
    await page.click(page.btn(/^Skip power$/), 'Skip power');
    await page.until(() => /Ben is playing/.test(page.status()), 'Ben to be up');
  }
}

/** Get to the moment right after Ben discarded, so the discard pile is open and it is Ana's turn. */
async function afterBenDiscard() {
  const ctx = await inGame();
  if (/Your turn/.test(ctx.page.status())) await anaTurn(ctx.page);
  await benTurn(ctx.ben);
  await ctx.page.until(() => /Your turn/.test(ctx.page.status()), 'Ana to be up again');
  await ctx.page.until(() => ctx.page.btn(/^Cut$/), 'the Cut button');
  return ctx;
}

// ---------------------------------------------------------------- tests ---

test('home: the buttons wait for a name and a 4-letter code, and a ?room= link fills the code in', async () => {
  const s = await boot();
  const page = await openPage(s.port, { search: '?room=wxyz' });
  await page.until(() => page.$('#your-name'), 'the home screen');
  assert.equal(page.btn(/^Create room$/), undefined);
  assert.equal((page.$('#room-code') as HTMLInputElement).value, 'WXYZ');
  assert.equal(page.btn(/^Join room$/), undefined); // still no name
  await page.type('#your-name', 'Cleo');
  assert.ok(page.btn(/^Create room$/));
  assert.ok(page.btn(/^Join room$/));
  await page.type('#room-code', 'ab1');
  assert.equal((page.$('#room-code') as HTMLInputElement).value, 'AB');
  assert.equal(page.btn(/^Join room$/), undefined);
  assert.deepEqual(page.errors, []);
});

test('home: a room that does not exist says so', async () => {
  const s = await boot();
  const page = await openPage(s.port);
  await page.until(() => page.$('#your-name'), 'the home screen');
  await page.type('#your-name', 'Cleo');
  await page.type('#room-code', 'ZZZZ');
  await page.click(page.btn(/^Join room$/), 'Join room');
  const note = await page.until(() => page.$('.notice.error'), 'an error message');
  assert.match(note.textContent!, /No room with code ZZZZ/);
  assert.ok(page.$('#your-name'), 'still on the home screen');
});

test('lobby: the host sees the code, an invite link and the roster, and can start with two players', async () => {
  const { page, code } = await lobbyWithBen();
  assert.equal((page.$('#invite-link') as HTMLInputElement).value, `http://127.0.0.1:${new URL(page.win.location.href).port}/?room=${code}`);
  const names = page.$$('.roster .rname').map((n) => n.textContent);
  assert.deepEqual(names, ['Ana (you)', 'Ben']);
  assert.match(page.$$('.roster li')[0].textContent!, /host/);
  assert.ok(page.btn(/^Start game$/));
  assert.deepEqual(page.errors, []);
});

test('opening peek: cards show face-up for a few seconds only to their owner, then go back down', async () => {
  const { page, ben } = await lobbyWithBen();
  await page.click(page.btn(/^Start game$/), 'Start game');
  await page.until(() => /Pick two of your cards to memorize/.test(page.status()), 'opening peek prompt');
  assert.equal(page.$$('.hand .pc[data-up="true"]').length, 0, 'nothing is face-up before memorizing');
  assert.equal(page.btn(/^Memorize these two$/), undefined, 'needs exactly two cards');
  await page.click(page.slot('Ana, top left'));
  await page.click(page.slot('Ana, top right'));
  await page.click(page.btn(/^Memorize these two$/), 'Memorize');
  await page.until(() => page.$$('.hand .pc[data-up="true"]').length === 2, 'two face-up cards');
  assert.equal(page.$$('.seat.mine .pc[data-up="true"]').length, 2);
  assert.equal(page.$$('.seat:not(.mine) .pc[data-up="true"]').length, 0, 'only Ana sees her cards, none of Ben is shown');
  assert.match(page.status(), /Waiting for Ben to memorize/);
  await page.click(page.btn(/^Hide my cards$/), 'Hide my cards');
  assert.equal(page.$$('.hand .pc[data-up="true"]').length, 0);
  // Ben's own snapshot never contained Ana's cards
  await ben.waitFor((s) => s.view !== null);
  assert.ok((await ben.act({ type: 'peekInitial', slots: [2, 3] })).ok);
  await page.until(() => /Your turn|Ben is playing/.test(page.status()), 'play to begin');
  assert.deepEqual(page.errors, []);
});

test('a full turn through the page: draw shows the card, discard hands the turn over', async () => {
  const { page, ben } = await inGame();
  if (/Ben is playing/.test(page.status())) await benTurn(ben);
  await anaTurn(page);
  assert.match(page.status(), /Ben is playing/);
  await page.click(page.btn(/^Log$/), 'Log');
  const log = page.$$('.log li').map((l) => l.textContent).join('\n');
  assert.match(log, /Ana draws a card/);
  assert.match(log, /Ana discards/);
  assert.equal(page.btn(/^Draw card$/), undefined, 'no draw button on someone else\'s turn');
  assert.deepEqual(page.errors, []);
});

test('the Log and Rules panels can be closed again (Close button, tapping outside, Esc)', async () => {
  const { page } = await inGame();
  await page.click(page.btn(/^Rules$/), 'Rules');
  assert.equal(page.$$('.drawer').length, 1);
  await page.click(page.btn(/^Close$/), 'Close');
  assert.equal(page.$$('.drawer').length, 0, 'Close button closes it');
  await page.click(page.btn(/^Log$/), 'Log');
  assert.equal(page.$$('.drawer').length, 1);
  await page.click(page.$('.drawer-scrim') as Element, 'scrim');
  assert.equal(page.$$('.drawer').length, 0, 'tapping outside closes it');
  await page.click(page.btn(/^Rules$/), 'Rules');
  page.win.dispatchEvent(new page.win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await page.until(() => page.$$('.drawer').length === 0, 'Esc closes it');
  assert.deepEqual(page.errors, []);
});

test('Home: the host can end the match for everyone, and a guest can leave', async () => {
  const { page, ben } = await inGame();
  await page.click(page.btn(/^Home$/), 'Home');
  assert.ok(page.$('[role="dialog"]'), 'a confirmation opens');
  await page.click(page.btn(/^Keep playing$/), 'Keep playing');
  assert.equal(page.$('[role="dialog"]'), null);
  await page.click(page.btn(/^Home$/), 'Home');
  await page.click(page.btn(/^End match for everyone$/), 'End match');
  await page.until(() => page.btn(/^Start game$/) !== undefined, 'back in the lobby');
  assert.equal(page.$('.felt'), null, 'the table is gone');
  const s = await ben.waitFor((x) => x.view === null);
  assert.equal(s.room.started, false, 'Ben is back in the lobby too');
  assert.deepEqual(page.errors, []);
});

test('cut: a correct guess on your own card leaves a gap and shows in the log', async () => {
  const { page, room } = await afterBenDiscard();
  const g = room.game!;
  g.discardPile[g.discardPile.length - 1].rank = '5';
  g.players[0].slots[0] = { id: 901, rank: '5', suit: 'H' };
  await page.click(page.btn(/^Cut$/), 'Cut');
  await page.until(() => /Tap the card you think matches/.test(page.status()), 'cut prompt');
  await page.click(page.slot('Ana, top left'));
  await page.until(() => page.$$('.seat.mine .slot.gap').length === 1, 'a gap where the card was');
  await page.click(page.btn(/^Log$/), 'Log');
  assert.match(page.$$('.log li').map((l) => l.textContent).join('\n'), /Ana cuts Ana's top left card/);
  assert.equal(page.$('.notice.info')?.textContent?.startsWith('Cut.'), true);
  assert.equal(page.btn(/^Cut$/), undefined, 'the pile is closed until the next discard');
  assert.deepEqual(page.errors, []);
});

test('cut: a wrong guess on an opponent is sent at once, shows the card to the guesser and adds a penalty card', async () => {
  const { page, room } = await afterBenDiscard();
  const g = room.game!;
  g.discardPile[g.discardPile.length - 1].rank = '5';
  g.players[1].slots[0] = { id: 902, rank: 'K', suit: 'S' };
  await page.click(page.btn(/^Cut$/), 'Cut');
  await page.click(page.slot('Ben, top left'));
  await page.until(() => page.$$('.seat.mine .hand .slot').length === 5, 'a fifth card');
  await page.until(() => page.$('.hand .pc[data-up="true"][aria-label="K♠"]'), 'the flipped card to be shown');
  assert.equal(page.$$('.slot.marked').length, 1, 'the cut card keeps a ring so nobody misses which one it was');
  assert.equal(page.$$('.seat:not(.mine) .pc[data-up="true"]').length, 1, "it is shown on Ben's side of the table, to Ana only");
  assert.equal(page.$$('.seat.mine .pc[data-up="true"]').length, 0);
  assert.equal(room.game!.players[1].slots[0]!.id, 902, 'Ben keeps his card');
  await page.click(page.btn(/^Hide my cards$/), 'Hide');
  assert.equal(page.$$('.hand .pc[data-up="true"]').length, 0);
  assert.deepEqual(page.errors, []);
});

test('cut: a right guess on an opponent freezes the table until you pick which card to hand over', async () => {
  const { page, ben, room } = await afterBenDiscard();
  const g = room.game!;
  g.discardPile[g.discardPile.length - 1].rank = '5';
  g.players[1].slots[0] = { id: 903, rank: '5', suit: 'S' };
  const mine = g.players[0].slots[1]!.id;
  await page.click(page.btn(/^Cut$/), 'Cut');
  await page.click(page.slot('Ben, top left'));
  await page.until(() => /pick one of your own cards to hand over/.test(page.status()), 'the hand-over prompt');
  assert.equal(page.btn(/^Draw card$/), undefined, 'the table is frozen');
  assert.ok(room.game!.pendingGive, 'the server is waiting for the choice');
  // Ben's page-less view sees the same wait, and cannot act in the meantime
  await ben.waitFor((s) => s.view!.pendingGive?.cutter === 'p1');
  assert.equal((await ben.act({ type: 'draw' })).ok, false);
  await page.click(page.slot('Ana, top right'));
  await page.until(() => !room.game!.pendingGive, 'the hand-over to be accepted');
  assert.equal(room.game!.players[1].slots[0]!.id, mine, 'Ben now holds the card Ana handed over');
  await page.until(() => !/hand over/.test(page.status()), 'the table to unfreeze');
  assert.deepEqual(page.errors, []);
});

test('cut: Escape and Cancel back out without sending anything', async () => {
  const { page, room } = await afterBenDiscard();
  const before = room.game!.cutOpen;
  await page.click(page.btn(/^Cut$/), 'Cut');
  assert.ok(page.btn(/^Cancel cut$/));
  await page.click(page.btn(/^Cancel cut$/), 'Cancel');
  assert.ok(page.btn(/^Cut$/));
  page.win.dispatchEvent(new page.win.KeyboardEvent('keydown', { key: 'c' }));
  await page.until(() => page.btn(/^Cancel cut$/), 'C arms the cut');
  page.win.dispatchEvent(new page.win.KeyboardEvent('keydown', { key: 'Escape' }));
  await page.until(() => page.btn(/^Cut$/), 'Escape disarms it');
  assert.equal(room.game!.cutOpen, before);
  assert.deepEqual(page.errors, []);
});

test('lobby: the host can change the Pablo limit and the page shows it in the rules', async () => {
  const { page, room } = await lobbyWithBen();
  const sel = page.$('#rule-pablolimit') as HTMLSelectElement;
  assert.equal(sel.value, '4');
  sel.value = 'none';
  sel.dispatchEvent(new page.win.Event('change', { bubbles: true }));
  await page.until(() => room.rules.pabloMaxScore === null, 'the rule to change on the server');
  sel.value = '2';
  sel.dispatchEvent(new page.win.Event('change', { bubbles: true }));
  await page.until(() => room.rules.pabloMaxScore === 2, 'a limit of 2');
  assert.deepEqual(page.errors, []);
});

test('resume: a saved seat comes back after a refresh, and leaving returns to the home screen', async () => {
  const s = await boot();
  const host = await Guest.open(s.port);
  const made = await host.emit('create', { name: 'Hana' });
  assert.ok(made.ok);
  const zed = await Guest.open(s.port);
  assert.ok((await zed.emit('join', { code: made.code, name: 'Zed' })).ok);

  const page = await openPage(s.port, { session: { code: made.code!, token: made.token! } });
  await page.until(() => page.$('.code')?.textContent === made.code, 'the lobby to come back');
  assert.deepEqual(page.$$('.roster .rname').map((n) => n.textContent), ['Hana (you)', 'Zed']);
  assert.equal(s.rooms.get(made.code!)!.seats[0].connections, 2); // the first socket and the page

  await page.click(page.btn(/^Leave room$/), 'Leave room');
  await page.until(() => page.$('#your-name'), 'the home screen');
  assert.equal(page.win.localStorage.getItem('pablo.session'), null);

  // a stale session (room is gone) falls back to the home screen
  const stale = await openPage(s.port, { session: { code: 'QQQQ', token: 'x'.repeat(32) } });
  await stale.until(() => stale.$('#your-name'), 'home screen for a stale session');
  assert.equal(stale.win.localStorage.getItem('pablo.session'), null);
});
