// Tests dorés du moteur : pour des graines fixes, les grilles produites sont comparées
// à des instantanés JSON (tests/golden/). Toute modification du moteur de génération
// (Démineur, Hexcells, RNG) qui change un plateau fait échouer ce test.
//
// Régénérer volontairement les instantanés (après un changement de moteur assumé) :
//   UPDATE_GOLDEN=1 node --test tests/golden.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const MinesweeperGame = require('../gameLogic');
const { HexcellsGame } = require('../hexGameLogic');
const { createRng } = require('../rng');

const GOLDEN_DIR = path.join(__dirname, 'golden');
const UPDATE = process.env.UPDATE_GOLDEN === '1';

// Mêmes dimensions que getDifficultyPreset (server/index.js).
const MS_PRESETS = {
  easy: { rows: 10, cols: 10, mines: 15 },
  medium: { rows: 16, cols: 16, mines: 50 },
  hard: { rows: 16, cols: 30, mines: 110 },
  hardcore: { rows: 20, cols: 35, mines: 150 },
};

// Un plateau golden = ses cases sous forme de texte (une ligne par rangée), pour des diffs lisibles.
// Démineur : '*' mine, '0'-'8' voisines, 'L' chiffres menteurs (détaillés dans `lying`).
function serializeMinesweeper(game, meta) {
  const rows = [];
  const open = [];
  const given = [];
  const lying = [];
  for (const row of game.grid) {
    let cells = '';
    let opened = '';
    for (const cell of row) {
      if (cell.isMine) cells += '*';
      else if (cell.lyingNumbers) {
        cells += 'L';
        lying.push([cell.x, cell.y, ...cell.lyingNumbers]);
      } else cells += String(cell.neighborCount);
      opened += cell.isOpen ? '1' : '0';
      if (cell.given) given.push([cell.x, cell.y]);
    }
    rows.push(cells);
    open.push(opened);
  }
  const out = { minesCount: game.minesCount, isGenerated: game.isGenerated, rows, open, given, lying };
  if (meta) out.meta = meta;
  return out;
}

// Hexcells : '.' trou, '*' mine, '0'-'9' nombre de mines adjacentes ; état = '-' caché, 'r' révélée,
// 'g' donnée, 'd' distante ; 'c' = indice consécutif.
function serializeHex(game) {
  const cells = [];
  const state = [];
  const consecutive = [];
  const distant = [];
  for (let r = 0; r < game.rows; r++) {
    let c1 = '';
    let c2 = '';
    let c3 = '';
    for (let c = 0; c < game.cols; c++) {
      const cell = game.grid[c][r];
      if (!cell.active) { c1 += '.'; c2 += '-'; c3 += '-'; continue; }
      c1 += cell.isMine ? '*' : String(cell.adjacentMines);
      c2 += cell.isGiven ? 'g' : cell.isDistant && cell.revealed ? 'd' : cell.revealed ? 'r' : '-';
      c3 += cell.adjacentConsecutive ? 'c' : '-';
      if (cell.isDistant) distant.push([c, r, cell.distantMines]);
    }
    cells.push(c1);
    state.push(c2);
    consecutive.push(c3);
  }
  return {
    orient: game.orient,
    totalMines: game.totalMines,
    minesLeft: game.minesLeft,
    noGuessFallback: game.noGuessFallback,
    isGenerated: game.isGenerated,
    cells, state, consecutive, distant,
    lineHints: game.getLineHints(),
  };
}

// --- Démineur ---------------------------------------------------------------------------

function newMinesweeper(preset, { mode = 'classic', ...options } = {}) {
  const { rows, cols, mines } = MS_PRESETS[preset];
  const game = new MinesweeperGame(rows, cols, mines, mode, 3, preset, 0, !!options.allowLying, options.lyingChance ?? 12.5, {
    noGuess: options.noGuess,
  });
  game.initializeEmptyGrid();
  return game;
}

// Premier clic : le centre, puis les coins, comme tests/noGuess.test.js.
function firstClick(game, seed) {
  const positions = [
    { x: Math.floor(game.cols / 2), y: Math.floor(game.rows / 2) },
    { x: 0, y: 0 },
    { x: game.cols - 1, y: game.rows - 1 },
    { x: 0, y: Math.floor(game.rows / 2) },
  ];
  return positions[(seed - 1) % positions.length];
}

