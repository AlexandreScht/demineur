import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initIdentity, patchGrid } from '../src/utils/msInit.ts';
import { chronoReduce, CHRONO_IDLE } from '../src/utils/chrono.ts';

const cell = (x, y, extra = {}) => ({ x, y, isOpen: false, flag: 0, ...extra });
const grid = (rows, cols) => Array.from({ length: rows }, (_, y) => Array.from({ length: cols }, (_, x) => cell(x, y)));

test('update_grid hors de la grille courante : écarté sans rien modifier ni lever', () => {
  const small = grid(2, 2);
  assert.equal(patchGrid(small, [cell(0, 0, { isOpen: true }), cell(0, 5, { isOpen: true })]), null);
  assert.equal(small[0][0].isOpen, false, 'aucune affectation partielle');
  assert.equal(patchGrid(small, [cell(2, 0)]), null);
  assert.equal(patchGrid(small, [cell(-1, 0)]), null);
  const next = patchGrid(small, [cell(1, 1, { isOpen: true })]);
  assert.notEqual(next, small);
  assert.equal(next[1][1].isOpen, true);
});

test('identité de partie : même salle et même partie = reprise ; autre partie = nouvelle ; inconnue = inchangé', () => {
  assert.deepEqual(initIdentity(null, { roomId: 'A', gameId: 1 }), { key: 'A#1' });
  assert.deepEqual(initIdentity('A#1', { roomId: 'A', gameId: 1 }), { key: 'A#1', same: true });
  assert.deepEqual(initIdentity('A#1', { roomId: 'A', gameId: 2 }), { key: 'A#2', same: false });
  assert.deepEqual(initIdentity('A#2', { roomId: 'B', gameId: 2 }), { key: 'B#2', same: false });
  assert.deepEqual(initIdentity('A#2', {}), { key: 'A#2' }, 'init du moteur local');
});

test('chrono : une autre partie sur une grille entamée repart de zéro, la même partie garde son temps', () => {
  const T0 = 1_000_000;
  const running = chronoReduce(CHRONO_IDLE, { type: 'open' }, T0);
  const resumed = chronoReduce(running, { type: 'init', opened: true, over: false, same: true }, T0 + 50_000);
  assert.equal(resumed, running);
  const other = chronoReduce(running, { type: 'init', opened: true, over: false, same: false }, T0 + 50_000);
  assert.equal(other.status, 'running');
  assert.equal(other.startedAt, T0 + 50_000);
  const stopped = chronoReduce(running, { type: 'end' }, T0 + 9_000);
  const restarted = chronoReduce(stopped, { type: 'init', opened: false, over: false, same: false }, T0 + 60_000);
  assert.equal(restarted, CHRONO_IDLE);
  const wonElsewhere = chronoReduce(running, { type: 'init', opened: true, over: true, same: false }, T0 + 60_000);
  assert.equal(wonElsewhere.status, 'stopped');
  assert.equal(wonElsewhere.measured, false);
});
