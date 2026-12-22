// Drives the real built UI (dist/pablo.html) in jsdom with a bot that only uses the DOM, the way a person would.
// Checks: games finish, nothing throws, face-down cards never show a face (outside God view and private sheets).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM, VirtualConsole } from 'jsdom';

const html = readFileSync(new URL('../dist/pablo.html', import.meta.url), 'utf8');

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

const tick = () => new Promise<void>((r) => setTimeout(r, 2));

interface Session {
  doc: Document;
  errors: string[];
  click(el: Element | null | undefined): Promise<void>;
  btn(re: RegExp): HTMLButtonElement | undefined;
  all(sel: string): HTMLElement[];
  text(sel: string): string;
}

async function open(seed: number): Promise<Session> {
  const errors: string[] = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', (e) => errors.push(String(e?.stack ?? e)));
  vc.on('error', (...a) => errors.push(a.join(' ')));
  const dom = new JSDOM(html, {
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    virtualConsole: vc,
    beforeParse(w) {
      w.Math.random = rngFn(seed);
    },
  });
  const doc = dom.window.document;
  await new Promise<void>((r) => setTimeout(r, 40)); // React paints its first frame asynchronously
  assert.ok(doc.querySelector('.app'), 'the app did not render');
  return {
    doc,
    errors,
    async click(el) {
      assert.ok(el, 'tried to click something that is not on screen');
      (el as HTMLElement).click();
      await tick();
    },
    btn: (re) => [...doc.querySelectorAll('button')].find((b) => re.test(b.textContent ?? '') && !b.disabled) as HTMLButtonElement | undefined,
    all: (sel) => [...doc.querySelectorAll<HTMLElement>(sel)],
    text: (sel) => doc.querySelector(sel)?.textContent ?? '',
  };
}

async function startGame(s: Session, players: number): Promise<void> {
  if (players !== 2) await s.click(s.btn(new RegExp(`^${players}$`)));
  await s.click(s.btn(/^Deal the cards$/));
}

