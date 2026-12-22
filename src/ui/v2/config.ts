import { t as tr } from './i18n';
// Where the client finds its server.
// In a browser the page is served by the game server, so the server is simply "this origin".
// In the Android app the page lives on the phone, so the app has to be told: a default can be baked in at
// build time (www/config.js sets window.PABLO_APP), and the player can change it, which is stored locally.

declare global {
  interface Window {
    PABLO_APP?: { server?: string };
  }
}

const KEY = 'pablo.server';

export const isApp = (): boolean => typeof window !== 'undefined' && !!window.PABLO_APP;

const PRIVATE_HOST = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|.+\.local$|[^.]+$)/i;

/**
 * Turn whatever the player typed into a server origin, or null if it is not an address.
 * "pablo.onrender.com" -> https://pablo.onrender.com, "192.168.1.20:3000" -> http://192.168.1.20:3000
 * (https unless the host is on the local network, where there is no certificate).
 */
export function normalizeServer(input: string): string | null {
  let t = input.trim();
  if (!t || /\s/.test(t)) return null; // an address has no spaces
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(t)) {
    const host = t.split(/[/:?#]/)[0];
    t = `${PRIVATE_HOST.test(host) ? 'http' : 'https'}://${t}`;
  }
  try {
    const u = new URL(t);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (!u.hostname) return null;
    return u.origin;
  } catch {
    return null;
  }
}

export function savedServer(): string | null {
  try {
    return window.localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function saveServer(url: string | null): void {
  try {
    if (url) window.localStorage.setItem(KEY, url);
    else window.localStorage.removeItem(KEY);
  } catch {
    /* blocked storage: the choice just is not remembered */
  }
}

/** The server to connect to. '' means "the page's own origin" (browser); null means "not set yet" (app). */
export function serverUrl(): string | null {
  if (!isApp()) return '';
  return savedServer() ?? normalizeServer(window.PABLO_APP?.server ?? '');
}

/** Base of the invite link: the game server, never the phone's own "localhost" page. */
export function inviteBase(): string {
  return serverUrl() || window.location.origin;
}

/** Ask a server whether it is a Pablo server. Resolves to an error message, or null when it answers. */
export async function checkServer(origin: string, ms = 6000): Promise<string | null> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(`${origin}/healthz`, { signal: ctl.signal });
    const body = (await r.text()).trim();
    if (!r.ok || body !== 'ok') return tr('server.notPablo');
    return null;
  } catch {
    return tr('server.noAnswer');
  } finally {
    clearTimeout(t);
  }
}
