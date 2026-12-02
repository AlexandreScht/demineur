const { test, beforeEach, afterEach } = require('node:test');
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
} = require('../rooms');

beforeEach(() => rooms.clear());
afterEach(() => rooms.clear());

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
