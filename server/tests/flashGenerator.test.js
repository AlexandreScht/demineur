'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { generateFlashMinesweeper, generateFlashHexcells } = require('../flash/flashGenerator');
const { simulateMinesweeper } = require('../minesweeperSolver');
const { buildConstraints, solveFully } = require('../hexSolver');
const { buildLineSegments, getNeighbors } = require('../hex/geometry');

const MIN_RATIO = 0.30;
const MAX_RATIO = 0.65;

const minesweeperPresets = {
  easy: { rows: 10, cols: 10, minesCount: 15 },
  medium: { rows: 16, cols: 16, minesCount: 50 },
  hard: { rows: 16, cols: 30, minesCount: 110 },
};

const hexPresets = {
  easy: { cols: 11, rows: 9, mineDensity: 0.18 },
  medium: { cols: 15, rows: 12, mineDensity: 0.22 },
  hard: { cols: 19, rows: 16, mineDensity: 0.27 },
};

function assertRevealedRatio(actual, revealedSafe, totalSafe) {
  const ratio = revealedSafe / totalSafe;
  assert.ok(ratio >= MIN_RATIO && ratio <= MAX_RATIO, `Ratio hors limites : ${ratio}`);
  assert.equal(actual, ratio);
}

function assertMixedQuadrants(safeCells, cols, rows, position, isRevealed) {
  const quadrants = Array.from({ length: 4 }, () => new Set());
  for (const cell of safeCells) {
    const [col, row] = position(cell);
    const quadrant = (row < rows / 2 ? 0 : 2) + (col < cols / 2 ? 0 : 1);
    const revealed = isRevealed(cell);
    assert.equal(typeof revealed, 'boolean', `État de révélation en ${col},${row}`);
    quadrants[quadrant].add(revealed);
  }
  assert.ok(quadrants.filter(quadrant => quadrant.size === 2).length >= 2,
    'Au moins deux quadrants doivent mélanger cases sûres ouvertes et fermées');
}

function squareNeighbors(grid, x, y) {
  const neighbors = [];
  for (const dy of [-1, 0, 1]) {
    for (const dx of [-1, 0, 1]) {
      if (dx === 0 && dy === 0) continue;
      const neighbor = grid[y + dy]?.[x + dx];
      if (neighbor) neighbors.push(neighbor);
    }
  }
  return neighbors;
}

function squareComponents(grid, cells) {
  const unvisited = new Set(cells);
  const components = [];
  for (const start of unvisited) {
    unvisited.delete(start);
    const component = [start];
    for (const { x, y } of component) {
      for (const neighbor of squareNeighbors(grid, x, y)) {
        if (unvisited.delete(neighbor)) component.push(neighbor);
      }
    }
    components.push(component);
  }
  return components;
}

function assertMinesweeperBlueprint(blueprint, seed, expected) {
  const { grid, rows, cols, minesCount, revealedRatio } = blueprint;
  assert.deepStrictEqual({ rows, cols, minesCount }, expected);
  assert.equal(blueprint.seed, seed);
  assert.equal(blueprint.solvable, true);
  assert.ok(Array.isArray(grid));
  assert.equal(grid.length, rows);
  for (const row of grid) {
    assert.ok(Array.isArray(row));
    assert.equal(row.length, cols);
  }

  const cells = grid.flat();
  const mines = cells.filter(cell => cell.isMine);
  const safe = cells.filter(cell => !cell.isMine);
  const opened = safe.filter(cell => cell.isOpen === true);
  assert.equal(mines.length, minesCount);
  for (const mine of mines) {
    assert.equal(mine.isOpen, false, `Mine ouverte en ${mine.x},${mine.y}`);
  }
  assertRevealedRatio(revealedRatio, opened.length, safe.length);

  for (const cell of opened) {
    if (cell.neighborCount !== 0 || cell.lyingNumbers) continue;
    for (const neighbor of squareNeighbors(grid, cell.x, cell.y)) {
      assert.equal(neighbor.isMine, false, `Mine voisine du zéro en ${cell.x},${cell.y}`);
      assert.equal(neighbor.isOpen, true, `Voisine fermée du zéro en ${cell.x},${cell.y}`);
    }
  }

  assertMixedQuadrants(safe, cols, rows, cell => [cell.x, cell.y], cell => cell.isOpen);
  const openComponents = squareComponents(grid, opened);
  if (openComponents.length === 1) {
    const closed = safe.filter(cell => cell.isOpen === false);
    // Une zone fermée qui touche le bord ne compte pas comme un trou intérieur.
    const pockets = squareComponents(grid, closed).filter(component =>
      component.every(({ x, y }) => x > 0 && x < cols - 1 && y > 0 && y < rows - 1));
    assert.ok(pockets.length >= 2, 'Une seule zone ouverte doit laisser au moins deux poches fermées intérieures');
  }

  const sim = simulateMinesweeper(grid, { totalMines: minesCount });
  assert.equal(sim.ok, true, 'La simulation doit rester cohérente');
  assert.equal(sim.solved, true, `Cases non résolues : ${sim.stuckCount}`);
}

