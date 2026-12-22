// Translations: every language is complete, placeholders match, messages and log lines come out translated,
// Arabic turns the page right-to-left, and the picker on the page works.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM, VirtualConsole } from 'jsdom';
import { en } from '../src/ui/v2/lang/en';
import { fr } from '../src/ui/v2/lang/fr';
import { de } from '../src/ui/v2/lang/de';
import { ar } from '../src/ui/v2/lang/ar';
import { getLang, setLang, t, tErr } from '../src/ui/v2/i18n';
import { describe, posName } from '../src/ui/util';
import { cardName } from '../src/ui/v2/cards';
import { startServer, type RunningServer } from '../src/server/index';

const TABLES = { fr, de, ar } as Record<string, Record<string, string>>;
const holes = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join(',');
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

test('i18n: every language has every key, with the same {placeholders} and no empty text', () => {
  for (const [lang, table] of Object.entries(TABLES)) {
    assert.deepEqual(Object.keys(table).sort(), Object.keys(en).sort(), `${lang} has the same keys as English`);
    for (const [k, v] of Object.entries(table)) {
      assert.ok(v.trim().length > 0, `${lang}/${k} is empty`);
      assert.equal(holes(v), holes((en as Record<string, string>)[k]), `${lang}/${k} has different {placeholders}`);
    }
  }
});

test('i18n: the translations are real translations, not copies of the English', () => {
  for (const [lang, table] of Object.entries(TABLES)) {
    const keys = Object.keys(en) as (keyof typeof en)[];
    const same = keys.filter((k) => table[k] === en[k]);
    assert.ok(same.length / keys.length < 0.08, `${lang} copies ${same.length} English strings: ${same.slice(0, 8).join(', ')}`);
  }
  assert.match(ar['home.create'], /[\u0600-\u06FF]/);
});

test('i18n: log lines, positions, card names and errors follow the language', () => {
  try {
    const nm = (id: string) => (id === 'a' ? 'Ana' : 'Ben');
    assert.equal(describe({ type: 'turnStarted', player: 'a' } as never, nm)?.text, "Ana's turn");
    setLang('fr');
    assert.equal(describe({ type: 'turnStarted', player: 'a' } as never, nm)?.text, 'Tour de Ana');
    assert.equal(posName(0), 'en haut à gauche');
    assert.equal(posName(5), 'carte supplémentaire 2');
    assert.equal(tErr("It is not your turn."), "Ce n'est pas votre tour.");
    assert.match(tErr('Ana is choosing a card to hand over. Wait a moment.'), /^Ana choisit une carte/);
    assert.equal(tErr('No room with code ABCD.'), 'Aucune salle avec le code ABCD.');
    assert.equal(tErr('Something nobody translated.'), 'Something nobody translated.', 'unknown messages stay as they are');
    setLang('de');
    assert.equal(describe({ type: 'discarded', player: 'b', card: { id: 1, rank: 'JOKER', suit: null } } as never, nm)?.text, 'Ben legt Joker ab');
    assert.equal(tErr('This game has already started.'), 'Das Spiel hat bereits begonnen.');
    assert.equal(tErr('The game has already started.'), 'Das Spiel hat bereits begonnen.');
    setLang('ar');
    assert.equal(cardName({ id: 1, rank: 'JOKER', suit: null }), 'جوكر');
    assert.equal(t('ev.turn', { p: 'Ali' }), 'دور \u2068Ali\u2069', 'a name is isolated so it can not scramble the Arabic around it');
    assert.equal(t('lobby.count', { n: 3 }), '3 من 4');
    setLang('en');
    assert.equal(tErr('Slow down.'), 'Slow down.');
    assert.equal(t('lobby.count', { n: 3 }), '3 of 4');
  } finally {
    setLang('en');
  }
  assert.equal(getLang(), 'en');
});

// ------------------------------------------------------------ the page ---

const servers: RunningServer[] = [];
const wins: JSDOM['window'][] = [];
after(async () => {
  for (const w of wins) w.close();
  for (const s of servers) await s.close();
});

