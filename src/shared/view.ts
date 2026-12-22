// Per-player filtered views. This is the ONLY shape the server should ever send to a client:
// face-down cards a player hasn't seen are never included, so a modified client can't peek.

import type { GameState, PlayerView, SlotView } from './types';

export function viewFor(s: GameState, playerId: string): PlayerView {
  const viewer = s.players.find((p) => p.id === playerId);
  if (!viewer) throw new Error(`Unknown player ${playerId}`);
  const revealAll = s.phase === 'ended';

  return {
    you: playerId,
    phase: s.phase,
    current: s.players[s.current].id,
    players: s.players.map((p) => ({
      id: p.id,
      name: p.name,
      peeked: p.peeked,
      slots: p.slots.map((card): SlotView => {
        if (!card) return { kind: 'gap' };
        if (revealAll || viewer.known.includes(card.id)) return { kind: 'up', card };
        return { kind: 'down' };
      }),
    })),
    drawCount: s.drawPile.length,
    discardTop: s.discardPile.length ? s.discardPile[s.discardPile.length - 1] : null,
    discardCount: s.discardPile.length,
    held: s.held && s.players[s.current].id === playerId ? s.held : null,
    someoneHolding: s.held !== null,
    pendingPower: s.pendingPower,
    cutAvailable:
      s.cutOpen && s.discardPile.length > 0 && (s.phase === 'draw' || s.phase === 'drawn' || s.phase === 'power'),
    pabloCaller: s.pabloCaller === null ? null : s.players[s.pabloCaller].id,
    finalRound: s.pabloCaller !== null,
    pendingGive: s.pendingGive,
    pabloMaxScore: s.rules.pabloMaxScore,
    result: s.result,
  };
}
