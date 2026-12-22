// Sound effects, made on the fly with the Web Audio API: no sound files, nothing to download.
// The audio context may only start after a tap, so it is created on the first touch or click.
import { useEffect, useState } from 'react';
import type { GameEvent } from '../../shared';

export type Sfx = 'draw' | 'place' | 'peek' | 'swap' | 'turn' | 'cut' | 'miss' | 'pablo' | 'win' | 'lose' | 'shuffle' | 'hand';

const MUTE_KEY = 'pablo.mute';
let muted = false;
try {
  muted = localStorage.getItem(MUTE_KEY) === '1';
} catch {
  /* storage can be unavailable */
}
const listeners = new Set<() => void>();
export const isMuted = () => muted;
export function setMuted(m: boolean) {
  muted = m;
  try {
    localStorage.setItem(MUTE_KEY, m ? '1' : '0');
  } catch {
    /* ignore */
  }
  listeners.forEach((l) => l());
}
export function useMuted(): boolean {
  const [m, setM] = useState(muted);
  useEffect(() => {
    const l = () => setM(muted);
    listeners.add(l);
    return () => void listeners.delete(l);
  }, []);
  return m;
}

type AC = AudioContext;
let ctx: AC | null = null;
let master: GainNode | null = null;
let noiseBuf: AudioBuffer | null = null;

function audioClass(): (new () => AC) | null {
  const w = globalThis as unknown as { AudioContext?: new () => AC; webkitAudioContext?: new () => AC };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

function unlock() {
  const C = audioClass();
  if (!C) return;
  try {
    if (!ctx) {
      ctx = new C();
      master = ctx.createGain();
      master.gain.value = 0.55;
      master.connect(ctx.destination);
      noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
      const d = noiseBuf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    if (ctx.state === 'suspended') void ctx.resume();
  } catch {
    ctx = null;
  }
}
if (typeof window !== 'undefined') {
  for (const ev of ['pointerdown', 'touchend', 'keydown']) window.addEventListener(ev, unlock, { passive: true });
}

/** A pitched note with a quick attack and a decay. */
function tone(at: number, freq: number, dur: number, type: OscillatorType, gain: number, slideTo?: number) {
  if (!ctx || !master) return;
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, at);
  if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, at + dur);
  g.gain.setValueAtTime(0.0001, at);
  g.gain.exponentialRampToValueAtTime(gain, at + 0.008);
  g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  o.connect(g).connect(master);
  o.start(at);
  o.stop(at + dur + 0.02);
}

/** Filtered noise: the sound of paper and cards. */
function puff(at: number, dur: number, gain: number, kind: BiquadFilterType, from: number, to = from) {
  if (!ctx || !master || !noiseBuf) return;
  const s = ctx.createBufferSource();
  s.buffer = noiseBuf;
  const f = ctx.createBiquadFilter();
  f.type = kind;
  f.frequency.setValueAtTime(from, at);
  f.frequency.exponentialRampToValueAtTime(to, at + dur);
  f.Q.value = 0.9;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, at);
  g.gain.exponentialRampToValueAtTime(gain, at + 0.006);
  g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  s.connect(f).connect(g).connect(master);
  s.start(at, Math.random() * 0.5);
  s.stop(at + dur + 0.02);
}

const RECIPES: Record<Sfx, (t: number) => void> = {
  draw: (t) => puff(t, 0.13, 0.5, 'bandpass', 900, 3200),
  place: (t) => {
    puff(t, 0.07, 0.6, 'lowpass', 700, 300);
    tone(t, 190, 0.07, 'sine', 0.25, 110);
  },
  peek: (t) => {
    tone(t, 660, 0.11, 'sine', 0.18);
    tone(t + 0.09, 880, 0.16, 'sine', 0.16);
  },
  swap: (t) => {
    puff(t, 0.14, 0.45, 'bandpass', 700, 2600);
    puff(t + 0.16, 0.14, 0.45, 'bandpass', 2600, 700);
  },
  turn: (t) => {
    tone(t, 784, 0.28, 'sine', 0.16);
    tone(t + 0.1, 1175, 0.36, 'sine', 0.13);
  },
  cut: (t) => {
    puff(t, 0.06, 0.95, 'highpass', 2500);
    tone(t, 240, 0.12, 'square', 0.22, 70);
  },
  miss: (t) => {
    tone(t, 150, 0.32, 'sawtooth', 0.2, 85);
    tone(t + 0.02, 158, 0.3, 'square', 0.1, 90);
  },
  pablo: (t) => {
    [523, 659, 784].forEach((f, i) => tone(t + i * 0.12, f, 0.2, 'triangle', 0.2));
    tone(t + 0.4, 1047, 0.55, 'triangle', 0.22);
  },
  win: (t) => {
    [523, 659, 784, 1047, 1319].forEach((f, i) => tone(t + i * 0.11, f, 0.34, 'triangle', 0.2));
  },
  lose: (t) => {
    [392, 330, 262].forEach((f, i) => tone(t + i * 0.2, f, 0.42, 'sine', 0.2));
  },
  shuffle: (t) => {
    for (let i = 0; i < 5; i++) puff(t + i * 0.07, 0.09, 0.35, 'bandpass', 1200 + i * 300, 2600);
  },
  hand: (t) => {
    puff(t, 0.1, 0.4, 'bandpass', 800, 2200);
    tone(t + 0.08, 440, 0.12, 'sine', 0.1);
  },
};

export function sfx(name: Sfx, delayMs = 0) {
  if (muted) return;
  unlock();
  if (!ctx || ctx.state !== 'running') return;
  try {
    RECIPES[name](ctx.currentTime + delayMs / 1000);
  } catch {
    /* a sound must never break the game */
  }
}

/** Which sounds a batch of events makes, in order. Pure, so it can be tested. */
export function soundsFor(events: GameEvent[], me: string): Sfx[] {
  const out: Sfx[] = [];
  for (const e of events) {
    switch (e.type) {
      case 'turnStarted':
        if (e.player === me) out.push('turn');
        break;
      case 'drew':
        out.push('draw');
        break;
      case 'kept':
      case 'discarded':
        out.push('place');
        break;
      case 'peekedOwn':
      case 'peekedOpponent':
        out.push('peek');
        break;
      case 'swapped':
        out.push('swap');
        break;
      case 'cutSucceeded':
        out.push('cut');
        break;
      case 'cutGave':
        out.push('hand');
        break;
      case 'cutFailed':
        out.push('miss');
        break;
      case 'pabloCalled':
        out.push('pablo');
        break;
      case 'reshuffled':
        out.push('shuffle');
        break;
      case 'gameEnded':
        out.push(e.result.winners.includes(me) ? 'win' : 'lose');
        break;
    }
  }
  return out;
}

/** Play the sounds for a batch of events, a little apart so they do not pile up. */
export function playEvents(events: GameEvent[], me: string) {
  soundsFor(events, me).slice(0, 6).forEach((s, i) => sfx(s, i * 170));
}

/** Small speaker icon button state is shared through useMuted(). */
