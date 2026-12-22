// The Android app's side of things: the page loaded from the phone (www/index.html, a different origin from
// the server), the server-address screen, cross-origin access, and the small helpers behind them.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM, VirtualConsole } from 'jsdom';
import { startServer, type RunningServer } from '../src/server/index';
import { normalizeServer } from '../src/ui/v2/config';

const root = fileURLToPath(new URL('..', import.meta.url));
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const servers: RunningServer[] = [];
const windows: { close: () => void }[] = [];
after(async () => {
  windows.forEach((w) => w.close());
  for (const s of servers) await s.close();
});
const boot = async (extra: Partial<Parameters<typeof startServer>[0]> = {}) => {
  const s = await startServer({ port: 0, host: '127.0.0.1', distDir: `${root}dist`, ...extra });
  servers.push(s);
  return s;
};

test('addresses: what players type becomes a server origin', () => {
  assert.equal(normalizeServer('pablo.onrender.com'), 'https://pablo.onrender.com');
  assert.equal(normalizeServer('  https://pablo.example.com/ '), 'https://pablo.example.com');
  assert.equal(normalizeServer('192.168.1.20:3000'), 'http://192.168.1.20:3000');
  assert.equal(normalizeServer('localhost:3000'), 'http://localhost:3000');
  assert.equal(normalizeServer('my-pc.local:3000'), 'http://my-pc.local:3000');
  assert.equal(normalizeServer('10.0.2.2:3000/some/path?x=1'), 'http://10.0.2.2:3000');
  assert.equal(normalizeServer('http://pablo.example.com'), 'http://pablo.example.com');
  assert.equal(normalizeServer(''), null);
  assert.equal(normalizeServer('   '), null);
  assert.equal(normalizeServer('ftp://files.example.com'), null);
  assert.equal(normalizeServer('not an address at all'), null);
});

test('server: health check, manifest and icons are reachable, and any origin may talk to it', async () => {
  const s = await boot();
  const base = `http://127.0.0.1:${s.port}`;
  const h = await fetch(`${base}/healthz`);
  assert.equal(await h.text(), 'ok');
  assert.equal(h.headers.get('access-control-allow-origin'), '*');
  const m = await fetch(`${base}/manifest.webmanifest`);
  assert.match(m.headers.get('content-type') ?? '', /manifest\+json/);
  const manifest = await m.json();
  assert.equal(manifest.display, 'standalone');
  for (const icon of ['/icon-192.png', '/icon-512.png']) {
    const r = await fetch(base + icon);
    assert.equal(r.headers.get('content-type'), 'image/png');
    assert.deepEqual([...new Uint8Array(await r.arrayBuffer()).slice(1, 4)], [0x50, 0x4e, 0x47]);
  }
  // The card art is served from /art, and only plain file names are accepted.
  for (const f of ['back', 'joker', 'k-d', 'av-fox', 'felt', 'wordmark']) {
    const r = await fetch(`${base}/art/${f}.webp`);
    assert.equal(r.status, 200, f);
    assert.equal(r.headers.get('content-type'), 'image/webp');
  }
  assert.equal((await fetch(`${base}/art/..%2Fserver.cjs`)).status, 404);
  assert.equal((await fetch(`${base}/art/missing.webp`)).status, 404);
  // The app page's origin is the phone itself, so the socket handshake must allow other origins.
  const poll = await fetch(`${base}/socket.io/?EIO=4&transport=polling`, { headers: { Origin: 'https://localhost' } });
  assert.equal(poll.headers.get('access-control-allow-origin'), '*');
  assert.equal((await fetch(`${base}/nope.png`)).status, 404);
});

interface AppPage {
  doc: Document;
  win: JSDOM['window'];
  errors: string[];
  until: <T>(fn: () => T | null | undefined | false, label: string, ms?: number) => Promise<T>;
  click: (el: Element | null | undefined) => Promise<void>;
  type: (sel: string, v: string) => Promise<void>;
  btn: (re: RegExp) => HTMLButtonElement | undefined;
}

