import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LOBBY_GRACE_MS, MAX_PLAYERS, Room, cleanName, isClientAction } from '../src/server/room';

function lobby(n = 2) {
  const room = new Room('ABCD', 1000);
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const j = room.join(`P${i + 1}`, 1000);
    assert.ok(j.ok);
    room.attach(j.seat.id, 1000);
    ids.push(j.seat.id);
  }
  return { room, ids };
}

function started(n = 2) {
  const { room, ids } = lobby(n);
  assert.ok(room.start(ids[0], 5).ok);
  return { room, ids };
}

function afterOpening(n = 2) {
  const { room, ids } = started(n);
  for (const id of ids) assert.ok(room.act(id, { type: 'peekInitial', slots: [0, 1] }).ok);
  assert.equal(room.game!.phase, 'draw');
  return { room, ids };
}

const code = (r: { ok: boolean; code?: string }) => (r.ok ? 'ok' : r.code);

// -------------------------------------------------------------- seating ---

test('join: the first seat is host, ids and tokens are unique', () => {
  const { room, ids } = lobby(3);
  assert.deepEqual(ids, ['p1', 'p2', 'p3']);
  assert.equal(room.hostId, 'p1');
  assert.equal(new Set(room.seats.map((s) => s.token)).size, 3);
  assert.ok(room.seats.every((s) => s.token.length >= 32));
});

test('join: names are cleaned, deduplicated and capped', () => {
  const room = new Room('ABCD');
  const a = room.join('  Ann   \u0000Lee  ');
  const b = room.join('ann lee');
  const c = room.join('');
  const d = room.join(42);
  assert.ok(a.ok && b.ok && c.ok && d.ok);
  assert.equal(a.seat.name, 'Ann Lee');
  assert.notEqual(b.seat.name.toLowerCase(), 'ann lee');
  assert.match(c.seat.name, /^Player \d$/);
  assert.match(d.seat.name, /^Player \d$/);
  const long = new Room('WXYZ').join('x'.repeat(80));
  assert.ok(long.ok && long.seat.name.length <= 14);
});

test('cleanName strips control and bidi characters', () => {
  assert.equal(cleanName('a‮b​c\n d'), 'abc d');
  assert.equal(cleanName(null), '');
  assert.equal(cleanName({}), '');
});

test('the room holds at most 4 players', () => {
  const { room } = lobby(MAX_PLAYERS);
  assert.equal(code(room.join('Extra')), 'ROOM_FULL');
});

test('connections are counted, so a refresh with two tabs does not look like a disconnect', () => {
  const { room } = lobby(2);
  room.attach('p1');
  assert.equal(room.isConnected('p1'), true);
  room.detach('p1');
  assert.equal(room.isConnected('p1'), true);
  room.detach('p1');
  assert.equal(room.isConnected('p1'), false);
});

test('byToken only matches real tokens', () => {
  const { room } = lobby(2);
  assert.equal(room.byToken(room.seats[1].token)?.id, 'p2');
  for (const bad of [undefined, null, 5, '', 'short', 'x'.repeat(32), {}]) assert.equal(room.byToken(bad), undefined);
});

test('lobby: a ghost seat is released after the grace period and the host passes on', () => {
  const { room } = lobby(3);
  room.detach('p1', 2000);
  assert.equal(room.pruneLobby(2000 + LOBBY_GRACE_MS), false);
  assert.equal(room.pruneLobby(2000 + LOBBY_GRACE_MS + 1), true);
  assert.deepEqual(room.seats.map((s) => s.id), ['p2', 'p3']);
  assert.equal(room.hostId, 'p2');
});

test('a game in progress never loses a seat to pruning', () => {
  const { room } = started(2);
  room.detach('p2', 2000);
  assert.equal(room.pruneLobby(2000 + 10 * LOBBY_GRACE_MS), false);
  assert.equal(room.seats.length, 2);
});