function buildMinesweeperCases() {
  const cases = {};

  // Génération classique (sans No-Guess) : seule dépendance, le PRNG graine.
  for (const preset of Object.keys(MS_PRESETS)) {
    for (const seed of [1, 2, 3, 42, 2024]) {
      const game = newMinesweeper(preset, { noGuess: false });
      const { x, y } = firstClick(game, seed);
      game.generateMines(x, y, null, null, createRng(seed));
      cases[`classic/${preset}/${seed}`] = serializeMinesweeper(game);
    }
  }

  // No-Guess : uniquement les presets rapides (le plateau dépend d'une échéance Date.now()
  // qui ne doit jamais être atteinte pour rester déterministe).
  for (const [preset, seeds] of [['easy', [1, 2, 3, 4, 5, 6]], ['medium', [1, 2, 3, 4]]]) {
    for (const seed of seeds) {
      const game = newMinesweeper(preset, { noGuess: true });
      const { x, y } = firstClick(game, seed);
      const meta = game.generateNoGuess(x, y, { seed });
      cases[`noguess/${preset}/${seed}`] = serializeMinesweeper(game, meta);
    }
  }

  // Chiffres menteurs (mode difficile).
  for (const seed of [1, 2]) {
    const game = new MinesweeperGame(12, 12, 20, 'classic', 3, 'custom', 0, true, 25, { noGuess: false });
    game.initializeEmptyGrid();
    game.generateMines(6, 6, null, null, createRng(seed));
    cases[`lying/classic/${seed}`] = serializeMinesweeper(game);
  }
  {
    const game = newMinesweeper('easy', { noGuess: true, allowLying: true, lyingChance: 25 });
    const meta = game.generateNoGuess(5, 5, { seed: 1 });
    cases['lying/noguess/easy/1'] = serializeMinesweeper(game, meta);
  }

  // Niveau suivant du mode Infini : la dernière rangée du plateau précédent devient la première.
  for (const [label, noGuess, seeds] of [['classic', false, [1, 2, 3]], ['noguess', true, [1, 2]]]) {
    for (const seed of seeds) {
      const first = newMinesweeper('easy', { mode: 'infinite', noGuess: false });
      first.generateMines(5, 5, null, null, createRng(100 + seed));
      const lastRow = first.grid.at(-1).map(cell => ({ ...cell, isOpen: true, flag: 0 }));
      const game = newMinesweeper('easy', { mode: 'infinite', noGuess });
      const meta = game.initializeNextLevel(lastRow, { seed, noGuess });
      cases[`nextlevel/${label}/easy/${seed}`] = serializeMinesweeper(game, meta);
    }
  }

  return cases;
}

// --- Hexcells ---------------------------------------------------------------------------

function buildHexcellsCases() {
  const cases = {};
  const play = (options, seed) => {
    const game = new HexcellsGame({ ...options, seed }).initializeEmptyBoard();
    const col = Math.floor(game.cols / 2);
    const row = Math.floor(game.rows / 2);
    const start = game.grid[col][row].active ? game.grid[col][row] : game.grid.flat().find(cell => cell.active);
    game.reveal(start.col, start.row);
    return game;
  };

  for (const preset of ['easy', 'medium', 'hard']) {
    for (const seed of ['golden-1', 'golden-2', 'golden-3', 7]) {
      cases[`classic/${preset}/${seed}`] = serializeHex(play({ preset }, seed));
    }
  }
  // Sans No-Guess, orientation et symétrie imposées, indices distants désactivés.
  cases['noguess-off/medium/golden-1'] = serializeHex(play({ preset: 'medium', settings: { noGuess: false } }, 'golden-1'));
  cases['flat/easy/golden-1'] = serializeHex(play({ preset: 'easy', settings: { orientation: 'flat' } }, 'golden-1'));
  cases['pointy-symmetry/medium/golden-2'] = serializeHex(
    play({ preset: 'medium', settings: { orientation: 'pointy', symmetry: 'horizontal' } }, 'golden-2'),
  );
  cases['no-distant/easy/golden-1'] = serializeHex(play({ preset: 'easy', settings: { distantIndices: false } }, 'golden-1'));

  // Niveau suivant du mode Infini : génération immédiate (preGenerate) avec la graine du niveau.
  for (const seed of ['level-2', 'level-3']) {
    const game = new HexcellsGame({ preset: 'easy', mode: 'infinite', seed: 'golden-1' }).initializeEmptyBoard();
    game.initializeNextLevel(seed);
    cases[`nextlevel/easy/${seed}`] = serializeHex(game);
  }
  return cases;
}

// --- Comparaison ------------------------------------------------------------------------

function loadGolden(file, build) {
  const target = path.join(GOLDEN_DIR, file);
  if (UPDATE) {
    fs.mkdirSync(GOLDEN_DIR, { recursive: true });
    fs.writeFileSync(target, JSON.stringify(build(), null, 1) + '\n');
  }
  assert.ok(fs.existsSync(target), `instantané absent : ${target} (UPDATE_GOLDEN=1 pour le créer)`);
  return JSON.parse(fs.readFileSync(target, 'utf8'));
}

const minesweeperGolden = loadGolden('minesweeper.json', buildMinesweeperCases);
const hexcellsGolden = loadGolden('hexcells.json', buildHexcellsCases);

test('le jeu d\'instantanés dorés couvre au moins les cas attendus', () => {
  assert.ok(Object.keys(minesweeperGolden).length >= 35);
  assert.ok(Object.keys(hexcellsGolden).length >= 16);
});

const minesweeperActual = UPDATE ? minesweeperGolden : buildMinesweeperCases();
for (const [name, expected] of Object.entries(minesweeperGolden)) {
  test(`golden Démineur ${name}`, () => {
    assert.deepEqual(minesweeperActual[name], expected);
  });
}

const hexcellsActual = UPDATE ? hexcellsGolden : buildHexcellsCases();
for (const [name, expected] of Object.entries(hexcellsGolden)) {
  test(`golden Hexcells ${name}`, () => {
    assert.deepEqual(hexcellsActual[name], expected);
  });
}

test('chaque cas calculé a un instantané doré (aucun cas non couvert)', () => {
  assert.deepEqual(Object.keys(minesweeperActual).sort(), Object.keys(minesweeperGolden).sort());
  assert.deepEqual(Object.keys(hexcellsActual).sort(), Object.keys(hexcellsGolden).sort());
});
