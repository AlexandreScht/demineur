import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyHexDelta, checkRev, shouldApplyInit } from '../src/utils/deltas.ts';

// Rejoue l'ordre d'un rendu React groupé : listener hex:init_game (N), listener hex:delta (N+1), puis l'effet
// de la prop initData du parent avec la même init N.
test('init Hexcells reçue deux fois dans le même rendu : le delta plus récent n’est pas écrasé', () => {
  const view = (flagged) => ({ grid: [[{ col: 0, row: 0, revealed: false, flagged }]], gameState: 'playing' });
  const init = { roomId: 'H', rev: 4, view: view(false) };
  const state = { applied: null, rev: null, view: null };
  const applyInit = (d) => {
    if (!shouldApplyInit(state.applied, state.rev, d)) return;
    Object.assign(state, { applied: d, rev: d.rev, view: d.view });
  };
  applyInit(init); // listener
  const delta = { roomId: 'H', rev: 5, changes: [{ col: 0, row: 0, revealed: false, flagged: true }] };
  assert.equal(checkRev(state.rev, delta.rev), 'apply');
  state.rev = delta.rev;
  state.view = applyHexDelta(state.view, delta);
  applyInit(init); // effet de la prop, même objet
  assert.equal(state.view.grid[0][0].flagged, true);
  applyInit({ ...init }); // copie d'une init plus ancienne que le delta
  assert.equal(state.view.grid[0][0].flagged, true);
  const restart = { roomId: 'H', rev: 5, view: view(false) };
  applyInit(restart); // restart : même révision, nouvelle vue
  assert.equal(state.view.grid[0][0].flagged, false);
  assert.equal(shouldApplyInit(null, 9, { view: {} }), true, 'serveur sans révision');
  assert.equal(shouldApplyInit(init, init.rev, init), false, 'même objet, même révision : déjà appliquée');
});
