const test = require('node:test');
const assert = require('node:assert/strict');
const MinesweeperGame = require('../gameLogic');
const { toGridView } = require('../views');

function createEmptyGame(rows, cols, minesCount) {
  const game = new MinesweeperGame(rows, cols, minesCount);
  game.initializeEmptyGrid();
  return game;
}

test('initializeEmptyGrid crée une grille fermée sans mines aux dimensions demandées', () => {
  const game = createEmptyGame(3, 5, 4);

  assert.equal(game.isGenerated, false);
  assert.equal(game.grid.length, 3);
  for (const [y, row] of game.grid.entries()) {
    assert.equal(row.length, 5);
    for (const [x, cell] of row.entries()) {
      assert.deepEqual(cell, {
        x, y, isMine: false, isOpen: false, flag: 0,
        scanned: null, neighborCount: 0, lyingNumbers: null,
      });
    }
  }
});

test('le premier clic génère les mines et ouvre des cases sûres', () => {
  const mineBudget = 8;
  for (const [x, y] of [[0, 0], [0, 5], [6, 5]]) {
    const game = createEmptyGame(10, 12, mineBudget);

    const { hitMine, changes } = game.processClick(x, y);
    const clickedCell = game.grid[y][x];
    const mines = game.grid.flat().filter(cell => cell.isMine);

    assert.equal(game.isGenerated, true);
    assert.equal(hitMine, false);
    assert.equal(clickedCell.isMine, false);
    assert.equal(clickedCell.isOpen, true);
    assert.ok(changes.includes(clickedCell));
    assert.ok(changes.length > 1);
    for (const cell of changes) {
      assert.equal(cell.isOpen, true);
      assert.equal(cell.isMine, false);
    }
    assert.ok(mines.length >= mineBudget);
    assert.equal(mines.length, game.minesCount);
  }
});

test('toggleFlag fait passer le drapeau de 0 à 1, puis à 2 et à 0', () => {
  const game = createEmptyGame(1, 1, 0);
  const cell = game.grid[0][0];

  assert.equal(cell.flag, 0);
  for (const flag of [1, 2, 0]) {
    assert.strictEqual(game.toggleFlag(0, 0), cell);
    assert.equal(cell.flag, flag);
  }
});

test('toggleFlag avec une marque explicite la pose telle quelle et refuse une valeur invalide', () => {
  const game = createEmptyGame(1, 1, 0);
  const cell = game.grid[0][0];

  for (const mark of [2, 2, 1, 0, 0]) {
    assert.strictEqual(game.toggleFlag(0, 0, mark), cell);
    assert.equal(cell.flag, mark);
  }
  cell.flag = 1;
  for (const mark of [3, -1, 1.5, '2', null, true, {}, NaN]) {
    assert.equal(game.toggleFlag(0, 0, mark), null);
    assert.equal(cell.flag, 1);
  }
});

test('toggleFlag refuse une case ouverte', () => {
  const game = createEmptyGame(1, 1, 0);
  const cell = game.grid[0][0];
  cell.isOpen = true;

  assert.equal(game.toggleFlag(0, 0), null);
  assert.equal(game.toggleFlag(0, 0, 1), null);
  assert.equal(cell.flag, 0);
});

test('scanCell identifie une mine et une case sûre, puis décompte chaque scan', () => {
  const game = createEmptyGame(1, 2, 1);
  const [mine, safe] = game.grid[0];
  mine.isMine = true;

  const initialScans = game.scansAvailable;
  const mineScan = game.scanCell(0, 0);
  assert.strictEqual(mineScan.cell, mine);
  assert.equal(mineScan.cell.scanned, 'mine');
  assert.equal(mineScan.scansAvailable, initialScans - 1);
  assert.equal(game.scansAvailable, initialScans - 1);

  const safeScan = game.scanCell(1, 0);
  assert.strictEqual(safeScan.cell, safe);
  assert.equal(safeScan.cell.scanned, 'safe');
  assert.equal(safeScan.scansAvailable, initialScans - 2);
  assert.equal(game.scansAvailable, initialScans - 2);
});

