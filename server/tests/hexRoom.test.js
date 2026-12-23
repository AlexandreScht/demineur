// Partie Hexcells partagée serveur / client local : déterminisme par graine, rejeu strict du journal.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  createHexGame, revealCell, nextLevel, buildNextBoard, hintResult, restartGame, replayHex, serializeHex,
  restoreHex, hexHash,
} = require('../engine/hexRoom');
const { createRng } = require('../hexGameLogic');

const config = (seed, extra = {}) => ({
  mode: 'infinite', seed,
  settings: { cols: 7, rows: 6, holeDensity: 0.1, mineDensity: 0.18, mistakesAllowed: 6, hintsCount: 3 },
  ...extra,
});
const active = (game) => game.grid.flat().filter((cell) => cell.active);
const closedCells = (game) => active(game).filter((cell) => !cell.revealed);

// Joue une partie au hasard en journalisant chaque action effective, comme le client local.
function play(seed, steps) {
  const random = createRng(`joueur:${seed}`);
  const pick = (list) => list[Math.floor(random() * list.length)];
  let game = createHexGame(config(seed));
  const journal = [];
  for (let i = 0; i < steps; i++) {
    const roll = random();
    let action;
    if (game.state === 'lost' || game.state === 'won' || roll < 0.02) {
      action = { k: 'r', s: `${seed}-${i}` };
      game = restartGame(game, action.s);
    } else if (roll < 0.55) {
      const cell = pick(closedCells(game).filter((c) => !c.flagged && !c.questioned && (!c.isMine || random() < 0.1)));
      if (!cell) continue;
      action = { k: 'c', col: cell.col, row: cell.row };
      const result = revealCell(game, cell.col, cell.row);
      assert.ok(result);
      if (result.won && game.mode === 'infinite') nextLevel(game);
    } else if (roll < 0.9) {
      const cell = pick(closedCells(game).filter((c) => !c.autoFlagged));
      if (!cell) continue;
      const mark = Math.floor(random() * 3);
      action = { k: 'f', col: cell.col, row: cell.row, m: mark };
      assert.ok(game.toggleFlag(cell.col, cell.row, mark));
    } else {
      action = { k: 'h' };
      if (hintResult(game).none) continue;
    }
    journal.push(action);
  }
  return { game, journal };
}

const replayAll = (seed, journal) => journal.reduce((game, action) => replayHex(game, action), createHexGame(config(seed)));

test('même graine : même premier plateau et même niveau 2, avec ou sans plateau calculé d’avance', () => {
  const a = createHexGame(config('graine'));
  const b = createHexGame(config('graine'));
  const first = active(a)[10];
  assert.ok(revealCell(a, first.col, first.row));
  assert.ok(revealCell(b, first.col, first.row));
  assert.equal(hexHash(a), hexHash(b));
  const prepared = buildNextBoard(config('graine'), 'graine:2');
  nextLevel(a);
  nextLevel(b, prepared);
  assert.equal(a.level, 2);
  assert.equal(hexHash(a), hexHash(b));
  assert.notEqual(createHexGame(config('autre')).grid, undefined);
});

test('rejeu strict : une action sans effet ou mal formée est refusée', () => {
  const game = createHexGame(config('strict'));
  assert.throws(() => replayHex(game, { k: 'h' }), /Action invalide/);
  assert.throws(() => replayHex(game, { k: 'c', col: -1, row: 0 }), /Action invalide/);
  assert.throws(() => replayHex(game, { k: 'f', col: 0, row: 0 }), /Action invalide/);
  assert.throws(() => replayHex(game, { k: 'x' }), /Action invalide/);
  assert.throws(() => replayHex(game, { k: 'r', s: 'x'.repeat(100) }), /Action invalide/);
});

test('état sérialisé (passage par un worker) : la partie continue à l’identique', () => {
  const direct = createHexGame(config('copie'));
  const viaWorker = () => restoreHex(config('copie'), structuredClone(serializeHex(direct)));
  const first = active(direct)[12];
  const idle = viaWorker();
  revealCell(idle, first.col, first.row);
  revealCell(direct, first.col, first.row);
  assert.equal(hexHash(idle), hexHash(direct));
  const generated = viaWorker();
  nextLevel(generated);
  nextLevel(direct);
  assert.equal(hexHash(generated), hexHash(direct));
});

test('500 parties au hasard rejouées depuis leur journal : aucune refusée, état identique', () => {
  let levels = 0;
  let actions = 0;
  for (let n = 0; n < 500; n++) {
    const seed = `fuzz${n}`;
    const { game, journal } = play(seed, 40);
    levels += game.level - 1;
    actions += journal.length;
    assert.equal(hexHash(replayAll(seed, journal)), hexHash(game), seed);
  }
  assert.ok(actions > 8000, `${actions} actions`);
  assert.ok(levels > 100, `${levels} niveaux`);
});
