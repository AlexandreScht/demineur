const { test, beforeEach, afterEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const {
  rooms,
  normalizeMode,
  isInfiniteMode,
  createRoom,
  getRoom,
  getLiveRoom,
  deleteRoom,
  addMember,
  removeMember,
  removeSocketFromAllRooms,
  emitRoomPresence,
  leaveAllRooms,
  EMPTY_ROOM_GRACE_MS,
} = require('../rooms');

beforeEach(() => rooms.clear());
afterEach(() => {
  mock.timers.reset();
  rooms.clear();
});

test('les modes sont normalisés et le mode infini est identifié', () => {
  const modes = [
    ['hardcore', 'infinite'],
    ['infinite', 'infinite'],
    ['classic', 'classic'],
    ['unknown', 'classic'],
    ['', 'classic'],
    [42, 'classic'],
    [null, 'classic'],
    [undefined, 'classic'],
  ];

  for (const [mode, expected] of modes) {
    assert.equal(normalizeMode(mode), expected);
    assert.equal(isInfiniteMode(mode), expected === 'infinite');
  }
});

test('une salle peut être créée, retrouvée et supprimée', () => {
  assert.equal(getRoom('room'), null);
  assert.equal(getLiveRoom('room'), null);

  const room = createRoom({ id: 'room' });
  assert.strictEqual(getRoom('room'), room);
  assert.equal(room.id, 'room');
  assert.equal(room.game, null);
  assert.equal(room.versus, null);
  assert.equal(room.members.size, 0);
  assert.equal(getLiveRoom('room'), null);

  assert.equal(deleteRoom('room'), true);
  assert.equal(getRoom('room'), null);
  assert.equal(getLiveRoom('room'), null);
  assert.equal(deleteRoom('room'), false);
});

test('une partie en coopération ou un duel suffit pour rendre une salle active', () => {
  const game = {};
  const versus = {};
  const coopRoom = createRoom({ id: 'coop', game });
  const versusRoom = createRoom({ id: 'duel', kind: 'versus', versus });

  assert.strictEqual(coopRoom.game, game);
  assert.equal(coopRoom.versus, null);
  assert.strictEqual(getLiveRoom('coop'), coopRoom);
  assert.strictEqual(versusRoom.versus, versus);
  assert.equal(versusRoom.game, null);
  assert.strictEqual(getLiveRoom('duel'), versusRoom);
});

test('les deux premiers membres reçoivent P1 et P2 par défaut', () => {
  const room = createRoom({ id: 'room' });
  const first = addMember('room', 'socket-1');
  const second = addMember('room', 'socket-2');

  assert.equal(first.role, 'P1');
  assert.equal(second.role, 'P2');
  assert.strictEqual(room.members.get('socket-1'), first);
  assert.strictEqual(room.members.get('socket-2'), second);
  assert.equal(room.members.size, 2);
});

test('le rôle explicite est attribué puis conservé lors de la mise à jour', () => {
  const room = createRoom({ id: 'room' });
  const member = addMember('room', 'socket-1', { accountKey: 'old', role: 'spectator' });
  const updated = addMember('room', 'socket-1', { accountKey: 'new' });

  assert.equal(member.role, 'spectator');
  assert.equal(updated.role, 'spectator');
  assert.equal(updated.accountKey, 'new');
  assert.strictEqual(room.members.get('socket-1'), updated);
  assert.equal(room.members.size, 1);
});

test('removeMember retire uniquement le membre demandé', () => {
  const room = createRoom({ id: 'room' });
  addMember('room', 'socket-1');
  const other = addMember('room', 'socket-2');

  assert.equal(removeMember('room', 'socket-1'), true);
  assert.equal(room.members.has('socket-1'), false);
  assert.strictEqual(room.members.get('socket-2'), other);
  assert.equal(removeMember('room', 'socket-1'), false);
  assert.equal(removeMember('missing', 'socket-1'), false);
});

test('removeSocketFromAllRooms retire le socket et renvoie les salles concernées', () => {
  const first = createRoom({ id: 'first' });
  const second = createRoom({ id: 'second' });
  const third = createRoom({ id: 'third' });
  addMember('first', 'departing');
  addMember('second', 'departing');
  const other = addMember('second', 'staying');
  const unrelated = addMember('third', 'staying');

  assert.deepEqual(new Set(removeSocketFromAllRooms('departing')), new Set(['first', 'second']));
  assert.equal(first.members.has('departing'), false);
  assert.equal(second.members.has('departing'), false);
  assert.strictEqual(second.members.get('staying'), other);
  assert.strictEqual(third.members.get('staying'), unrelated);
  assert.deepEqual(removeSocketFromAllRooms('departing'), []);
});

test('une salle vidée par removeMember est supprimée seulement après le délai de grâce', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  createRoom({ id: 'room' });
  addMember('room', 'socket-1');

  removeMember('room', 'socket-1');
  mock.timers.tick(EMPTY_ROOM_GRACE_MS - 1);
  assert.notEqual(getRoom('room'), null);

  mock.timers.tick(1);
  assert.equal(getRoom('room'), null);
});

