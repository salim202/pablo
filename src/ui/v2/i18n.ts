// Languages: English, French, German, Arabic. The choice is remembered, defaults to the browser language,
// and Arabic flips the page to right-to-left. t() falls back to English, so a missing key never shows a blank.
import { createElement, Fragment, useSyncExternalStore, type ReactNode } from 'react';
import { en, type Key } from './lang/en';
import { fr } from './lang/fr';
import { de } from './lang/de';
import { ar } from './lang/ar';

export type Lang = 'en' | 'fr' | 'de' | 'ar';
export const LANGS: { id: Lang; label: string }[] = [
  { id: 'en', label: 'English' },
  { id: 'fr', label: 'Français' },
  { id: 'de', label: 'Deutsch' },
  { id: 'ar', label: 'العربية' },
];
const TABLES: Record<Lang, Record<string, string>> = { en, fr, de, ar };
const KEY = 'pablo.lang';

function read(): string | null {
  try {
    return window.localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

function detect(): Lang {
  const saved = read();
  if (saved && saved in TABLES) return saved as Lang;
  const nav = typeof navigator !== 'undefined' ? (navigator.languages?.length ? navigator.languages : [navigator.language]) : [];
  for (const l of nav) {
    const code = String(l ?? '').slice(0, 2).toLowerCase();
    if (code in TABLES) return code as Lang;
  }
  return 'en';
}

let current: Lang = typeof window === 'undefined' ? 'en' : detect();
const listeners = new Set<() => void>();

function applyToPage(l: Lang) {
  if (typeof document === 'undefined') return;
  document.documentElement.lang = l;
  document.documentElement.dir = l === 'ar' ? 'rtl' : 'ltr';
}
applyToPage(current);

export const getLang = (): Lang => current;
export const isRtl = (l: Lang = current) => l === 'ar';

export function setLang(l: Lang): void {
  if (l === current) return;
  current = l;
  try {
    window.localStorage.setItem(KEY, l);
  } catch {
    /* blocked storage: the choice just is not remembered */
  }
  applyToPage(l);
  listeners.forEach((f) => f());
}

/** Use a language for this page only, without saving it (the one-phone screen is English only for now). */
export function useLangForThisPageOnly(l: Lang): void {
  current = l;
  applyToPage(l);
}

/** Re-renders the component when the language changes. Returns the language. */
export function useLang(): Lang {
  return useSyncExternalStore(
    (f) => {
      listeners.add(f);
      return () => listeners.delete(f);
    },
    () => current,
    () => 'en' as Lang,
  );
}

// Names typed by players can be in any script. In a right-to-left sentence each one is wrapped in an
// isolate so it can not scramble the words around it.
const FSI = '\u2068';
const PDI = '\u2069';

export function t(key: Key, params?: Record<string, string | number>): string {
  const table = TABLES[current];
  let s = table[key] ?? en[key] ?? key;
  if (params) {
    s = s.replace(/\{(\w+)\}/g, (m, name: string) => {
      if (!(name in params)) return m;
      const v = params[name];
      return typeof v === 'string' && current === 'ar' && v ? FSI + v + PDI : String(v);
    });
  }
  return s;
}

/** Text with **bold** parts. */
export function rich(s: string): ReactNode {
  const parts = s.split(/\*\*(.+?)\*\*/g);
  return createElement(Fragment, null, ...parts.map((p, i) => (i % 2 ? createElement('b', { key: i }, p) : p)));
}

// Messages from the server or the rules engine arrive in English. They are matched by their text.
const ERRORS: [RegExp, Key][] = [
  [/^It is not your turn\.$/, 'e.notYourTurn'],
  [/^This discard was already cut\./, 'e.cutClosed'],
  [/^The discard pile changed before your cut arrived\./, 'e.stale'],
  [/^(.+) is choosing a card to hand over\. Wait a moment\.$/, 'e.awaitGive'],
  [/^This room is full/, 'e.roomFull'],
  [/^(This|The) game has already started\.$/, 'e.started'],
  [/^No room with code (.*)\.$/, 'e.noRoom'],
  [/^That seat is gone\./, 'e.noSeat'],
  [/^You are not in this room\.$/, 'e.notInRoom'],
  [/^Join a room first\.$/, 'e.joinFirst'],
  [/^You are already in a room\.$/, 'e.inRoom'],
  [/^Only the host can end the match\.$/, 'e.hostEnd'],
  [/^Only the host can change the rules\.$/, 'e.hostRules'],
  [/^Only the host can start the game\.$/, 'e.hostStart'],
  [/^Only the host can start the next game\.$/, 'e.hostNext'],
  [/^There is no match to end\.$/, 'e.noMatch'],
  [/^Rules can only change between games\.$/, 'e.rulesLocked'],
  [/^The current game is not finished\.$/, 'e.notFinished'],
  [/^You need at least 2 players\.$/, 'e.tooFew'],
  [/^(.+) is disconnected\. Wait for them to come back\.$/, 'e.away'],
  [/^The game has not started yet\.$/, 'e.noGame'],
  [/^That is not a valid move\.$/, 'e.badMove'],
  [/^Slow down\.$/, 'e.slow'],
  [/^Something went wrong on the server\.$/, 'e.server'],
  [/^The server is full\./, 'e.busy'],
  [/^Could not make a room code\./, 'e.noCode'],
  [/^The match was ended\.$/, 'e.matchEnded'],
  [/^The game is over\.$/, 'e.over'],
  [/^Everyone is still memorizing/, 'e.memorizing'],
  [/^The opening peek is over\.$/, 'e.peekOver'],
  [/^You already peeked at your opening cards\.$/, 'e.alreadyPeeked'],
  [/^Pick exactly two of your cards\.$/, 'e.pickTwo'],
  [/^Pick two of your own cards\.$/, 'e.pickTwoOwn'],
  [/^Pick two different cards\.$/, 'e.pickDiff'],
  [/^Pablo has already been called\.$/, 'e.pabloCalled'],
  [/^No such slot\.$/, 'e.noSlot'],
  [/^There is no power to use\.$/, 'e.noPower'],
  [/^That slot is empty\.$/, 'e.emptySlot'],
  [/^7 lets you peek/, 'e.p7'],
  [/^8 lets you peek/, 'e.p8'],
  [/^No cutting during the opening peek\.$/, 'e.noCutPeek'],
  [/^Nothing has been discarded yet\.$/, 'e.noDiscard'],
  [/^You can't cut an empty slot\.$/, 'e.cutEmpty'],
  [/^Pick one of your own cards to hand over\.$/, 'e.pickGive'],
  [/^There is nothing to hand over right now\.$/, 'e.noGive'],
  [/^Only the player who cut chooses/, 'e.notCutter'],
  [/^You can't do that right now/, 'e.now'],
  [/^That is a lot of feedback at once\./, 'e.fbMany'],
  [/^That message is too long\.$/, 'e.fbLong'],
  [/^That did not look like feedback\.$/, 'e.fbBad'],
  [/^Write a few words so we know what you mean\.$/, 'e.fbShort'],
];

/** Translate a server or engine error message. Unknown messages are shown as they are. */
export function tErr(message: string): string {
  if (current === 'en') return message;
  for (const [re, key] of ERRORS) {
    const m = re.exec(message);
    if (m) return t(key, { 1: m[1] ?? '' });
  }
  return message;
}