/** The app's own page, as the phone loads it: origin https://localhost, config.js decides the default server. */
async function openApp(defaultServer: string, saved?: string): Promise<AppPage> {
  const html = readFileSync(`${root}www/index.html`, 'utf8').replace('<script src="config.js"></script>', `<script>window.PABLO_APP={server:${JSON.stringify(defaultServer)}}</script>`);
  assert.ok(html.includes('PABLO_APP'), 'the app page loads config.js');
  const errors: string[] = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', (e) => {
    if (!/Not implemented/.test(String(e?.message))) errors.push(String(e?.stack ?? e));
  });
  const dom = new JSDOM(html, {
    url: 'https://localhost/',
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    virtualConsole: vc,
    beforeParse(w) {
      (w as unknown as { fetch: typeof fetch }).fetch = (u: RequestInfo | URL, i?: RequestInit) => fetch(u, i);
      if (saved) w.localStorage.setItem('pablo.server', saved);
      w.localStorage.setItem('pablo.name', 'Ana');
    },
  });
  windows.push(dom.window);
  const doc = dom.window.document;
  const page: AppPage = {
    doc,
    win: dom.window,
    errors,
    until: async (fn, label, ms = 6000) => {
      const t0 = Date.now();
      for (;;) {
        const v = fn();
        if (v) return v;
        if (Date.now() - t0 > ms) throw new Error(`timed out: ${label}. Page: ${doc.body.textContent?.slice(0, 220)}`);
        await sleep(15);
      }
    },
    click: async (el) => {
      assert.ok(el, 'nothing to click');
      (el as HTMLElement).click();
      await sleep(8);
    },
    type: async (sel, v) => {
      const el = doc.querySelector<HTMLInputElement | HTMLTextAreaElement>(sel) as HTMLInputElement | null;
      assert.ok(el, `no input ${sel}`);
      const proto = el.tagName === 'TEXTAREA' ? dom.window.HTMLTextAreaElement.prototype : dom.window.HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, v);
      el.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      await sleep(8);
    },
    btn: (re) => [...doc.querySelectorAll('button')].find((b) => re.test(b.textContent ?? '') && !b.disabled),
  };
  await page.until(() => doc.querySelector('.app'), 'the app to render');
  return page;
}

test('app: with no server it asks for an address, checks it, and then plays', async () => {
  const s = await boot();
  const page = await openApp('');
  await page.until(() => page.doc.querySelector('#server-address'), 'the server screen');
  assert.equal(page.btn(/^Connect$/), undefined, 'nothing to connect to yet');

  await page.type('#server-address', `127.0.0.1:${s.port + 1}`); // nothing listens there
  assert.match(page.doc.body.textContent!, /Will connect to http:\/\/127\.0\.0\.1:/);
  await page.click(page.btn(/^Connect$/));
  await page.until(() => page.doc.querySelector('[role="alert"]'), 'a clear error for a dead address', 9000);
  assert.match(page.doc.querySelector('[role="alert"]')!.textContent!, /No answer/);

  await page.type('#server-address', `127.0.0.1:${s.port}`);
  await page.click(page.btn(/^Connect$/));
  await page.until(() => page.doc.querySelector('#your-name'), 'the home screen after connecting');
  assert.match(page.doc.querySelector('.serverline')!.textContent!, new RegExp(`127\\.0\\.0\\.1:${s.port}`));
  assert.equal(page.win.localStorage.getItem('pablo.server'), `http://127.0.0.1:${s.port}`);

  await page.until(() => (page.doc.querySelector('#your-name') as HTMLInputElement).value === 'Ana', 'saved name');
  await page.until(() => page.btn(/^Create room$/), 'Create room to become available (socket connected across origins)');
  await page.click(page.btn(/^Create room$/));
  const code = (await page.until(() => page.doc.querySelector('.code'), 'a room')).textContent!;
  const link = (page.doc.querySelector('#invite-link') as HTMLInputElement).value;
  assert.equal(link, `http://127.0.0.1:${s.port}/?room=${code}`, 'the invite points at the server, not at the phone');
  assert.deepEqual(page.errors, []);
});

test('app: a baked-in default server skips the setup, and the address can be changed later', async () => {
  const s = await boot();
  const url = `http://127.0.0.1:${s.port}`;
  const page = await openApp(url);
  await page.until(() => page.doc.querySelector('#your-name'), 'home straight away');
  assert.equal(page.doc.querySelector('#server-address'), null);
  await page.until(() => page.btn(/^Create room$/), 'connected');
  await page.click(page.btn(/^Change server$/));
  await page.until(() => page.doc.querySelector('#server-address'), 'the server screen again');
  assert.equal((page.doc.querySelector('#server-address') as HTMLInputElement).value, url);
  await page.click(page.btn(/^Cancel$/));
  await page.until(() => page.doc.querySelector('#your-name'), 'back to home');
  assert.ok(page.doc.querySelector('a[href="./pablo.html"]'), 'the one-phone mode is offered');
  assert.deepEqual(page.errors, []);
});

