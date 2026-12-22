// Playing cards for the v2 table. All sizes are in em, and 1em = the card's width (set with --cw),
// so a card scales cleanly when it flies from a small hand to the big pile.
import type { Card } from '../../shared';
import { t } from './i18n';

export const SUIT_GLYPH: Record<string, string> = { S: '♠', H: '♥', D: '♦', C: '♣' };

/** Illustrations live in assets/art and are served from art/ (relative, so the Android app finds them too). */
export const artUrl = (name: string) => `art/${name}.webp`;
export const AVATARS = ['fox', 'owl', 'cat', 'crow', 'bear', 'rabbit'];
export const avatarUrl = (i: number) => artUrl(`av-${AVATARS[i % AVATARS.length]}`);
const COURT_FILES = ['back', 'joker', ...['j', 'q', 'k'].flatMap((r) => ['h', 'd', 's', 'c'].map((u) => `${r}-${u}`)), ...AVATARS.map((a) => `av-${a}`), 'wordmark'];
/** Fetch all the pictures once at start, so a card never flips to an empty face. */
export function preloadArt() {
  if (typeof Image === 'undefined') return;
  for (const f of COURT_FILES) new Image().src = artUrl(f);
}

export function cardName(c: Card): string {
  return c.rank === 'JOKER' ? t('card.joker') : `${c.rank}${SUIT_GLYPH[c.suit as string]}`;
}

/** Cards worth less than zero get a gold edge, so they are easy to spot in the log and on the table. */
export function bonus(c: Card): string | null {
  if (c.rank === 'JOKER') return '−1';
  if (c.rank === 'K' && c.suit === 'D') return '−2';
  return null;
}

// Pip positions as [column 0..1, row 0..1], the classic layouts.
const T = 1 / 3;
const PIPS: Record<string, [number, number][]> = {
  A: [[0.5, 0.5]],
  '2': [[0.5, 0], [0.5, 1]],
  '3': [[0.5, 0], [0.5, 0.5], [0.5, 1]],
  '4': [[0, 0], [1, 0], [0, 1], [1, 1]],
  '5': [[0, 0], [1, 0], [0.5, 0.5], [0, 1], [1, 1]],
  '6': [[0, 0], [1, 0], [0, 0.5], [1, 0.5], [0, 1], [1, 1]],
  '7': [[0, 0], [1, 0], [0.5, 0.25], [0, 0.5], [1, 0.5], [0, 1], [1, 1]],
  '8': [[0, 0], [1, 0], [0.5, 0.25], [0, 0.5], [1, 0.5], [0.5, 0.75], [0, 1], [1, 1]],
  '9': [[0, 0], [1, 0], [0, T], [1, T], [0.5, 0.5], [0, 2 * T], [1, 2 * T], [0, 1], [1, 1]],
  '10': [[0, 0], [1, 0], [0.5, 1 / 6], [0, T], [1, T], [0, 2 * T], [1, 2 * T], [0.5, 5 / 6], [0, 1], [1, 1]],
};

function Jester({ small }: { small?: boolean }) {
  return (
    <svg className={small ? 'jester small' : 'jester'} viewBox="0 0 64 64" aria-hidden="true">
      <path d="M8 40 C6 26 8 14 14 8 C18 16 22 22 26 26 C27 18 29 10 32 4 C35 10 37 18 38 26 C42 22 46 16 50 8 C56 14 58 26 56 40 Z" fill="#7a2a8f" stroke="#2a1033" strokeWidth="2" strokeLinejoin="round" />
      <path d="M32 4 C29 10 27 18 26 26 C28 32 30 36 32 40 C34 36 36 32 38 26 C37 18 35 10 32 4 Z" fill="#d2402f" />
      <circle cx="14" cy="8" r="4.5" fill="#e8b04a" stroke="#2a1033" strokeWidth="1.5" />
      <circle cx="32" cy="4" r="4.5" fill="#e8b04a" stroke="#2a1033" strokeWidth="1.5" />
      <circle cx="50" cy="8" r="4.5" fill="#e8b04a" stroke="#2a1033" strokeWidth="1.5" />
      <rect x="6" y="38" width="52" height="9" rx="4.5" fill="#e8b04a" stroke="#2a1033" strokeWidth="1.5" />
      <circle cx="32" cy="55" r="7" fill="#fff4e0" stroke="#2a1033" strokeWidth="1.5" />
      <circle cx="29.5" cy="53.5" r="1.1" fill="#2a1033" />
      <circle cx="34.5" cy="53.5" r="1.1" fill="#2a1033" />
      <circle cx="32" cy="56" r="1.8" fill="#d2402f" />
      <path d="M28.5 59 Q32 61.5 35.5 59" fill="none" stroke="#2a1033" strokeWidth="1.2" strokeLinecap="round" />
    </svg>
  );
}

function Front({ card }: { card: Card }) {
  const joker = card.rank === 'JOKER';
  const glyph = joker ? '★' : SUIT_GLYPH[card.suit as string];
  const red = card.suit === 'H' || card.suit === 'D';
  const gold = bonus(card);
  const court = card.rank === 'J' || card.rank === 'Q' || card.rank === 'K';
  return (
    <span className={`pc-front${red ? ' red' : ''}${gold ? ' gold' : ''}`}>
      <span className="corner tl">
        {joker ? <Jester small /> : <><b>{card.rank}</b><i>{glyph}</i></>}
      </span>
      <span className="corner br">
        {joker ? <Jester small /> : <><b>{card.rank}</b><i>{glyph}</i></>}
      </span>
      {joker ? (
        <span className="mid joker-mid">
          <img className="portrait" src={artUrl('joker')} alt="" draggable={false} />
        </span>
      ) : court ? (
        <span className="mid court">
          <img className="portrait" src={artUrl(`${card.rank.toLowerCase()}-${(card.suit as string).toLowerCase()}`)} alt="" draggable={false} />
        </span>
      ) : (
        PIPS[card.rank].map(([x, y], k) => (
          <i
            key={k}
            className={`pip${y > 0.5 ? ' flip' : ''}${card.rank === 'A' ? ' ace' : ''}`}
            style={{ left: `${30 + x * 40}%`, top: `${19 + y * 62}%` }}
          >
            {glyph}
          </i>
        ))
      )}
      {gold && <span className="badge">{gold}</span>}
    </span>
  );
}

/**
 * One card. `card` is only ever given for a card the viewer is allowed to see, so a face-down card has no
 * face in the page at all.
 */
export function PCard({ card, up }: { card: Card | null; up: boolean }) {
  const showing = up && !!card;
  return (
    <span className="pc" data-up={showing ? 'true' : 'false'} role="img" aria-label={showing ? cardName(card!) : t('table.faceDown')}>
      <span className="pc-in">
        {card ? <Front card={card} /> : <span className="pc-front" />}
        <span className="pc-back" />
      </span>
    </span>
  );
}
