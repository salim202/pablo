import type { Card } from '../shared';
import { t } from './v2/i18n';

export const SUIT_GLYPH: Record<string, string> = { S: '♠', H: '♥', D: '♦', C: '♣' };

export function cardName(c: Card): string {
  return c.rank === 'JOKER' ? t('card.joker') : `${c.rank}${SUIT_GLYPH[c.suit as string]}`;
}

export function CardFace({ card }: { card: Card }) {
  if (card.rank === 'JOKER') {
    return (
      <span className="card face joker" role="img" aria-label={t('card.joker')}>
        <span className="idx">★</span>
        <span className="pip">{t('card.joker')}</span>
        <span className="idx low">★</span>
      </span>
    );
  }
  const glyph = SUIT_GLYPH[card.suit as string];
  const red = card.suit === 'H' || card.suit === 'D';
  return (
    <span className={`card face${red ? ' red' : ''}`} role="img" aria-label={cardName(card)}>
      <span className="idx">
        {card.rank}
        <i>{glyph}</i>
      </span>
      <span className="pip">{glyph}</span>
      <span className="idx low">
        {card.rank}
        <i>{glyph}</i>
      </span>
    </span>
  );
}

/** Face-down card. `hint` is only passed in God view, as a small label for testing the rules. */
export function CardBack({ hint }: { hint?: Card | null }) {
  return <span className="card back">{hint ? <span className="god">{cardName(hint)}</span> : null}</span>;
}