/** One decision, made from what is on screen. Returns false when the game is over. */
async function step(s: Session, rnd: () => number, st: { turns: number; pabloCalled: boolean }): Promise<boolean> {
  const { doc } = s;
  const dialog = doc.querySelector('[role=dialog]');
  if (dialog) {
    const b = s.btn(/^Hide cards$/) ?? s.btn(/^I'm /) ?? s.btn(/^Never mind$/);
    await s.click(b);
    return true;
  }
  const status = s.text('.status');
  if (/Game over/.test(status)) return false;

  // privacy: no face-up card may appear in a hand unless God view is on
  assert.equal(s.all('.players .card.face').length, 0, 'a face-down card leaked a face');

  if (/pick two of your cards to memorize/.test(status)) {
    const who = status.split(':')[0];
    await s.click(doc.querySelector(`button[aria-label="${who}, top left"]`));
    await s.click(doc.querySelector(`button[aria-label="${who}, bottom right"]`));
    await s.click(s.btn(/^Peek at these 2 cards$/));
    return true;
  }

  // a player in cut mode
  if (/pick the card you think matches/.test(status) || /pick one of your own cards to hand over/.test(status)) {
    const slots = s.all('.slot.can');
    assert.ok(slots.length > 0, 'cut mode with nothing to click');
    await s.click(slots[Math.floor(rnd() * slots.length)]);
    return true;
  }

  // sometimes try a cut
  if (rnd() < 0.18 && s.btn(/^Cut$/)) {
    await s.click(s.btn(/^Cut$/));
    const choices = s.all('.choices button');
    await s.click(choices[Math.floor(rnd() * choices.length)]);
    return true;
  }

  const draw = s.btn(/^Draw card$/);
  if (draw) {
    st.turns++;
    const call = s.btn(/^Call PABLO$/);
    if (call && !st.pabloCalled && st.turns > 6 && rnd() < 0.12) {
      st.pabloCalled = true;
      await s.click(call);
      assert.ok(s.btn(/^Draw card$/), 'calling Pablo must not use up the turn');
      return true;
    }
    await s.click(draw);
    return true;
  }

  if (s.btn(/^Discard it$/)) {
    if (rnd() < 0.5) {
      await s.click(s.btn(/^Look at my card$/));
      assert.equal(s.all('.table .card.face').length >= 1, true, 'looking at the held card should show it');
    }
    if (rnd() < 0.55) {
      await s.click(s.btn(/^Discard it$/));
    } else {
      const mine = s.all('.player.turn .slot.can');
      await s.click(mine[Math.floor(rnd() * mine.length)]);
    }
    return true;
  }

  const power = /: ([789])\./.exec(status)?.[1];
  if (power) {
    const usable = s.all('.slot.can');
    if (power === '7' && usable.length) await s.click(s.all('.player.turn .slot.can')[0]);
    else if (power === '8' && usable.length) await s.click(s.all('.player:not(.turn) .slot.can')[0]);
    else if (power === '9' && usable.length >= 2) {
      await s.click(usable[0]);
      await s.click(s.all('.slot.can')[usable.length - 1]);
      await s.click(s.btn(/^Swap these 2 cards$/));
    } else await s.click(s.btn(/^Skip power$/));
    return true;
  }

  assert.fail(`bot is stuck. Status: "${status}"`);
}

async function playToEnd(seed: number, players: number, handoff: boolean): Promise<Session> {
  const s = await open(seed);
  const rnd = rngFn(seed * 7919);
  await startGame(s, players);
  if (handoff) await s.click(s.doc.querySelector('#t-handoff'));
  const st = { turns: 0, pabloCalled: false };
  for (let i = 0; i < 4000; i++) {
    if (!(await step(s, rnd, st))) {
      assert.deepEqual(s.errors, [], 'script errors');
      return s;
    }
  }
  assert.fail(`game ${seed} did not finish`);
}

test('setup screen: deals, then asks the first player to take the device', async () => {
  const s = await open(1);
  assert.match(s.text('.wordmark'), /PABLO/);
  await startGame(s, 3);
  assert.match(s.text('[role=dialog] h2'), /Pass the device to Ana/);
  assert.equal(s.all('.players .player').length, 3);
  assert.equal(s.all('.players .slot').length, 12);
  assert.equal(s.all('.players .card.face').length, 0);
});

test('opening peek: reveals exactly two faces to the right player, then hides them', async () => {
  const s = await open(2);
  await startGame(s, 2);
  await s.click(s.btn(/^I'm Ana$/));
  assert.equal(s.btn(/^Peek at these 2 cards$/), undefined); // disabled until two are picked
  await s.click(s.doc.querySelector('button[aria-label="Ana, top left"]'));
  await s.click(s.doc.querySelector('button[aria-label="Ana, top right"]'));
  await s.click(s.btn(/^Peek at these 2 cards$/));
  assert.equal(s.all('[role=dialog] .card.face').length, 2);
  assert.equal(s.all('[role=dialog] .card.back').length, 2);
  await s.click(s.btn(/^Hide cards$/));
  assert.match(s.text('[role=dialog] h2'), /Pass the device to Ben/);
  assert.equal(s.all('.card.face').length, 0);
});

test('God view labels every face-down card, and can be switched off', async () => {
  const s = await open(3);
  await startGame(s, 2);
  await s.click(s.doc.querySelector('#t-god'));
  assert.equal(s.all('.players .god').length, 8);
  await s.click(s.doc.querySelector('#t-god'));
  assert.equal(s.all('.players .god').length, 0);
});

for (const [seed, players, handoff] of [
  [11, 2, false],
  [12, 2, true],
  [13, 3, false],
  [14, 4, false],
  [15, 4, true],
  [16, 3, true],
  [17, 2, false],
  [18, 3, false],
  [19, 4, false],
  [20, 2, false],
  [21, 2, false],
  [22, 3, false],
] as const) {
  test(`bot plays a full ${players}-player game through the UI (seed ${seed}${handoff ? ', hand-off screens on' : ''})`, async () => {
    const s = await playToEnd(seed, players, handoff);
    assert.ok(s.doc.querySelector('.result'), 'result panel');
    assert.ok(s.all('.result .tag.pablo').length >= 1 || s.all('.result .nowinner').length === 1, 'a winner is marked, or the round says nobody won');
    assert.ok(s.all('.result .card.face, .result .hole').length >= players * 1);
    // next game rotates the starter and goes back to a hand-off screen
    await s.click(s.btn(/^Next game/));
    assert.match(s.text('[role=dialog] h2'), /Pass the device to/);
    assert.equal(s.all('.players .card.face').length, 0);
    assert.deepEqual(s.errors, []);
  });
}
