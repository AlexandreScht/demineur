import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRoomPresence, roomPresence } from '../src/utils/roomPresence.ts';

test('sans information du serveur, on suppose un partenaire (comportement d\'avant)', () => {
  assert.equal(createRoomPresence().hasPeers('ROOM'), true);
});

test('seul dans la salle : plus de curseur émis ; à deux ou plus : curseurs émis', () => {
  const presence = createRoomPresence();
  presence.set('ROOM', 1);
  assert.equal(presence.hasPeers('ROOM'), false);
  presence.set('ROOM', 2);
  assert.equal(presence.hasPeers('ROOM'), true);
  presence.set('ROOM', 3);
  assert.equal(presence.hasPeers('ROOM'), true);
  presence.set('ROOM', 0);
  assert.equal(presence.hasPeers('ROOM'), false);
});

test('chaque salle a son compteur ; forget et reset reviennent à « inconnu »', () => {
  const presence = createRoomPresence();
  presence.set('A', 1);
  presence.set('B', 2);
  assert.deepEqual([presence.hasPeers('A'), presence.hasPeers('B')], [false, true]);

  presence.forget('A');
  assert.equal(presence.hasPeers('A'), true);
  assert.equal(presence.hasPeers('B'), true);

  presence.set('A', 1);
  presence.reset();
  assert.equal(presence.hasPeers('A'), true);
});

test('l\'instance partagée par l\'application est utilisable telle quelle', () => {
  roomPresence.set('SHARED', 1);
  assert.equal(roomPresence.hasPeers('SHARED'), false);
  roomPresence.reset();
  assert.equal(roomPresence.hasPeers('SHARED'), true);
});