test('une salle vidée par removeSocketFromAllRooms est supprimée après le délai, les autres restent', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  createRoom({ id: 'alone' });
  createRoom({ id: 'shared' });
  addMember('alone', 'departing');
  addMember('shared', 'departing');
  addMember('shared', 'staying');

  removeSocketFromAllRooms('departing');
  mock.timers.tick(EMPTY_ROOM_GRACE_MS);

  assert.equal(getRoom('alone'), null);
  assert.notEqual(getRoom('shared'), null);
});

test('un membre qui revient pendant le délai de grâce conserve la salle (reprise de session)', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const room = createRoom({ id: 'room', game: {} });
  addMember('room', 'old-socket');
  removeSocketFromAllRooms('old-socket');

  mock.timers.tick(EMPTY_ROOM_GRACE_MS - 1000);
  addMember('room', 'new-socket');
  mock.timers.tick(EMPTY_ROOM_GRACE_MS * 2);

  assert.strictEqual(getRoom('room'), room);
  assert.strictEqual(getLiveRoom('room'), room);
});

test('le délai repart de zéro à chaque fois que la salle se vide', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  createRoom({ id: 'room' });
  addMember('room', 'a');
  removeMember('room', 'a');
  mock.timers.tick(EMPTY_ROOM_GRACE_MS - 1000);
  addMember('room', 'b');
  removeMember('room', 'b');

  mock.timers.tick(EMPTY_ROOM_GRACE_MS - 1);
  assert.notEqual(getRoom('room'), null);
  mock.timers.tick(1);
  assert.equal(getRoom('room'), null);
});

test('retirer un membre absent ou laisser des membres ne programme aucune suppression', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  createRoom({ id: 'room' });
  addMember('room', 'a');
  addMember('room', 'b');

  assert.equal(removeMember('room', 'ghost'), false);
  removeMember('room', 'a');
  mock.timers.tick(EMPTY_ROOM_GRACE_MS * 2);

  assert.notEqual(getRoom('room'), null);
});

test('deleteRoom annule la suppression programmée et une salle recréée sous le même id est épargnée', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  createRoom({ id: 'room' });
  addMember('room', 'a');
  removeMember('room', 'a');
  deleteRoom('room');
  const fresh = createRoom({ id: 'room' });
  addMember('room', 'b');

  mock.timers.tick(EMPTY_ROOM_GRACE_MS * 2);

  assert.strictEqual(getRoom('room'), fresh);
});

test('la suppression d’une salle versus vide arrête aussi les timers du match', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  let cleaned = 0;
  createRoom({ id: 'duel', kind: 'versus', versus: { cleanup: () => { cleaned++; } } });
  addMember('duel', 'a');
  removeSocketFromAllRooms('a');

  mock.timers.tick(EMPTY_ROOM_GRACE_MS);

  assert.equal(getRoom('duel'), null);
  assert.equal(cleaned, 1);
});

// --- Réadhésion après une coupure : rôle conservé, membre fantôme retiré ---

test('une nouvelle socket du même compte reprend le rôle P1 et supprime le membre fantôme', () => {
  const room = createRoom({ id: 'room' });
  addMember('room', 'old-host', { accountKey: 'alice#AAAA', role: 'P1' });
  addMember('room', 'partner', { accountKey: 'bob#BBBB' });

  const rejoined = addMember('room', 'new-host', { accountKey: 'alice#AAAA' });

  assert.equal(rejoined.role, 'P1');
  assert.equal(room.members.has('old-host'), false);
  assert.deepEqual([...room.members.keys()], ['partner', 'new-host']);
  assert.equal(room.members.get('partner').role, 'P2');
});

test('le partenaire P2 qui se reconnecte garde aussi son rôle', () => {
  const room = createRoom({ id: 'room' });
  addMember('room', 'host', { accountKey: 'alice#AAAA', role: 'P1' });
  addMember('room', 'old-partner', { accountKey: 'bob#BBBB' });

  const rejoined = addMember('room', 'new-partner', { accountKey: 'bob#BBBB' });

  assert.equal(rejoined.role, 'P2');
  assert.deepEqual([...room.members.keys()], ['host', 'new-partner']);
});

