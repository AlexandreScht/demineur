const test = require('node:test');
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const MinesweeperGame = require('../gameLogic');
const { simulateMinesweeper } = require('../minesweeperSolver');

const startedAt = performance.now();
const presets = {
  easy: { rows: 10, cols: 10, mines: 15 },
  medium: { rows: 16, cols: 16, mines: 50 },
  hard: { rows: 16, cols: 30, mines: 110 },
};

function assertSolvable(game, initialOpen, firstClick) {
  const { x, y } = firstClick;
  assert.equal(game.isGenerated, true);
  assert.equal(game.grid[y][x].isMine, false, 'la case de départ doit être sûre');
  assert.equal(game.minesCount, game.grid.flat().filter(cell => cell.isMine).length);

  const result = simulateMinesweeper(game.grid, { initialOpen, totalMines: game.minesCount });
  assert.deepEqual({ solved: result.solved, ok: result.ok }, { solved: true, ok: true });
  return result;
}

function generateFirstBoard(game, seed) {
  const { rows, cols } = game;
  const positions = [
    { x: Math.floor(cols / 2), y: Math.floor(rows / 2) },
    { x: 0, y: 0 },
    { x: cols - 1, y: rows - 1 },
    { x: 0, y: Math.floor(rows / 2) },
  ];
  const firstClick = positions[(seed - 1) % positions.length];
  const { x, y } = firstClick;
  game.generateNoGuess(x, y, { seed });
  return assertSolvable(game, [firstClick], firstClick);
}

function prepareTransition(game, seed) {
  return completeLevel(game, generateFirstBoard(game, seed));
}

function completeLevel(game, { opened }) {
  for (const [index, cell] of game.grid.flat().entries()) {
    if (!cell.isMine) cell.isOpen = Boolean(opened[index]);
  }
  assert.equal(game.checkWin(), true);
  return game.grid.at(-1);
}

function transitionAndVerify(game, previousLastRow, options) {
  const firstSafe = previousLastRow.find(cell => !cell.isMine);
  assert.ok(firstSafe, 'la ligne source doit contenir une case sûre');

  const { solved, fallback, givenCells } = game.initializeNextLevel(previousLastRow, options);
  assert.deepEqual({ solved, fallback, givenCells }, { solved: true, fallback: false, givenCells: [] });
  assertTransitionOpenings(game, previousLastRow);
  // La simulation part des cases importées déjà ouvertes, comme dans la partie.
  return assertSolvable(game, [], { x: firstSafe.x, y: 0 });
}

function assertTransitionOpenings(game, previousLastRow) {
  for (const [x, cell] of game.grid[0].entries()) {
    assert.equal(cell.isOpen, true, `case importée fermée en (${x}, 0)`);
    assert.equal(cell.isMine, previousLastRow[x].isMine);
    assert.equal(cell.flag, 0, `drapeau hérité en (${x}, 0)`);
    assert.equal(cell.scanned, null);
    assert.ok(!cell.given);
  }
  for (const row of game.grid.slice(1)) {
    for (const cell of row) {
      assert.equal(cell.isOpen, false, `case pré-ouverte en (${cell.x}, ${cell.y})`);
      assert.ok(!cell.given, `case donnée en (${cell.x}, ${cell.y})`);
      assert.equal(cell.flag, 0);
      assert.equal(cell.scanned, null);
    }
  }
}

for (const [difficulty, seedCount] of [['easy', 30], ['medium', 25], ['hard', 15]]) {
  const { rows, cols, mines } = presets[difficulty];
  for (let seed = 1; seed <= seedCount; seed++) {
    test(`No-Guess ${difficulty} résout le plateau de graine ${seed}`, () => {
      generateFirstBoard(new MinesweeperGame(rows, cols, mines, 'classic', 3, difficulty), seed);
    });
  }
}

for (const [difficulty, firstSeed, lastSeed] of [['easy', 1, 13], ['medium', 9, 20]]) {
  const { rows, cols, mines } = presets[difficulty];
  for (let seed = firstSeed; seed <= lastSeed; seed++) {
    test(`No-Guess Infini ${difficulty} résout la transition de graine ${seed}`, () => {
      const game = new MinesweeperGame(rows, cols, mines, 'infinite', 3, difficulty);
      const previousLastRow = prepareTransition(game, seed);
      transitionAndVerify(game, previousLastRow, { seed: 1000 + seed });
    });
  }
}

for (const difficulty of ['easy', 'medium']) {
  test(`No-Guess Infini ${difficulty} résout cinq transitions consécutives`, () => {
    const { rows, cols, mines } = presets[difficulty];
    const game = new MinesweeperGame(rows, cols, mines, 'infinite', 3, difficulty);
    let previousLastRow = prepareTransition(game, 26);
    for (let seed = 2001; seed <= 2005; seed++) {
      const result = transitionAndVerify(game, previousLastRow, { seed });
      previousLastRow = completeLevel(game, result);
    }
  });
}

test('No-Guess Infini ouvre toute la ligne importée depuis un plateau pré-calculé', () => {
  const { rows, cols, mines } = presets.easy;
  const game = new MinesweeperGame(rows, cols, mines, 'infinite', 3, 'easy');
  generateFirstBoard(game, 3);
  const previousLastRow = game.grid.at(-1);
  for (const cell of previousLastRow) {
    assert.equal(cell.isOpen, false);
  }

  transitionAndVerify(game, previousLastRow, { seed: 1003 });
});

