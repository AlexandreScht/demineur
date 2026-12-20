import { test } from 'node:test';
import assert from 'node:assert/strict';
import { moveCursor, removeCursor } from '../src/utils/partnerCursors.ts';

test('un curseur apparaît puis se déplace sans toucher aux autres', () => {
  const a = moveCursor({}, 'p1', { x: 10, y: 20, role: 'P2' });
  assert.deepEqual(a, { p1: { x: 10, y: 20, role: 'P2' } });
  const b = moveCursor(a, 'p2', { x: 1, y: 2, role: 'P1' });
  const c = moveCursor(b, 'p1', { x: 11, y: 21, role: 'P2' });
  assert.deepEqual(c, { p1: { x: 11, y: 21, role: 'P2' }, p2: { x: 1, y: 2, role: 'P1' } });
  assert.deepEqual(a, { p1: { x: 10, y: 20, role: 'P2' } }); // l'ancien état n'est pas modifié
});

test('une position identique ne change rien (même objet : pas de rendu)', () => {
  const a = moveCursor({}, 'p1', { x: 10, y: 20, role: 'P2' });
  assert.equal(moveCursor(a, 'p1', { x: 10, y: 20, role: 'P2' }), a);
  assert.notEqual(moveCursor(a, 'p1', { x: 10, y: 20, role: 'P1' }), a);
});

test('partner_leave retire le curseur, et rien si l’identifiant est inconnu', () => {
  const a = moveCursor(moveCursor({}, 'p1', { x: 1, y: 1, role: 'P2' }), 'p2', { x: 2, y: 2, role: 'P1' });
  const b = removeCursor(a, 'p1');
  assert.deepEqual(b, { p2: { x: 2, y: 2, role: 'P1' } });
  assert.equal(removeCursor(b, 'absent'), b);
  assert.equal('p1' in a, true);
});
