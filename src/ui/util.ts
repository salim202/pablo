// Helpers shared by the hot-seat and online clients.
import type { GameEvent } from '../shared';
import { cardName } from './cards';
import { t } from './v2/i18n';

export interface LogLine {
  text: string;
  turn?: boolean;
}

export const posName = (i: number): string => (i < 4 ? t(`pos.${i}` as 'pos.0') : t('pos.extra', { n: i - 3 }));
export const cx = (...xs: (string | false | null | undefined)[]) => xs.filter(Boolean).join(' ');

/** One line of the play log. Events only ever carry what the whole table could see. */
export function describe(e: GameEvent, nm: (id: string) => string): LogLine | null {
  switch (e.type) {
    case 'turnStarted':
      return { text: t('ev.turn', { p: nm(e.player) }), turn: true };
    case 'peekedInitial':
      return { text: t('ev.memorized', { p: nm(e.player) }) };
    case 'pabloCalled':
      return { text: t('ev.pablo', { p: nm(e.player) }) };
    case 'drew':
      return { text: t('ev.draws', { p: nm(e.player) }) };
    case 'kept':
      return e.replaced
        ? { text: t('ev.keptReplace', { p: nm(e.player), pos: posName(e.slot), card: cardName(e.replaced) }) }
        : { text: t('ev.keptEmpty', { p: nm(e.player), pos: posName(e.slot) }) };
    case 'discarded':
      return { text: t('ev.discards', { p: nm(e.player), card: cardName(e.card) }) };
    case 'powerStarted':
      return { text: t('ev.power', { p: nm(e.player), power: String(e.power) }) };
    case 'peekedOwn':
      return { text: t('ev.peekOwn', { p: nm(e.player), pos: posName(e.slot) }) };
    case 'peekedOpponent':
      return { text: t('ev.peekOpp', { p: nm(e.player), o: nm(e.target.player), pos: posName(e.target.slot) }) };
    case 'swapped':
      return {
        text: t('ev.swapped', { p: nm(e.player), a: nm(e.a.player), apos: posName(e.a.slot), b: nm(e.b.player), bpos: posName(e.b.slot) }),
      };
    case 'powerSkipped':
      return { text: t('ev.skip', { p: nm(e.player) }) };
    case 'cutSucceeded':
      return {
        text: t('ev.cut', {
          p: nm(e.player),
          o: nm(e.target.player),
          pos: posName(e.target.slot),
          card: cardName(e.card),
          extra: e.gave ? t('ev.cutGaveNow', { pos: posName(e.gave.fromSlot) }) : e.awaitsGive ? t('ev.cutMustGive') : '',
        }),
      };
    case 'cutGave':
      return { text: t('ev.gave', { p: nm(e.player), pos: posName(e.fromSlot), o: nm(e.to.player) }) };
    case 'cutFailed':
      return {
        text: t('ev.cutFailed', {
          p: nm(e.player),
          o: nm(e.target.player),
          pos: posName(e.target.slot),
          card: e.card ? t('ev.cutFailedCard', { card: cardName(e.card) }) : '',
          penalty: e.penaltySlot === null ? t('ev.penaltyNone') : t('ev.penalty', { p: nm(e.player) }),
        }),
      };
    case 'reshuffled':
      return { text: t('ev.reshuffled', { n: e.count }) };
    case 'gameEnded':
      return { text: t('ev.over'), turn: true };
  }
}