function assertHexcellsBlueprint(blueprint, seed, expected, orientation, distantIndices) {
  const { orient, grid, cols, rows, totalMines, settings, revealedRatio, lineHints } = blueprint;
  assert.deepStrictEqual({ cols, rows }, { cols: expected.cols, rows: expected.rows });
  assert.equal(orient, orientation);
  assert.equal(blueprint.seed, seed);
  assert.equal(blueprint.solvable, true);
  assert.equal(settings.orientation, orientation);
  assert.equal(settings.cols, cols);
  assert.equal(settings.rows, rows);
  assert.equal(settings.mineDensity, expected.mineDensity);
  assert.equal(settings.distantIndices, distantIndices);
  assert.equal(settings.noGuess, true);
  assert.equal(settings.showLineHints, true);
  assert.ok(Array.isArray(grid));
  assert.equal(grid.length, cols);
  for (const col of grid) {
    assert.ok(Array.isArray(col));
    assert.equal(col.length, rows);
  }

  const cells = grid.flat();
  const active = cells.filter(cell => cell.active);
  const safe = active.filter(cell => !cell.isMine);
  const revealed = cells.filter(cell => cell.revealed === true);
  assert.equal(totalMines, active.filter(cell => cell.isMine).length);
  assert.equal(totalMines, Math.round(active.length * expected.mineDensity));
  for (const cell of revealed) {
    assert.equal(cell.active, true, `Cellule inactive révélée en ${cell.col},${cell.row}`);
    assert.equal(cell.isMine, false, `Mine révélée en ${cell.col},${cell.row}`);
    assert.equal(cell.isGiven, false, `Cellule donnée en ${cell.col},${cell.row}`);
  }
  assertRevealedRatio(revealedRatio, revealed.length, safe.length);

  const distant = cells.filter(cell => cell.isDistant === true);
  assert.equal(distant.length > 0, distantIndices, 'Présence des indices distants');
  for (const cell of distant) {
    assert.equal(cell.revealed, true, `Indice distant fermé en ${cell.col},${cell.row}`);
  }
  for (const { col, row, adjacentMines, isDistant } of revealed) {
    if (adjacentMines !== 0 || isDistant) continue;
    for (const [c, r] of getNeighbors(orient, col, row, cols, rows)) {
      const neighbor = grid[c][r];
      if (!neighbor.active) continue;
      assert.equal(neighbor.isMine, false, `Mine voisine du zéro en ${col},${row}`);
      assert.equal(neighbor.revealed, true, `Voisine fermée du zéro en ${col},${row}`);
    }
  }

  assertMixedQuadrants(safe, cols, rows, cell => [cell.col, cell.row], cell => cell.revealed);
  const flat = orient === 'flat';
  const lines = flat ? grid : Array.from({ length: rows }, (_, row) => grid.map(col => col[row]));
  assert.deepStrictEqual(lineHints, lines.map((line, index) => ({
    axis: flat ? 'col' : 'row',
    index,
    segments: buildLineSegments(line),
  })));

  const initialStates = Object.fromEntries(revealed.map(({ col, row }) => [`${col},${row}`, 'safe']));
  const constraints = buildConstraints(orient, grid, cols, rows, settings, totalMines);
  const { ok, states } = solveFully(initialStates, constraints);
  assert.equal(ok, true, 'Le solveur doit rester cohérent');
  for (const { col, row } of safe) {
    assert.equal(states[`${col},${row}`], 'safe', `Cellule sûre non déduite en ${col},${row}`);
  }
}