test('leave: allowed in the lobby, after a game, and during one (which ends the match for everyone)', () => {
  const lob = lobby(3);
  assert.ok(lob.room.leave('p3').ok);
  assert.equal(lob.room.seats.length, 2);

  const mid = started(3);
  assert.ok(mid.room.leave('p2').ok);
  assert.equal(mid.room.game, null, 'the match is over');
  assert.equal(mid.room.seats.length, 2);
  assert.equal(mid.room.snapshot('p1', false).view, null, 'the others see the lobby');

  const { room } = started(2);
  room.game!.phase = 'ended';
  assert.ok(room.leave('p2').ok);
  assert.equal(room.seats.length, 1);
  assert.equal(code(room.leave('zed')), 'NO_SEAT');
});

test('endMatch: only the host, only with a game, everyone stays seated and can start again', () => {
  const { room, ids } = started(3);
  assert.equal(code(room.endMatch(ids[1])), 'NOT_HOST');
  assert.ok(room.endMatch(ids[0]).ok);
  assert.equal(room.game, null);
  assert.equal(room.seats.length, 3);
  assert.equal(code(room.endMatch(ids[0])), 'NO_GAME');
  assert.ok(room.start(ids[0], 7).ok, 'a new match can be started');
});

// ---------------------------------------------------------------- start ---

test('start: host only, needs 2 players, needs everyone connected, once', () => {
  const solo = lobby(1);
  assert.equal(code(solo.room.start('p1')), 'TOO_FEW');

  const { room, ids } = lobby(3);
  assert.equal(code(room.start(ids[1])), 'NOT_HOST');
  room.detach('p3');
  assert.equal(code(room.start(ids[0])), 'PLAYER_AWAY');
  room.attach('p3');
  assert.ok(room.start(ids[0], 9).ok);
  assert.equal(room.game!.players.length, 3);
  assert.equal(code(room.start(ids[0])), 'ALREADY_STARTED');
  assert.equal(code(room.join('Late')), 'ALREADY_STARTED');
  assert.equal(room.info().started, true);
  assert.equal(room.gamesPlayed, 1);
});

test('after a game ends, a new player can take a free seat', () => {
  const { room } = started(2);
  room.game!.phase = 'ended';
  const j = room.join('Newcomer');
  assert.ok(j.ok);
  room.attach(j.seat.id);
  assert.equal(room.snapshot(j.seat.id, false).view, null); // not in the finished game yet
  assert.ok(room.rematch('p1').ok);
  assert.equal(room.game!.players.length, 3);
});

// ------------------------------------------------------------- actions ---

test('act: a client can not play as someone else, whatever its message says', () => {
  const { room, ids } = afterOpening(2);
  const g = room.game!;
  const cur = g.players[g.current].id;
  const other = ids.find((i) => i !== cur)!;
  assert.equal(code(room.act(other, { type: 'draw', player: cur })), 'NOT_YOUR_TURN');
  assert.equal(room.game!.phase, 'draw');
  assert.ok(room.act(cur, { type: 'draw', player: other }).ok);
  assert.equal(room.game!.phase, 'drawn');
  assert.equal(room.game!.current, g.current);
});

test('act: malformed messages are refused before the engine sees them', () => {
  const { room, ids } = afterOpening(2);
  for (const bad of [null, undefined, 5, 'draw', [], {}, { type: 'explode' }, { type: 7 }]) {
    assert.equal(code(room.act(ids[0], bad)), 'BAD_ACTION', JSON.stringify(bad));
  }
  assert.equal(code(room.act('ghost', { type: 'draw' })), 'NO_SEAT');
  assert.equal(code(lobby(2).room.act('p1', { type: 'draw' })), 'NO_GAME');
});

test('act: nasty field values come back as engine errors, not crashes', () => {
  const { room, ids } = afterOpening(2);
  const cur = room.game!.players[room.game!.current].id;
  const junk = [
    { type: 'keep', slot: 'a' },
    { type: 'usePower', target: 5 },
    { type: 'usePower', target: { player: {}, slot: [] } },
    { type: 'cut', target: null },
    { type: 'cut', target: { player: 'p1', slot: -1 }, give: 'x' },
    { type: 'peekInitial', slots: 'ab' },
    { type: 'peekInitial', slots: null },
  ];
  for (const j of junk) {
    const r = room.act(cur, j);
    assert.equal(r.ok, false, JSON.stringify(j));
  }
  void ids;
});

