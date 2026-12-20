import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rejoinCall } from '../src/utils/rejoin.ts';

const account = { pseudo: 'alice', tag: 'AAAA' };

test('aucune salle active : rien à rejoindre', () => {
  assert.equal(rejoinCall({}, account), null);
  assert.equal(rejoinCall({ versusRoomId: null, hexRoomId: null, roomId: null }, account), null);
  assert.equal(rejoinCall({ roomId: '' }, account), null);
});

test('salle Démineur : join_room avec l\'identité du compte actif', () => {
  assert.deepEqual(rejoinCall({ roomId: 'ABC123' }, account), {
    event: 'join_room', args: ['ABC123', 'alice', 'AAAA'],
  });
});

test('salle Démineur sans compte : identité absente, la socket reste anonyme', () => {
  assert.deepEqual(rejoinCall({ roomId: 'ABC123' }, null), {
    event: 'join_room', args: ['ABC123', undefined, undefined],
  });
});

test('salle Hexcells : hex:join_room avec un objet', () => {
  assert.deepEqual(rejoinCall({ hexRoomId: 'HEX001' }, account), {
    event: 'hex:join_room', args: [{ roomId: 'HEX001' }],
  });
});

test('salle Versus : versus:join_room avec un objet', () => {
  assert.deepEqual(rejoinCall({ versusRoomId: 'VS0001' }, account), {
    event: 'versus:join_room', args: [{ roomId: 'VS0001' }],
  });
});

test('le Versus et Hexcells priment sur une salle Démineur périmée', () => {
  assert.equal(rejoinCall({ versusRoomId: 'V', hexRoomId: 'H', roomId: 'R' }, account)?.event, 'versus:join_room');
  assert.equal(rejoinCall({ hexRoomId: 'H', roomId: 'R' }, account)?.event, 'hex:join_room');
});