test('app: a saved server wins over the default, and the browser version never shows the server screen', async () => {
  const a = await boot();
  const b = await boot();
  const page = await openApp(`http://127.0.0.1:${a.port}`, `http://127.0.0.1:${b.port}`);
  await page.until(() => page.btn(/^Create room$/), 'connected');
  assert.match(page.doc.querySelector('.serverline')!.textContent!, new RegExp(String(b.port)));

  const web = new JSDOM(readFileSync(`${root}dist/online.html`, 'utf8'), { url: `http://127.0.0.1:${a.port}/`, runScripts: 'dangerously', pretendToBeVisual: true });
  windows.push(web.window);
  await sleep(300);
  assert.equal(web.window.document.querySelector('#server-address'), null);
  assert.ok(web.window.document.querySelector('#your-name'));
});

test('tutorial: a guided game against the coach teaches memorize, draw, a 7, a cut and Pablo', async () => {
  const s = await boot();
  const page = await openApp(`http://127.0.0.1:${s.port}`);
  await page.until(() => page.btn(/^Learn to play/), 'the Learn to play button');
  await page.click(page.btn(/^Learn to play/));
  const title = () => page.doc.querySelector('.coach-head strong')?.textContent;
  assert.equal(title(), 'Welcome to Pablo');
  // Nothing can be played before the guide says so.
  await page.click(page.btn(/^Start$/));
  assert.equal(title(), '1. Memorize');
  const mine = () => [...page.doc.querySelectorAll<HTMLElement>('.seat.mine .slot')];
  await page.until(() => mine().length === 4, 'four cards');
  await page.click(mine()[1]);
  await page.click(mine()[2]);
  await page.click(page.btn(/^Memorize these two$/));
  await page.until(() => title() === '2. Your turn', 'step 2');
  await page.until(() => page.btn(/^Draw card$/), 'the draw button');
  await page.click(page.btn(/^Draw card$/));
  await page.until(() => title() === '3. Use or discard', 'step 3');
  assert.match(page.doc.body.textContent!, /7 of hearts/);
  await page.click(page.btn(/^Discard it$/));
  await page.until(() => title() === '4. Peek', 'step 4');
  await page.click(mine()[0]);
  await page.until(() => title() === 'The coach plays', 'the coach turn');
  await page.until(() => title() === '5. Cut!', 'the cut lesson', 9000);
  assert.match(page.doc.body.textContent!, /discarded a 5/);
  await page.click(page.btn(/^Cut$/));
  await page.click(mine()[1]); // the first memorized card is the planted 5 of clubs
  await page.until(() => title() === 'Cut!', 'a successful cut');
  await page.click(page.btn(/^Next$/));
  assert.equal(title(), '6. Calling Pablo');
  await page.click(page.btn(/^Next$/));
  assert.equal(title(), 'You are ready');
  await page.click(page.btn(/^Play with friends$/));
  await page.until(() => page.btn(/^Create room$/), 'the home screen again');
  assert.equal(page.win.localStorage.getItem('pablo.learned'), '1');
  assert.deepEqual(page.errors, []);
});

test('feedback: the dialog sends a message to the server and says thank you', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pablo-fb-'));
  const file = join(dir, 'fb.jsonl');
  const s = await boot({ feedbackFile: file });
  const page = await openApp(`http://127.0.0.1:${s.port}`);
  await page.until(() => page.btn(/^Send feedback$/), 'the feedback button');
  await page.click(page.btn(/^Send feedback$/));
  assert.equal(page.btn(/^Send$/), undefined, 'nothing to send yet');
  await page.type('#feedback-text', 'The Home button covers the Rules button');
  await page.click(page.doc.querySelector('[role="radio"]:nth-child(2)')); // an idea
  await page.click(page.btn(/^Send$/));
  await page.until(() => page.doc.querySelector('.feedback h2')?.textContent === 'Thank you', 'the thank-you');
  const line = JSON.parse(readFileSync(file, 'utf8').trim());
  assert.equal(line.message, 'The Home button covers the Rules button');
  assert.equal(line.kind, 'idea');
  assert.equal(line.contact, 'Ana', 'the saved player name is filled in');
  assert.match(line.context, /Android app|browser/);
  await page.click(page.btn(/^Close$/));
  assert.equal(page.doc.querySelector('[role="dialog"]'), null);
  assert.deepEqual(page.errors, []);
});