test('act: the first cut to arrive wins, the second is refused', () => {
  const { room } = afterOpening(2);
  const g = room.game!;
  g.discardPile = [{ id: 900, rank: '7', suit: 'D' }];
  g.cutOpen = true;
  g.players[0].slots[0] = { id: 901, rank: '7', suit: 'H' };
  g.players[1].slots[0] = { id: 902, rank: '7', suit: 'C' };
  assert.ok(room.act('p2', { type: 'cut', target: { player: 'p2', slot: 0 } }).ok);
  assert.equal(code(room.act('p1', { type: 'cut', target: { player: 'p1', slot: 0 } })), 'CUT_CLOSED');
  assert.equal(room.game!.players[1].slots[0], null);
  assert.equal(room.game!.players[0].slots[0]!.id, 901);
});

test('events travel with the change that caused them and nowhere else', () => {
  const { room } = afterOpening(2);
  const cur = room.game!.players[room.game!.current].id;
  const seq = room.seq;
  assert.ok(room.act(cur, { type: 'draw' }).ok);
  assert.equal(room.seq, seq + 1);
  assert.deepEqual(room.snapshot(cur, true).events.map((e) => e.type), ['drew']);
  assert.deepEqual(room.snapshot(cur, false).events, []);
  room.roster();
  assert.deepEqual(room.snapshot(cur, true).events, []);
});

// --------------------------------------------------------- information ---

test('snapshots never contain a card the seat is not allowed to know', () => {
  const { room, ids } = afterOpening(3);
  const cur = room.game!.players[room.game!.current].id;
  assert.ok(room.act(cur, { type: 'draw' }).ok);
  const g = room.game!;
  for (const id of ids) {
    const json = JSON.stringify(room.snapshot(id, true));
    const known = new Set(g.players.find((p) => p.id === id)!.known);
    const hidden = [
      ...g.drawPile,
      ...g.players.flatMap((p) => p.slots.filter((c) => c !== null)),
      ...(id === cur ? [] : [g.held!]),
    ];
    for (const c of hidden) {
      if (known.has(c!.id)) continue;
      assert.equal(json.includes(`"id":${c!.id},"rank"`), false, `${id} was sent card ${c!.id}`);
    }
    const v = room.snapshot(id, true).view!;
    assert.equal(v.held !== null, id === cur);
  }
});

test('rules: host only, between games only', () => {
  const { room, ids } = lobby(2);
  assert.equal(code(room.setRules(ids[1], { wrongCutRevealedToAll: true })), 'NOT_HOST');
  assert.ok(room.setRules(ids[0], { wrongCutRevealedToAll: true }).ok);
  assert.equal(room.info().rules.wrongCutRevealedToAll, true);
  room.start(ids[0], 3);
  assert.equal(room.game!.rules.wrongCutRevealedToAll, true);
  assert.equal(code(room.setRules(ids[0], { wrongCutRevealedToAll: false })), 'IN_GAME');
});

// -------------------------------------------------------------- rematch ---

test('rematch: host only, only when finished, and the first player rotates', () => {
  const { room, ids } = started(3);
  assert.equal(code(room.rematch(ids[0])), 'NOT_FINISHED');
  const first = room.game!.firstPlayer;
  room.game!.phase = 'ended';
  assert.equal(code(room.rematch(ids[1])), 'NOT_HOST');
  assert.ok(room.rematch(ids[0], 4).ok);
  assert.equal(room.game!.firstPlayer, (first + 1) % 3);
  assert.equal(room.game!.phase, 'peek');
  assert.equal(room.gamesPlayed, 2);
});

test('rematch: when a player has left, the next seat still in the room starts', () => {
  const { room } = started(3);
  room.game!.firstPlayer = 1; // p2 started the finished game
  room.game!.phase = 'ended';
  assert.ok(room.leave('p2').ok);
  assert.ok(room.rematch('p1', 4).ok);
  const g = room.game!;
  assert.deepEqual(g.players.map((p) => p.id), ['p1', 'p3']);
  assert.equal(g.players[g.firstPlayer].id, 'p3');
});

