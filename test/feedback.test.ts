import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer, type RunningServer } from '../src/server/index';
import { formatFeedback, parseFeedback, RateLimit } from '../src/server/feedback';

const open: RunningServer[] = [];
const hooks: Server[] = [];
after(async () => {
  for (const s of open) await s.close();
  for (const h of hooks) await new Promise((r) => h.close(r));
});

function fakeWebhook() {
  const got: { body: any }[] = [];
  const srv = createServer((req, res) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => {
      got.push({ body: JSON.parse(data) });
      res.writeHead(204).end();
    });
  });
  hooks.push(srv);
  return new Promise<{ url: string; got: typeof got }>((ok) => srv.listen(0, '127.0.0.1', () => ok({ url: `http://127.0.0.1:${(srv.address() as { port: number }).port}/hook`, got })));
}

const post = (base: string, body: unknown, raw = false) =>
  fetch(`${base}/feedback`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: raw ? (body as string) : JSON.stringify(body) });

test('feedback: pure checks clean the message and format it for chat', () => {
  assert.equal(typeof parseFeedback({ message: 'a' }), 'string', 'too short is refused');
  assert.equal(typeof parseFeedback(null), 'string');
  const f = parseFeedback({ kind: 'weird', message: '  The cut\u0000 button is stuck  ', contact: 'x'.repeat(200), context: 'Android app' });
  assert.ok(typeof f !== 'string');
  assert.equal((f as { kind: string }).kind, 'other');
  assert.equal((f as { message: string }).message, 'The cut button is stuck');
  assert.equal((f as { contact: string }).contact.length, 80);
  const text = formatFeedback(f as never, new Date('2026-12-21T18:30:00Z'));
  assert.match(text, /^\*\*Feedback\*\* \(2026-12-21 18:30 UTC\)\nThe cut button is stuck/);
  const rl = new RateLimit(2, 1000);
  assert.deepEqual([rl.allow('a', 0), rl.allow('a', 1), rl.allow('a', 2), rl.allow('b', 2), rl.allow('a', 1500)], [true, true, false, true, true]);
});

test('feedback: it is stored in a file and forwarded to the webhook, with mentions switched off', async () => {
  const hook = await fakeWebhook();
  const file = join(mkdtempSync(join(tmpdir(), 'pablo-fb-')), 'feedback.jsonl');
  const s = await startServer({ port: 0, host: '127.0.0.1', feedbackWebhook: hook.url, feedbackFile: file });
  open.push(s);
  const base = `http://127.0.0.1:${s.port}`;
  const pre = await fetch(`${base}/feedback`, { method: 'OPTIONS' });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('access-control-allow-origin'), '*');
  const r = await post(base, { kind: 'bug', message: 'Hello @everyone the Home button is hidden', contact: 'Ana', context: 'Android app, 390x780' });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('access-control-allow-origin'), '*');
  assert.deepEqual(await r.json(), { ok: true });
  assert.equal(hook.got.length, 1);
  assert.match(hook.got[0].body.content, /\*\*Bug\*\*[\s\S]*Home button is hidden[\s\S]*From: Ana[\s\S]*Android app, 390x780/);
  assert.deepEqual(hook.got[0].body.allowed_mentions, { parse: [] });
  const line = JSON.parse(readFileSync(file, 'utf8').trim());
  assert.equal(line.kind, 'bug');
  assert.equal(line.contact, 'Ana');
});

test('feedback: bad input, big input and floods are turned away, and a dead webhook does not fail the sender', async () => {
  const s = await startServer({ port: 0, host: '127.0.0.1', feedbackWebhook: 'http://127.0.0.1:1/nothing', feedbackRateMax: 4 });
  open.push(s);
  const base = `http://127.0.0.1:${s.port}`;
  assert.equal((await post(base, { message: 'hi' })).status, 400);
  assert.equal((await post(base, 'not json', true)).status, 400);
  assert.equal((await post(base, { message: 'x'.repeat(9000) })).status, 413);
  assert.equal((await fetch(`${base}/feedback`)).status, 405);
  const ok = await post(base, { message: 'This still works with no webhook listening' });
  assert.equal(ok.status, 200, 'the webhook failing is our problem, not the tester’s');
  assert.equal((await post(base, { message: 'one more good message' })).status, 429, 'the fifth request in the window is refused');
});

test('feedback: when Discord answers 429 the server waits and tries again', async () => {
  let calls = 0;
  const got: any[] = [];
  const srv = createServer((req, res) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => {
      calls++;
      if (calls === 1) { res.writeHead(429, { 'Retry-After': '0.2', 'Content-Type': 'application/json' }); res.end('{"message":"You are being rate limited."}'); return; }
      got.push(JSON.parse(data));
      res.writeHead(204); res.end();
    });
  });
  hooks.push(srv);
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(srv.address() as any).port}/hook`;
  const s = await startServer({ port: 0, host: '127.0.0.1', feedbackWebhook: url });
  open.push(s);
  const r = await post(`http://127.0.0.1:${s.port}`, { kind: 'idea', message: 'Retry me please' });
  assert.equal(r.status, 200);
  assert.equal(calls, 2, 'one refusal, then one success');
  assert.match(got[0].content, /Retry me please/);
});

test('feedback: it also reaches ntfy, and a long Discord block is not retried', async () => {
  const ntfy: { headers: any; body: string }[] = [];
  const n = createServer((req, res) => {
    let d = ''; req.on('data', (c) => (d += c));
    req.on('end', () => { ntfy.push({ headers: req.headers, body: d }); res.writeHead(200); res.end('{}'); });
  });
  hooks.push(n);
  await new Promise<void>((r) => n.listen(0, '127.0.0.1', r));
  let discordCalls = 0;
  const d = createServer((req, res) => { discordCalls++; req.resume(); res.writeHead(429, { 'Retry-After': '2777' }); res.end('{"message":"blocked"}'); });
  hooks.push(d);
  await new Promise<void>((r) => d.listen(0, '127.0.0.1', r));
  const s = await startServer({ port: 0, host: '127.0.0.1', feedbackWebhook: `http://127.0.0.1:${(d.address() as any).port}/h`, feedbackNtfy: `http://127.0.0.1:${(n.address() as any).port}/topic` });
  open.push(s);
  const t0 = Date.now();
  const r = await post(`http://127.0.0.1:${s.port}`, { kind: 'bug', message: 'Reaches the phone anyway' });
  assert.equal(r.status, 200);
  assert.equal(discordCalls, 1, 'a 2777 s block is not retried');
  assert.ok(Date.now() - t0 < 3000);
  assert.equal(ntfy.length, 1);
  assert.match(ntfy[0].body, /Reaches the phone anyway/);
  assert.equal(ntfy[0].headers.title, 'Pablo feedback (bug)');
});
