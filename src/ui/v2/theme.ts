// Seat colours and where everyone sits.

/** One colour per seat, the same on every screen, so "the blue arrow" means the same player to everybody. */
export const PLAYER_COLORS = ['#e8b04a', '#6fd3e8', '#ff7a8a', '#a5df7a'];

export type SeatPos = 'me' | 'top' | 'left' | 'right';

/**
 * Where each player sits, relative to the viewer, who is always at the bottom.
 * Turn order runs counter-clockwise, so the player after me sits on my right.
 */
const AROUND: Record<number, SeatPos[]> = {
  2: ['me', 'top'],
  3: ['me', 'right', 'left'],
  4: ['me', 'right', 'top', 'left'],
};

export interface SeatInfo {
  id: string;
  index: number;
  pos: SeatPos;
  color: string;
}

export function seatLayout(players: { id: string }[], you: string): SeatInfo[] {
  const n = players.length;
  const mine = Math.max(0, players.findIndex((p) => p.id === you));
  const around = AROUND[n] ?? AROUND[4];
  return players.map((p, index) => ({
    id: p.id,
    index,
    pos: around[(index - mine + n) % n],
    color: PLAYER_COLORS[index % PLAYER_COLORS.length],
  }));
}

/** Angle (degrees, 0 = pointing up) from the middle of the table towards a seat. */
export const ANGLE: Record<SeatPos, number> = { top: 0, right: 90, me: 180, left: 270 };