test('scanCell refuse une case ouverte ou déjà scannée sans décompter de scan', () => {
  const game = createEmptyGame(1, 2, 0);
  const [open, scanned] = game.grid[0];
  open.isOpen = true;
  scanned.scanned = 'safe';
  const initialScans = game.scansAvailable;

  assert.equal(game.scanCell(0, 0), null);
  assert.equal(game.scansAvailable, initialScans);
  assert.equal(open.scanned, null);

  assert.equal(game.scanCell(1, 0), null);
  assert.equal(game.scansAvailable, initialScans);
  assert.equal(scanned.scanned, 'safe');
});

test('scanCell refuse une case fermée non scannée quand le quota est épuisé', () => {
  const game = createEmptyGame(1, 1, 0);
  game.scansAvailable = 0;

  assert.equal(game.scanCell(0, 0), null);
  assert.equal(game.scansAvailable, 0);
  assert.equal(game.grid[0][0].scanned, null);
});

test('checkWin exige que toutes les cases sûres soient ouvertes', () => {
  const game = createEmptyGame(1, 3, 1);
  const [mine, firstSafe, lastSafe] = game.grid[0];
  mine.isMine = true;
  firstSafe.isOpen = true;

  assert.equal(game.checkWin(), false);
  lastSafe.isOpen = true;
  assert.equal(game.checkWin(), true);
});

test('initializeNextLevel importe la dernière ligne sans recharger les scanners', () => {
  const game = createEmptyGame(3, 3, 2);
  const previousGrid = game.grid;
  const lastRow = previousGrid[2];
  Object.assign(lastRow[0], { isOpen: true, neighborCount: 1 });
  Object.assign(lastRow[1], { isMine: true, flag: 1 });
  Object.assign(lastRow[2], { flag: 2, neighborCount: 1 });
  game.minesCount = 4;
  game.isGenerated = true;
  game.scansAvailable = 1;

  game.initializeNextLevel(lastRow, { seed: 1 });

  assert.notStrictEqual(game.grid, previousGrid);
  assert.equal(game.isGenerated, true);
  assert.equal(game.scansAvailable, 1);
  const [firstSafe, mine, lastSafe] = game.grid[0];
  assert.deepEqual([firstSafe.x, firstSafe.y, firstSafe.isMine, firstSafe.isOpen, firstSafe.flag,
    firstSafe.neighborCount], [0, 0, false, true, 0, 1]);
  assert.deepEqual([mine.x, mine.y, mine.isMine, mine.isOpen, mine.flag], [1, 0, true, true, 0]);
  assert.deepEqual([lastSafe.x, lastSafe.y, lastSafe.isMine, lastSafe.isOpen, lastSafe.flag,
    lastSafe.neighborCount], [2, 0, false, true, 0, 1]);
  assert.equal(game.grid.slice(1).flat().filter(cell => cell.isMine).length, 2);
  assert.equal(game.minesCount, 3);
});

test('initializeNextLevel révèle toute la ligne 0 importée depuis des cases fermées', () => {
  const game = new MinesweeperGame(3, 3, 1, 'infinite');
  game.initializeEmptyGrid();
  const previousLastRow = game.grid[2];
  Object.assign(previousLastRow[0], { flag: 1, neighborCount: 1 });
  Object.assign(previousLastRow[1], { isMine: true, flag: 1 });
  Object.assign(previousLastRow[2], { flag: 2, neighborCount: 1, lyingNumbers: [1, 2] });

  game.initializeNextLevel(previousLastRow, { seed: 1, noGuess: false });

  for (const cell of game.grid[0]) {
    assert.equal(cell.isOpen, true, `case fermée en (${cell.x}, 0)`);
    assert.equal(cell.flag, 0, `marquage hérité en (${cell.x}, 0)`);
  }
  const [numberedView, mineView, lyingView] = toGridView(game)[0];
  assert.equal(numberedView.neighborCount, 1);
  assert.equal(mineView.isMine, true);
  assert.deepEqual(lyingView.lyingNumbers, [1, 2]);

  for (const cell of game.grid.slice(1).flat()) {
    assert.equal(cell.isOpen, false, `case pré-ouverte en (${cell.x}, ${cell.y})`);
  }
});
