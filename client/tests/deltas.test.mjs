import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyHexDelta, applyVersusDelta, checkRev, revOf } from '../src/utils/deltas.ts';

// La propriété « état initial + deltas = état complet » contre le vrai serveur est dans server/tests
// (versusDelta.test.js, hexDelta.test.js) : elle charge ce même fichier. Ici, le comportement local.

const msCell = (x, y, extra = {}) => ({ x, y, isOpen: false, flag: 0, scanned: null, ...extra });
const msState = () => ({
  gameType: 'minesweeper',
  grid: [[msCell(0, 0), msCell(1, 0)], [msCell(0, 1), msCell(1, 1)]],
  hp: 3, mines: 1, scansAvailable: 2, progressPct: 0,
});

test('checkRev : suite directe, doublon, trou, base inconnue', () => {
  assert.equal(checkRev(4, 5), 'apply');
  assert.equal(checkRev(4, 4), 'stale');
  assert.equal(checkRev(4, 2), 'stale');
  assert.equal(checkRev(4, 6), 'gap');
  assert.equal(checkRev(4, 40), 'gap');
  assert.equal(checkRev(null, 1), 'gap');
  assert.equal(checkRev(undefined, 1), 'gap');
  assert.equal(checkRev(0, 1), 'apply');
  assert.equal(checkRev(4, Number.NaN), 'gap');
});

test('revOf : la révision d’un état complet, ou null', () => {
  assert.equal(revOf({ rev: 7 }), 7);
  assert.equal(revOf({ rev: 0 }), 0);
  assert.equal(revOf({}), null);
  assert.equal(revOf(null), null);
  assert.equal(revOf({ rev: '3' }), null);
  assert.equal(revOf({ rev: 1.5 }), null);
});

test('versus Démineur : remplace les cases, met à jour les compteurs, sans muter l’état précédent', () => {
  const state = msState();
  const snapshot = structuredClone(state);
  const open = msCell(1, 0, { isOpen: true, neighborCount: 1 });
  const next = applyVersusDelta(state, {
    roomId: 'R', boardIndex: 0, rev: 1, changes: [open, msCell(0, 1, { flag: 1 })], hp: 2, scansAvailable: 1, progressPct: 33,
  });
  assert.deepEqual(state, snapshot, 'l’état précédent n’est pas modifié');
  assert.deepEqual(next.grid[0][1], open);
  assert.equal(next.grid[1][0].flag, 1);
  assert.equal(next.hp, 2);
  assert.equal(next.scansAvailable, 1);
  assert.equal(next.progressPct, 33);
  assert.equal(next.grid[0][0], state.grid[0][0], 'les cases inchangées sont partagées');
  assert.notEqual(next.grid[0], state.grid[0]);

  const unchanged = applyVersusDelta(state, { roomId: 'R', boardIndex: 0, rev: 2, changes: [], progressPct: 0 });
  assert.equal(unchanged.hp, 3);
  assert.equal(unchanged.scansAvailable, 2);
});

test('versus : un delta qui ne rentre pas dans l’état renvoie null (le client redemandera l’état complet)', () => {
  const outside = { roomId: 'R', boardIndex: 0, rev: 1, progressPct: 0 };
  assert.equal(applyVersusDelta(msState(), { ...outside, changes: [msCell(5, 0)] }), null);
  assert.equal(applyVersusDelta(msState(), { ...outside, changes: [msCell(0, 9)] }), null);
  assert.equal(applyVersusDelta(null, { ...outside, changes: [] }), null);
  assert.equal(applyVersusDelta(msState(), { ...outside, changes: undefined }), null);
  assert.equal(applyVersusDelta({ gameType: 'hexcells' }, { ...outside, changes: [] }), null, 'Hexcells sans view');
});

const hexCell = (col, row, extra = {}) => ({ col, row, active: true, revealed: false, flagged: false, ...extra });
const hexView = (settings = { mistakesAllowed: 2 }) => ({
  orient: 'pointy', cols: 2, rows: 2, minesPlaced: true, gameState: 'playing', totalMines: 1,
  minesLeft: 1, mistakes: 0, livesRemaining: 3, hintsLeft: 2, settings,
  grid: [[hexCell(0, 0), hexCell(0, 1)], [hexCell(1, 0), hexCell(1, 1)]],
});

test('hex : cases, compteurs et vies restantes déduites des erreurs autorisées', () => {
  const view = hexView();
  const snapshot = structuredClone(view);
  const revealed = hexCell(1, 1, { revealed: true, adjacentMines: 1, isMine: undefined });
  const next = applyHexDelta(view, {
    changes: [revealed, hexCell(0, 1, { flagged: true })], minesLeft: 0, mistakes: 1, hintsLeft: 1, gameState: 'lost',
  });
  assert.deepEqual(view, snapshot);
  assert.equal(next.grid[1][1], revealed);
  assert.equal(next.grid[0][1].flagged, true);
  assert.equal(next.minesLeft, 0);
  assert.equal(next.mistakes, 1);
  assert.equal(next.livesRemaining, 2);
  assert.equal(next.hintsLeft, 1);
  assert.equal(next.gameState, 'lost');
  assert.equal(next.grid[0][0], view.grid[0][0]);
});

test('hex : vies illimitées, la valeur de la vue complète est conservée ; plus de vies que d’erreurs autorisées, jamais négatif', () => {
  const unlimited = applyHexDelta({ ...hexView({ mistakesAllowed: -1 }), livesRemaining: null }, { changes: [], mistakes: 5 });
  assert.equal(unlimited.mistakes, 5);
  assert.equal(unlimited.livesRemaining, null);
  const over = applyHexDelta(hexView({ mistakesAllowed: 1 }), { changes: [], mistakes: 9 });
  assert.equal(over.livesRemaining, 0);
  assert.equal(applyHexDelta(hexView(), { changes: [hexCell(7, 0)] }), null);
  assert.equal(applyHexDelta(hexView(), { changes: [hexCell(0, 9)] }), null);
});

test('versus Hexcells : la vue est mise à jour sous `view`, avec les compteurs de premier niveau', () => {
  const state = { gameType: 'hexcells', view: hexView(), mistakes: 0, hintsLeft: 2, progressPct: 0, boardIndex: 0 };
  const next = applyVersusDelta(state, {
    roomId: 'R', boardIndex: 0, rev: 3, changes: [hexCell(0, 0, { revealed: true, adjacentMines: 0 })],
    minesLeft: 1, mistakes: 1, hintsLeft: 1, progressPct: 25,
  });
  assert.equal(next.view.grid[0][0].revealed, true);
  assert.equal(next.view.mistakes, 1);
  assert.equal(next.view.livesRemaining, 2);
  assert.equal(next.mistakes, 1);
  assert.equal(next.hintsLeft, 1);
  assert.equal(next.view.hintsLeft, 1);
  assert.equal(next.progressPct, 25);
  assert.equal(state.view.grid[0][0].revealed, false, 'l’état précédent n’est pas modifié');
});