test('No-Guess Infini relâche la couture après une tentative stricte bloquée', () => {
  const { rows, cols, mines } = presets.medium;
  const game = new MinesweeperGame(rows, cols, mines, 'infinite', 3, 'medium');
  const previousLastRow = prepareTransition(game, 1);
  const options = { seed: 1002, maxRepairs: 0 };
  const result = game.initializeNextLevel(previousLastRow, { ...options, maxAttempts: 1 });

  assert.deepEqual(result, { solved: false, fallback: true, givenCells: [], seed: options.seed });
  assert.equal(game.isGenerated, true);
  assertTransitionOpenings(game, previousLastRow);
  const previousCounts = previousLastRow.map(cell => cell.neighborCount);
  assert.deepEqual(game.grid[0].map(cell => cell.neighborCount), previousCounts);
  const { solved, ok } = simulateMinesweeper(game.grid, { initialOpen: [], totalMines: game.minesCount });
  assert.deepEqual({ solved, ok }, { solved: false, ok: true });

  transitionAndVerify(game, previousLastRow, { ...options, maxAttempts: 2 });
  assert.notDeepEqual(game.grid[0].map(cell => cell.neighborCount), previousCounts);
});

for (const difficulty of ['custom', 'hardcore']) {
  for (let seed = 1; seed <= 15; seed++) {
    test(`No-Guess ${difficulty} résout le plateau menteur de graine ${seed}`, () => {
      const { rows, cols, mines } = presets.medium;
      const game = new MinesweeperGame(rows, cols, mines, 'classic', 3, difficulty, 0, difficulty === 'custom', 15);
      generateFirstBoard(game, seed);

      const lyingCells = game.grid.flat().filter(cell => cell.lyingNumbers !== null);
      assert.ok(lyingCells.length > 0, 'le plateau doit contenir des chiffres menteurs');
      for (const cell of lyingCells) {
        assert.equal(cell.isMine, false);
        assert.equal(new Set(cell.lyingNumbers).size, 2);
        assert.ok(cell.lyingNumbers.includes(cell.neighborCount));
      }
    });
  }
}

test('No-Guess reproduit exactement la grille avec la graine 424242', () => {
  const { rows, cols, mines } = presets.medium;
  const firstGame = new MinesweeperGame(rows, cols, mines);
  const secondGame = new MinesweeperGame(rows, cols, mines);
  generateFirstBoard(firstGame, 424242);
  generateFirstBoard(secondGame, 424242);
  assert.deepEqual(firstGame.grid, secondGame.grid);
});

test('No-Guess Infini préserve les chiffres menteurs de la ligne importée (A3)', () => {
  const { rows, cols, mines } = presets.medium;
  const game = new MinesweeperGame(rows, cols, mines, 'infinite', 3, 'custom', 0, true, 15);
  const previousLastRow = prepareTransition(game, 1);
  const previousPairs = previousLastRow.map(cell => cell.lyingNumbers?.slice() ?? null);
  assert.ok(previousPairs.some(pair => pair !== null), 'la ligne source doit contenir un chiffre menteur');
  assert.ok(previousLastRow.some(cell => !cell.isMine && cell.neighborCount > 0 && cell.lyingNumbers === null));

  transitionAndVerify(game, previousLastRow, { seed: 1001 });

  assert.deepEqual(game.grid[0].map(cell => cell.lyingNumbers), previousPairs);
  assert.deepEqual(previousLastRow.map(cell => cell.lyingNumbers), previousPairs);
});

test('No-Guess Infini ignore drapeaux et ? hérités de la ligne source (C1)', () => {
  const { rows, cols, mines } = presets.medium;
  const game = new MinesweeperGame(rows, cols, mines, 'infinite', 3, 'medium');
  const previousLastRow = prepareTransition(game, 3);
  for (const [x, cell] of previousLastRow.entries()) {
    cell.flag = cell.isMine ? 1 : 2;
    cell.scanned = x % 2 ? 'safe' : null;
  }
  transitionAndVerify(game, previousLastRow, { seed: 1003 });
});

test('No-Guess Infini + chiffres menteurs : jamais de case donnée ni ouverte hors ligne 0', () => {
  const { rows, cols, mines } = presets.medium;
  for (const seed of [1, 2, 3]) {
    const game = new MinesweeperGame(rows, cols, mines, 'infinite', 3, 'hardcore');
    const previousLastRow = prepareTransition(game, seed);
    // Échec forcé : un seul essai sans réparation, couture déjà relâchée comprise.
    const result = game.initializeNextLevel(previousLastRow, { seed, maxAttempts: 1, maxRepairs: 0 });
    assert.deepEqual(result.givenCells, []);
    assertTransitionOpenings(game, previousLastRow);
  }
});

test.after(() => {
  const elapsed = performance.now() - startedAt;
  assert.ok(elapsed < 15_000, `la suite No-Guess a pris ${Math.round(elapsed)} ms (limite : 15 000 ms)`);
});