async function page(opts: { saved?: string; browser?: string[] } = {}) {
  const s = await startServer({ port: 0, host: '127.0.0.1' });
  servers.push(s);
  const base = `http://127.0.0.1:${s.port}/`;
  const html = await (await fetch(base)).text();
  const errors: string[] = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', (e) => {
    if (!/Not implemented/.test(String(e?.message))) errors.push(String(e?.stack ?? e));
  });
  const dom = new JSDOM(html, {
    url: base,
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    virtualConsole: vc,
    beforeParse(w) {
      if (opts.saved) w.localStorage.setItem('pablo.lang', opts.saved);
      if (opts.browser) {
        Object.defineProperty(w.navigator, 'languages', { value: opts.browser, configurable: true });
        Object.defineProperty(w.navigator, 'language', { value: opts.browser[0], configurable: true });
      }
    },
  });
  wins.push(dom.window);
  const doc = dom.window.document;
  for (let i = 0; i < 200 && !doc.querySelector('.home'); i++) await sleep(15);
  assert.ok(doc.querySelector('.home'), 'home screen rendered');
  const text = () => doc.body.textContent ?? '';
  return { dom, doc, errors, text };
}

test('page: English by default, the browser language when it is one of ours, and the saved choice wins', async () => {
  const a = await page();
  assert.equal(a.doc.documentElement.lang, 'en');
  assert.equal(a.doc.documentElement.dir, 'ltr');
  assert.match(a.text(), /Create room/);

  const b = await page({ browser: ['fr-FR', 'en'] });
  assert.equal(b.doc.documentElement.lang, 'fr');
  assert.match(b.text(), /Créer la salle/);

  const c = await page({ browser: ['fr-FR'], saved: 'de' });
  assert.match(c.text(), /Raum erstellen/, 'the saved choice beats the browser language');
  assert.deepEqual([a.errors, b.errors, c.errors], [[], [], []]);
});

test('page: Arabic is right-to-left, and the picker switches and remembers the language', async () => {
  const p = await page({ saved: 'ar' });
  assert.equal(p.doc.documentElement.dir, 'rtl');
  assert.equal(p.doc.documentElement.lang, 'ar');
  assert.match(p.text(), /إنشاء غرفة/);

  const sel = p.doc.querySelector<HTMLSelectElement>('#lang-select')!;
  assert.deepEqual([...sel.options].map((o) => o.textContent), ['English', 'Français', 'Deutsch', 'العربية'], 'each language is named in itself');
  const set = Object.getOwnPropertyDescriptor(p.dom.window.HTMLSelectElement.prototype, 'value')!.set!;
  set.call(sel, 'de');
  sel.dispatchEvent(new p.dom.window.Event('change', { bubbles: true }));
  await sleep(30);
  assert.equal(p.doc.documentElement.dir, 'ltr');
  assert.equal(p.doc.documentElement.lang, 'de');
  assert.match(p.text(), /Raum erstellen/);
  assert.equal(p.dom.window.localStorage.getItem('pablo.lang'), 'de');
  assert.deepEqual(p.errors, []);
});

test('page: the tutorial and the feedback dialog are translated too', async () => {
  const p = await page({ saved: 'fr' });
  const click = async (re: RegExp) => {
    const b = [...p.doc.querySelectorAll('button')].find((x) => re.test(x.textContent ?? '') && !x.disabled);
    assert.ok(b, `no button ${re}`);
    b!.click();
    await sleep(30);
  };
  await click(/Envoyer un avis/);
  assert.match(p.doc.querySelector('.feedback h2')?.textContent ?? '', /Envoyer un avis/);
  assert.match(p.doc.querySelector('.feedback')?.textContent ?? '', /Quelque chose ne marche pas/);
  await click(/^Annuler$/);
  await click(/Apprendre à jouer/);
  assert.match(p.doc.querySelector('.coach')?.textContent ?? '', /Bienvenue dans Pablo/);
  await click(/^Commencer$/);
  assert.match(p.doc.querySelector('.coach')?.textContent ?? '', /1\. Mémoriser/);
  assert.match(p.doc.querySelector('.status')?.textContent ?? '', /Choisissez deux de vos cartes à mémoriser/);
  assert.deepEqual(p.errors, []);
});