test('rematch needs everyone connected', () => {
  const { room, ids } = started(2);
  room.game!.phase = 'ended';
  room.detach('p2');
  assert.equal(code(room.rematch(ids[0])), 'PLAYER_AWAY');
});

test('isClientAction accepts only the known move types', () => {
  for (const t of ['peekInitial', 'callPablo', 'draw', 'keep', 'discard', 'usePower', 'skipPower', 'cut']) {
    assert.equal(isClientAction({ type: t }), true);
  }
  assert.equal(isClientAction({ type: '__proto__' }), false);
  assert.equal(isClientAction({ type: 'constructor' }), false);
});

// ------------------------------------------------- batches and the Pablo limit ---

test('actMany: applies moves in the given order, reports each result, announces them once', () => {
  const { room } = afterOpening(2);
  const g = room.game!;
  g.discardPile = [{ id: 900, rank: '7', suit: 'D' }];
  g.cutOpen = true;
  g.players[0].slots[0] = { id: 901, rank: '7', suit: 'H' };
  g.players[1].slots[0] = { id: 902, rank: '7', suit: 'C' };
  const seq = room.seq;
  const [first, second, bad] = room.actMany([
    { seat: 'p2', action: { type: 'cut', target: { player: 'p2', slot: 0 } } },
    { seat: 'p1', action: { type: 'cut', target: { player: 'p1', slot: 0 } } },
    { seat: 'p1', action: { type: 'nonsense' } },
  ]);
  assert.equal(first.ok, true);
  assert.equal(code(second), 'CUT_CLOSED');
  assert.equal(code(bad), 'BAD_ACTION');
  assert.equal(room.seq, seq + 1);
  assert.deepEqual(room.snapshot('p1', true).events.map((e) => e.type), ['cutSucceeded']);
  assert.equal(room.game!.players[1].slots[0], null);
});

test('actMany: nothing changed means nothing announced', () => {
  const { room } = afterOpening(2);
  const seq = room.seq;
  const [r] = room.actMany([{ seat: 'p1', action: { type: 'cut', target: { player: 'p1', slot: 0 } } }]);
  assert.equal(r.ok, false);
  assert.equal(room.seq, seq);
});

test('a race note is delivered once, with the broadcast it belongs to', () => {
  const { room } = afterOpening(2);
  room.lastRace = { winner: 'p2', loser: 'p1', marginMs: 30, overturned: true };
  assert.deepEqual(room.snapshot('p1', true).race, room.lastRace);
  assert.equal(room.snapshot('p1', false).race, null); // not on reconnects
  room.roster();
  assert.equal(room.snapshot('p1', true).race, null);
});

test('rules: the Pablo limit takes whole numbers and null, and ignores anything else', () => {
  const { room, ids } = lobby(2);
  assert.equal(room.rules.pabloMaxScore, 4);
  for (const v of [6, 0, 30, null]) {
    assert.ok(room.setRules(ids[0], { pabloMaxScore: v }).ok);
    assert.equal(room.rules.pabloMaxScore, v);
  }
  room.setRules(ids[0], { pabloMaxScore: 5 });
  for (const junk of [-1, 31, 2.5, NaN, Infinity, '4', {}, []]) {
    room.setRules(ids[0], { pabloMaxScore: junk as never });
    assert.equal(room.rules.pabloMaxScore, 5, `accepted ${String(junk)}`);
  }
});

test('giveCard is a move a client may send, and the seat comes from the connection', () => {
  assert.equal(isClientAction({ type: 'giveCard', slot: 0 }), true);
  const { room } = afterOpening(2);
  const g = room.game!;
  g.discardPile = [{ id: 900, rank: '7', suit: 'D' }];
  g.cutOpen = true;
  g.players[1].slots[0] = { id: 902, rank: '7', suit: 'C' };
  assert.ok(room.act('p1', { type: 'cut', target: { player: 'p2', slot: 0 } }).ok);
  assert.equal(code(room.act('p2', { type: 'giveCard', player: 'p1', slot: 0 })), 'NOT_CUTTER'); // spoofed name ignored
  assert.ok(room.act('p1', { type: 'giveCard', player: 'p2', slot: 0 }).ok);
  assert.equal(room.game!.pendingGive, null);
});
