// Small phone niceties. Every one of them quietly does nothing where the browser does not offer it.
import { useEffect } from 'react';

/** Short buzz. */
export function buzz(pattern: number | number[]): void {
  try {
    navigator.vibrate?.(pattern);
  } catch {
    /* not supported */
  }
}

type Lock = { release: () => Promise<void> };

/** Keep the screen on while `active`, so the phone does not go dark between your turns. */
export function useWakeLock(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    let lock: Lock | null = null;
    let gone = false;
    const take = async () => {
      try {
        const wl = (navigator as unknown as { wakeLock?: { request: (t: 'screen') => Promise<Lock> } }).wakeLock;
        if (!wl || document.visibilityState !== 'visible') return;
        const l = await wl.request('screen');
        if (gone) void l.release().catch(() => undefined);
        else lock = l;
      } catch {
        /* refused (battery saver, no support): the screen just times out as usual */
      }
    };
    void take();
    const again = () => void take(); // a lock is dropped whenever the page is hidden
    document.addEventListener('visibilitychange', again);
    return () => {
      gone = true;
      document.removeEventListener('visibilitychange', again);
      void lock?.release().catch(() => undefined);
    };
  }, [active]);
}