for (const [difficulty, expected] of Object.entries(minesweeperPresets)) {
  for (let index = 1; index <= 8; index++) {
    const seed = `flash-mines-${difficulty}-${index}`;
    test(`Démineur Flash ${difficulty}, graine ${seed}`, () => {
      const blueprint = generateFlashMinesweeper({ difficulty }, seed);
      assertMinesweeperBlueprint(blueprint, seed, expected);
    });
  }
}

for (const [difficulty, expected] of Object.entries(hexPresets)) {
  for (const orientation of ['pointy', 'flat']) {
    for (let index = 1; index <= 4; index++) {
      const seed = `flash-hex-${difficulty}-${orientation}-${index}`;
      const distantIndices = index % 2 === 1;
      test(`Hexcells Flash ${difficulty} ${orientation}, graine ${seed}`, () => {
        const blueprint = generateFlashHexcells({ difficulty, orientation, distantIndices }, seed);
        assertHexcellsBlueprint(blueprint, seed, expected, orientation, distantIndices);
      });
    }
  }
}

test('Démineur Flash reproduit le blueprint et varie le plateau selon la graine', () => {
  const options = { difficulty: 'medium' };
  const first = generateFlashMinesweeper(options, 'versus-1');
  assert.deepStrictEqual(generateFlashMinesweeper(options, 'versus-1'), first);
  const second = generateFlashMinesweeper(options, 'versus-2');
  assert.notDeepStrictEqual(second.grid, first.grid);
});

test('Hexcells Flash reproduit exactement le blueprint à graine identique', () => {
  const options = { difficulty: 'medium', orientation: 'flat', distantIndices: true };
  assert.deepStrictEqual(
    generateFlashHexcells(options, 'versus-hex'),
    generateFlashHexcells(options, 'versus-hex'),
  );
});

test('Démineur Flash borne les ratios cibles 0,05 et 0,95', () => {
  const seed = 'flash-zero-2';
  const generate = targetRatio => generateFlashMinesweeper({ difficulty: 'easy', targetRatio }, seed);
  const low = generate(0.05);
  const high = generate(0.95);
  assertMinesweeperBlueprint(low, seed, minesweeperPresets.easy);
  assertMinesweeperBlueprint(high, seed, minesweeperPresets.easy);
  assert.deepStrictEqual(low, generate(MIN_RATIO));
  assert.deepStrictEqual(high, generate(MAX_RATIO));
  assert.ok(low.revealedRatio <= 0.35, 'Le ratio bas doit rester proche de 0,30');
  assert.ok(high.revealedRatio > low.revealedRatio);
  assert.ok(high.grid.flat().some(cell => cell.isOpen && cell.neighborCount === 0 && !cell.lyingNumbers),
    'Le plateau haut doit exercer la vérification des voisins d’un zéro ouvert');
});

test('Hexcells Flash borne les ratios cibles 0,10 et 0,90', () => {
  const seed = 'flash-zero-2';
  const options = { difficulty: 'medium', orientation: 'flat', distantIndices: true };
  const generate = targetRatio => generateFlashHexcells({ ...options, targetRatio }, seed);
  const low = generate(0.10);
  const high = generate(0.90);
  assertHexcellsBlueprint(low, seed, hexPresets.medium, options.orientation, options.distantIndices);
  assertHexcellsBlueprint(high, seed, hexPresets.medium, options.orientation, options.distantIndices);
  assert.deepStrictEqual(low, generate(MIN_RATIO));
  assert.deepStrictEqual(high, generate(MAX_RATIO));
  assert.ok(high.revealedRatio > low.revealedRatio);
  assert.ok(high.grid.flat().some(cell => cell.revealed && cell.adjacentMines === 0 && !cell.isDistant),
    'Le plateau haut doit exercer la vérification des voisins d’un zéro révélé');
});

test('Démineur Flash reste résoluble avec des chiffres menteurs pré-révélés', () => {
  const seed = 'flash-lying';
  const blueprint = generateFlashMinesweeper({ difficulty: 'easy', allowLying: true, lyingChance: 25 }, seed);
  assert.ok(blueprint.grid.flat().some(cell =>
    cell.isOpen === true && !cell.isMine && Array.isArray(cell.lyingNumbers) && cell.lyingNumbers.length === 2),
    'Au moins un chiffre menteur doit être visible au départ');
  assertMinesweeperBlueprint(blueprint, seed, minesweeperPresets.easy);
});