test('l\'hôte reconnecté ne devient pas P2 même quand son fantôme est seul dans la salle', () => {
  createRoom({ id: 'room' });
  addMember('room', 'old-host', { accountKey: 'alice#AAAA', role: 'P1' });
  const rejoined = addMember('room', 'new-host', { accountKey: 'alice#AAAA' });

  assert.equal(rejoined.role, 'P1');
  assert.equal(getRoom('room').members.size, 1);
});

test('sans fantôme, le rôle par défaut s\'applique ; les clés absentes ou anonymes ne désignent personne', () => {
  const room = createRoom({ id: 'room' });
  addMember('room', 'host', { accountKey: 'alice#AAAA', role: 'P1' });

  assert.equal(addMember('room', 'anon-1', { accountKey: 'anon:anon-1' }).role, 'P2');
  assert.equal(addMember('room', 'anon-2', { accountKey: 'anon:anon-1' }).role, 'P2');
  assert.equal(addMember('room', 'nobody', { accountKey: null }).role, 'P2');
  assert.equal(addMember('room', 'carol', { accountKey: 'carol#CCCC' }).role, 'P2');
  assert.equal(room.members.size, 5);
});

test('un rôle explicite (création, Versus) ne retire aucun membre', () => {
  const room = createRoom({ id: 'room' });
  addMember('room', 'first', { accountKey: 'alice#AAAA', role: 'P1' });

  const second = addMember('room', 'second', { accountKey: 'alice#AAAA', role: 'P2' });

  assert.equal(second.role, 'P2');
  assert.deepEqual([...room.members.keys()], ['first', 'second']);
});

test('la même socket qui rejoint à nouveau garde son rôle et ne retire personne', () => {
  const room = createRoom({ id: 'room' });
  addMember('room', 'host', { accountKey: 'alice#AAAA', role: 'P1' });
  addMember('room', 'guest', { accountKey: 'bob#BBBB' });

  assert.equal(addMember('room', 'guest', { accountKey: 'bob#BBBB' }).role, 'P2');
  assert.equal(room.members.size, 2);
});

test('emitRoomPresence diffuse le nombre de membres, sauf pour une salle absente ou Versus', () => {
  const sent = [];
  const io = { to: target => ({ emit: (event, payload) => sent.push({ target, event, payload }) }) };
  createRoom({ id: 'room' });
  createRoom({ id: 'duel', kind: 'versus', versus: {} });
  addMember('room', 'a');
  addMember('room', 'b');
  addMember('duel', 'a', { role: 'P1' });

  emitRoomPresence(io, 'room');
  emitRoomPresence(io, 'duel');
  emitRoomPresence(io, 'missing');

  assert.deepEqual(sent, [{ target: 'room', event: 'room_presence', payload: { roomId: 'room', count: 2 } }]);
});

test('leaveAllRooms retire la socket de ses salles et annonce la présence restante', () => {
  const sent = [];
  const io = { to: target => ({ emit: (event, payload) => sent.push({ target, event, payload }) }) };
  createRoom({ id: 'first' });
  createRoom({ id: 'second' });
  createRoom({ id: 'duel', kind: 'versus', versus: {} });
  addMember('first', 'departing');
  addMember('first', 'staying');
  addMember('second', 'departing');
  addMember('duel', 'departing', { role: 'P1' });

  assert.deepEqual(new Set(leaveAllRooms(io, 'departing')), new Set(['first', 'second', 'duel']));

  assert.deepEqual(
    sent.map(e => [e.target, e.payload.count]).sort(),
    [['first', 1], ['second', 0]],
  );
  assert.deepEqual(leaveAllRooms(io, 'departing'), []);
});

test('l\'hôte dont la coupure a déjà été détectée reprend P1 à côté du partenaire resté dans la salle', () => {
  const room = createRoom({ id: 'room', hostKey: 'alice#AAAA' });
  addMember('room', 'old-host', { accountKey: 'alice#AAAA', role: 'P1' });
  addMember('room', 'partner', { accountKey: 'bob#BBBB' });
  removeSocketFromAllRooms('old-host');

  const rejoined = addMember('room', 'new-host', { accountKey: 'alice#AAAA' });

  assert.equal(rejoined.role, 'P1');
  assert.equal(room.members.get('partner').role, 'P2');
});

test('l\'hôte ne prend pas P1 si un autre membre le détient déjà, et un autre compte ne le prend jamais', () => {
  createRoom({ id: 'room', hostKey: 'alice#AAAA' });
  addMember('room', 'partner', { accountKey: 'bob#BBBB', role: 'P1' });

  assert.equal(addMember('room', 'new-host', { accountKey: 'alice#AAAA' }).role, 'P2');
  assert.equal(addMember('room', 'carol', { accountKey: 'carol#CCCC' }).role, 'P2');
});
