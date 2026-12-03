const test = require('node:test');
const assert = require('node:assert/strict');
const {
  getNeighbors, getNeighborsCyclic, checkAdjacentConsecutive, withinRadius,
  buildLineSegments, formatLineHint,
} = require('../hex/geometry');
const {
  generateShape, applySymmetry, keepLargestComponent, buildEmptyGrid, decorateAdjacency, flood,
} = require('../hex/shape');
const { buildConstraints, solveFully, findHint, isSolvableNoGuess } = require('../hexSolver');
const { HexcellsGame, createRng } = require('../hexGameLogic');

function createGrid(cols, rows) {
  const shape = Array.from({ length: cols }, () => Array(rows).fill(true));
  return buildEmptyGrid(cols, rows, shape);
}

function createGame(options = {}) {
  return new HexcellsGame({ preset: 'easy', seed: 'cycle-hexcells', ...options }).initializeEmptyBoard();
}

function firstClick(game) {
  const col = Math.floor(game.cols / 2);
  const row = Math.floor(game.rows / 2);
  const cell = game.grid[col][row].active
    ? game.grid[col][row]
    : game.grid.flat().find(candidate => candidate.active);
  return game.reveal(cell.col, cell.row);
}

function revealSafeCells(game) {
  let result;
  for (const { col, row, active, isMine } of game.grid.flat()) {
    if (active && !isMine && !game.grid[col][row].revealed) {
      result = game.reveal(col, row);
    }
  }
  return result;
}

function assertValidHint(grid, hint) {
  assert.ok(hint);
  assert.ok(hint.action === 'reveal' || hint.action === 'flag');
  const cell = grid[hint.col][hint.row];
  assert.equal(cell.active, true);
  assert.equal(cell.revealed, false);
  assert.equal(cell.isMine, hint.action === 'flag');
}

const neighborCases = [
  {
    orient: 'pointy', label: 'centre, ligne paire', col: 2, row: 2,
    neighbors: [[1, 2], [3, 2], [1, 1], [2, 1], [1, 3], [2, 3]],
    cyclic: [[2, 1], [3, 2], [2, 3], [1, 3], [1, 2], [1, 1]],
  },
  {
    orient: 'pointy', label: 'centre, ligne impaire', col: 2, row: 3,
    neighbors: [[1, 3], [3, 3], [2, 2], [3, 2], [2, 4], [3, 4]],
    cyclic: [[3, 2], [3, 3], [3, 4], [2, 4], [1, 3], [2, 2]],
  },
  {
    orient: 'pointy', label: 'bord gauche, ligne paire', col: 0, row: 2,
    neighbors: [[1, 2], [0, 1], [0, 3]],
    cyclic: [[0, 1], [1, 2], [0, 3], null, null, null],
  },
  {
    orient: 'pointy', label: 'bord droit, ligne impaire', col: 5, row: 3,
    neighbors: [[4, 3], [5, 2], [5, 4]],
    cyclic: [null, null, null, [5, 4], [4, 3], [5, 2]],
  },
  {
    orient: 'pointy', label: 'coin supérieur gauche', col: 0, row: 0,
    neighbors: [[1, 0], [0, 1]],
    cyclic: [null, [1, 0], [0, 1], null, null, null],
  },
  {
    orient: 'pointy', label: 'coin supérieur droit', col: 5, row: 0,
    neighbors: [[4, 0], [4, 1], [5, 1]],
    cyclic: [null, null, [5, 1], [4, 1], [4, 0], null],
  },
  {
    orient: 'pointy', label: 'coin inférieur gauche', col: 0, row: 5,
    neighbors: [[1, 5], [0, 4], [1, 4]],
    cyclic: [[1, 4], [1, 5], null, null, null, [0, 4]],
  },
  {
    orient: 'pointy', label: 'coin inférieur droit', col: 5, row: 5,
    neighbors: [[4, 5], [5, 4]],
    cyclic: [null, null, null, null, [4, 5], [5, 4]],
  },
  {
    orient: 'flat', label: 'centre, colonne paire', col: 2, row: 2,
    neighbors: [[1, 1], [3, 1], [2, 1], [2, 3], [1, 2], [3, 2]],
    cyclic: [[2, 1], [3, 1], [3, 2], [2, 3], [1, 2], [1, 1]],
  },
  {
    orient: 'flat', label: 'centre, colonne impaire', col: 3, row: 2,
    neighbors: [[2, 2], [4, 2], [3, 1], [3, 3], [2, 3], [4, 3]],
    cyclic: [[3, 1], [4, 2], [4, 3], [3, 3], [2, 3], [2, 2]],
  },
  {
    orient: 'flat', label: 'bord supérieur, colonne paire', col: 2, row: 0,
    neighbors: [[2, 1], [1, 0], [3, 0]],
    cyclic: [null, null, [3, 0], [2, 1], [1, 0], null],
  },
  {
    orient: 'flat', label: 'bord inférieur, colonne impaire', col: 3, row: 5,
    neighbors: [[2, 5], [4, 5], [3, 4]],
    cyclic: [[3, 4], [4, 5], null, null, null, [2, 5]],
  },
  {
    orient: 'flat', label: 'coin supérieur gauche', col: 0, row: 0,
    neighbors: [[0, 1], [1, 0]],
    cyclic: [null, null, [1, 0], [0, 1], null, null],
  },
  {
    orient: 'flat', label: 'coin supérieur droit', col: 5, row: 0,
    neighbors: [[4, 0], [5, 1], [4, 1]],
    cyclic: [null, null, null, [5, 1], [4, 1], [4, 0]],
  },
  {
    orient: 'flat', label: 'coin inférieur gauche', col: 0, row: 5,
    neighbors: [[1, 4], [0, 4], [1, 5]],
    cyclic: [[0, 4], [1, 4], [1, 5], null, null, null],
  },
  {
    orient: 'flat', label: 'coin inférieur droit', col: 5, row: 5,
    neighbors: [[4, 5], [5, 4]],
    cyclic: [[5, 4], null, null, null, null, [4, 5]],
  },
];

for (const { orient, label, col, row, neighbors, cyclic } of neighborCases) {
  test(`voisinage ${orient} (${label})`, () => {
    const actual = getNeighbors(orient, col, row, 6, 6);
    assert.deepEqual(new Set(actual.map(String)), new Set(neighbors.map(String)));
    assert.equal(actual.length, neighbors.length);
    assert.deepEqual(getNeighborsCyclic(orient, col, row, 6, 6), cyclic);
  });
}

const consecutiveCases = [
  { label: 'aucune mine', mines: [], expected: true },
  { label: 'une mine', mines: [2], expected: true },
  { label: 'six mines', mines: [0, 1, 2, 3, 4, 5], expected: true },
  { label: 'deux mines adjacentes', mines: [2, 3], expected: true },
  { label: 'deux mines séparées', mines: [1, 3], expected: false },
  { label: 'mines aux extrémités du cycle', mines: [5, 0], expected: true },
  { label: 'un trou entre deux mines', mines: [1, 3], holes: [2], expected: true },
  { label: 'une mine inactive entre deux cases sûres', mines: [0, 3], holes: [3], expected: true },
];

for (const orient of ['pointy', 'flat']) {
  for (const { label, mines, holes = [], expected } of consecutiveCases) {
    test(`checkAdjacentConsecutive en ${orient} avec ${label}`, () => {
      const grid = createGrid(5, 5);
      const neighbors = getNeighborsCyclic(orient, 2, 2, 5, 5);
      for (const index of mines) {
        const [col, row] = neighbors[index];
        grid[col][row].isMine = true;
      }
      for (const index of holes) {
        const [col, row] = neighbors[index];
        grid[col][row].active = false;
      }

      assert.equal(checkAdjacentConsecutive(orient, 2, 2, 5, 5, grid), expected);
    });
  }

  test(`withinRadius en ${orient} couvre les rayons 1 et 2 au centre et au bord`, () => {
    for (const [col, row] of [[3, 3], [0, 0]]) {
      const neighbors = getNeighbors(orient, col, row, 7, 7);
      const radiusOne = withinRadius(orient, col, row, 7, 7, 1);
      const radiusTwo = withinRadius(orient, col, row, 7, 7, 2);
      const positions = new Set(radiusTwo.map(String));

      assert.deepEqual(new Set(radiusOne.map(String)), new Set(neighbors.map(String)));
      assert.equal(radiusOne.length, neighbors.length);
      assert.equal(radiusTwo.length, positions.size);
      assert.equal(positions.has(String([col, row])), false);
      assert.ok(radiusTwo.every(([c, r]) => c >= 0 && c < 7 && r >= 0 && r < 7));
      assert.ok(neighbors.every(position => positions.has(String(position))));

      if (col === 0) {
        const corner = [[1, 0], [0, 1], [2, 0], [1, 1], [0, 2], [1, 2]];
        const expected = orient === 'pointy' ? corner : corner.map(([c, r]) => [r, c]);
        assert.deepEqual(positions, new Set(expected.map(String)));
      } else {
        assert.equal(radiusTwo.length, 18);
      }
    }
  });
}

test('buildLineSegments décrit une ligne continue contenant des mines séparées', () => {
  const grid = createGrid(1, 5);
  grid[0][1].isMine = true;
  grid[0][3].isMine = true;

  assert.deepEqual(buildLineSegments(grid[0]), [
    { startIdx: 0, length: 5, mineCount: 2, consecutive: false },
  ]);
});

test('buildLineSegments conserve les indices et décompte les mines de chaque segment actif', () => {
  const grid = createGrid(1, 10);
  const line = grid[0];
  for (const index of [0, 4, 5, 7, 9]) line[index].active = false;
  for (const index of [1, 2, 4, 6]) line[index].isMine = true;

  assert.deepEqual(buildLineSegments(line), [
    { startIdx: 1, length: 3, mineCount: 2, consecutive: true },
    { startIdx: 6, length: 1, mineCount: 1, consecutive: true },
    { startIdx: 8, length: 1, mineCount: 0, consecutive: true },
  ]);
});

test('formatLineHint choisit le format selon le nombre et la consécutivité', () => {
  assert.equal(formatLineHint(0, true, true), '0');
  assert.equal(formatLineHint(1, false, true), '1');
  assert.equal(formatLineHint(3, true, false), '3');
  assert.equal(formatLineHint(3, false, false), '3');
  assert.equal(formatLineHint(3, true, true), '{3}');
  assert.equal(formatLineHint(3, false, true), '-3-');
});

test('generateShape reproduit les trous avec deux PRNG initialisés à la même graine', () => {
  const args = ['pointy', 11, 9, 0.2, 'none'];
  const first = generateShape(...args, createRng('forme'));
  const second = generateShape(...args, createRng('forme'));
  const different = generateShape(...args, createRng('autre-forme'));

  assert.deepEqual(first, second);
  assert.notDeepEqual(first, different);
  assert.ok(first.flat().includes(false));
  assert.ok(first.flat().includes(true));
});

test('applySymmetry reflète les trous selon les modes none, horizontal et radial', () => {
  const active = [[true, false, true], [false, true, true], [true, true, true], [true, true, true]];
  const original = active.map(column => column.slice());
  const horizontal = active.map(column => column.slice());
  horizontal[3][1] = false;
  const radial = active.map(column => column.slice());
  radial[3][1] = false;

  horizontal[2][0] = false;
  radial[2][2] = false;

  assert.deepEqual(applySymmetry(active, 4, 3, 'none'), original);
  assert.deepEqual(applySymmetry(active, 4, 3, 'horizontal'), horizontal);
  assert.deepEqual(applySymmetry(active, 4, 3, 'radial'), radial);
  assert.deepEqual(active, original);
});

test('keepLargestComponent conserve la plus grande composante même si elle est parcourue en dernier', () => {
  const active = Array.from({ length: 7 }, () => Array(4).fill(false));
  const largest = [[4, 2], [5, 1], [5, 2], [6, 2]];
  const expected = active.map(column => column.slice());
  for (const [col, row] of largest) expected[col][row] = true;
  for (const [col, row] of [[0, 0], [0, 1], ...largest]) active[col][row] = true;

  assert.deepEqual(keepLargestComponent('pointy', active, 7, 4), expected);
});

test('flood propage les zéros et révèle la frontière numérotée sans la franchir', () => {
  const grid = createGrid(6, 1);
  grid[4][0].isMine = true;
  decorateAdjacency('pointy', grid, 6, 1);

  const result = flood('pointy', grid, 0, 0, 6, 1);

  assert.deepEqual(result.flat().map(cell => cell.revealed), [true, true, true, true, false, false]);
  assert.ok(grid.flat().every(cell => !cell.revealed));
});

for (const [label, barrier] of [
  ['un trou', { active: false }],
  ['un drapeau', { flagged: true }],
  ['une mine', { isMine: true }],
  ['une cellule distante', { isDistant: true, distantMines: 0 }],
]) {
  test(`flood ne propage pas la révélation au-delà de ${label}`, () => {
    const grid = createGrid(5, 1);
    // Le corridor force le passage par cette cellule, avec tous les compteurs d’adjacence à zéro.
    Object.assign(grid[2][0], barrier);

    const result = flood('pointy', grid, 0, 0, 5, 1);

    assert.deepEqual(result.flat().map(cell => cell.revealed),
      [true, true, barrier.isDistant === true, false, false]);
  });
}

test('flood révèle un point de départ distant avec un compteur nul sans ouvrir ses voisins', () => {
  const grid = createGrid(3, 1);
  grid[1][0].isDistant = true;

  assert.deepEqual(flood('pointy', grid, 1, 0, 3, 1).flat().map(cell => cell.revealed),
    [false, true, false]);
});

for (const orient of ['pointy', 'flat']) {
  test(`buildConstraints en ${orient} inclut les voisins actifs, le rayon 2 et les segments optionnels`, () => {
    const [cols, rows] = orient === 'pointy' ? [6, 1] : [1, 6];
    const grid = createGrid(cols, rows);
    const line = orient === 'pointy' ? grid.flat() : grid[0];
    const keys = line.map(({ col, row }) => `${col},${row}`);
    line[1].active = false;
    line[2].isMine = true;
    line[4].active = false;
    line[5].isMine = true;
    line[0].isDistant = true;
    line[0].distantMines = 1;
    decorateAdjacency(orient, grid, cols, rows);

    const local = [
      { ownerKey: keys[0], cells: [keys[2]], mines: 1 },
      { ownerKey: keys[3], cells: [keys[2]], mines: 1 },
    ];
    const segments = [
      { cells: [keys[0]], mines: 0 },
      { cells: [keys[2], keys[3]], mines: 1 },
      { cells: [keys[5]], mines: 1 },
    ];
    const global = { cells: [keys[0], keys[2], keys[3], keys[5]], mines: 2 };

    assert.deepEqual(buildConstraints(orient, grid, cols, rows, { showLineHints: true }, 2),
      [...local, ...segments, global]);
    assert.deepEqual(buildConstraints(orient, grid, cols, rows, { showLineHints: false }, 2),
      [...local, global]);
  });
}

test('solveFully déduit les cases sûres et les mines par saturation des contraintes', () => {
  const initial = { a: 'mine', b: 'unknown', c: 'unknown', d: 'unknown' };
  const constraints = [
    { cells: ['a', 'b'], mines: 1 },
    { cells: ['b', 'c', 'd'], mines: 2 },
  ];

  assert.deepEqual(solveFully(initial, constraints), {
    ok: true, states: { a: 'mine', b: 'safe', c: 'mine', d: 'mine' },
  });
});

test('solveFully utilise les différences de sous-ensembles', () => {
  const initial = { a: 'unknown', b: 'unknown', c: 'unknown', d: 'unknown' };
  const constraints = [
    { cells: ['a', 'b'], mines: 1 },
    { cells: ['a', 'b', 'c'], mines: 1 },
    { cells: ['a', 'b', 'd'], mines: 2 },
  ];

  assert.deepEqual(solveFully(initial, constraints), {
    ok: true, states: { a: 'unknown', b: 'unknown', c: 'safe', d: 'mine' },
  });
});

test('solveFully déduit les différences de deux contraintes qui se recouvrent', () => {
  const initial = { a: 'unknown', b: 'unknown', c: 'unknown', d: 'unknown' };
  const constraints = [
    { cells: ['a', 'b', 'c'], mines: 1 },
    { cells: ['b', 'c', 'd'], mines: 2 },
  ];

  assert.deepEqual(solveFully(initial, constraints), {
    ok: true, states: { a: 'safe', b: 'unknown', c: 'unknown', d: 'mine' },
  });
});

test('findHint reste fiable avec un faux drapeau et sait recommander de révéler cette case', () => {
  const grid = createGrid(4, 1);
  grid[0][0].revealed = true;
  grid[2][0].revealed = true;
  grid[3][0].isMine = true;
  decorateAdjacency('pointy', grid, 4, 1);
  const hint = () => findHint('pointy', grid, 4, 1, { showLineHints: false }, 1);

  assert.deepEqual(hint(), { col: 1, row: 0, action: 'reveal' });
  grid[1][0].flagged = true;
  assertValidHint(grid, hint());

  grid[3][0].flagged = true;
  assert.deepEqual(hint(), { col: 1, row: 0, action: 'reveal' });
});

for (const [preset, seeds] of [
  ['easy', [11, 37, 91]],
  ['medium', [12, 38]],
  ['hard', [13, 39]],
]) {
  for (const seed of seeds) {
    test(`le plateau ${preset} de graine ${seed} est résoluble sans deviner après le premier clic`, () => {
      const game = createGame({ preset, seed });

      assert.equal(firstClick(game).generated, true);
      assert.ok(game.totalMines > 0);
      assert.equal(isSolvableNoGuess(
        game.orient, game.grid, game.cols, game.rows, game.settings, game.totalMines,
      ), true);
    });
  }
}

test('la même graine et le même premier clic reproduisent exactement le plateau', () => {
  const options = { preset: 'medium', seed: 'plateau-reproductible' };
  const first = createGame(options);
  const second = createGame(options);
  const { col, row } = first.grid.flat().find(cell => cell.active);

  assert.equal(first.reveal(col, row).generated, true);
  assert.equal(second.reveal(col, row).generated, true);
  assert.equal(first.orient, second.orient);
  assert.equal(first.totalMines, second.totalMines);
  assert.deepEqual(first.grid, second.grid);
});

test('le premier clic protège la case et ses voisins et déclenche la propagation', () => {
  const game = createGame({
    settings: { noGuess: false, holeDensity: 0, orientation: 'pointy' },
  });
  const col = 5;
  const row = 4;
  assert.equal(game.isGenerated, false);

  const result = game.reveal(col, row);

  assert.equal(result.generated, true);
  assert.equal(result.hitMine, false);
  assert.equal(result.state, 'playing');
  assert.equal(game.isGenerated, true);
  assert.equal(game.state, 'playing');
  assert.equal(game.grid[col][row].adjacentMines, 0);
  for (const [c, r] of [[col, row], ...getNeighbors(game.orient, col, row, game.cols, game.rows)]) {
    const cell = game.grid[c][r];
    assert.equal(cell.isMine, false);
    assert.equal(cell.revealed, true);
    assert.ok(result.changes.includes(cell));
  }
  assert.ok(result.changes.every(cell => cell.active && cell.revealed && !cell.isMine));
});

test('toggleFlag fait défiler vide, drapeau, « ? » puis vide ; seul le drapeau compte dans minesLeft', () => {
  const game = createGame();
  firstClick(game);
  const cell = game.grid.flat().find(candidate => candidate.active && candidate.isMine);
  const { col, row } = cell;
  const minesLeft = game.minesLeft;

  assert.equal(cell.flagged, false);
  assert.equal(cell.questioned, false);
  for (const [flagged, questioned, left] of [
    [true, false, minesLeft - 1], [false, true, minesLeft], [false, false, minesLeft],
  ]) {
    assert.deepEqual(game.toggleFlag(col, row), { col, row, flagged, questioned, minesLeft: left });
    assert.equal(cell.flagged, flagged);
    assert.equal(cell.questioned, questioned);
    assert.equal(game.minesLeft, left);
  }
});

test('toggleFlag avec une marque explicite la pose telle quelle, même répétée', () => {
  const game = createGame();
  firstClick(game);
  const { col, row } = game.grid.flat().find(cell => cell.active && !cell.revealed);
  const cell = game.grid[col][row];
  const minesLeft = game.minesLeft;

  for (const mark of [2, 2, 1, 1, 0, 0, 2, 0]) {
    assert.ok(game.toggleFlag(col, row, mark));
    assert.equal(cell.flagged, mark === 1);
    assert.equal(cell.questioned, mark === 2);
    assert.equal(game.minesLeft, mark === 1 ? minesLeft - 1 : minesLeft);
  }
});

test('toggleFlag refuse une marque invalide sans toucher à la case', () => {
  const game = createGame();
  firstClick(game);
  const { col, row } = game.grid.flat().find(cell => cell.active && !cell.revealed);
  game.toggleFlag(col, row, 1);
  const cell = game.grid[col][row];

  for (const mark of [3, -1, 1.5, '2', null, true, {}, NaN]) {
    assert.equal(game.toggleFlag(col, row, mark), null);
    assert.equal(cell.flagged, true);
    assert.equal(cell.questioned, false);
  }
});

test('une case « ? » est protégée contre la révélation, mine ou non', () => {
  const game = createGame();
  firstClick(game);
  const mine = game.grid.flat().find(cell => cell.active && cell.isMine);
  const safe = game.grid.flat().find(cell => cell.active && !cell.isMine && !cell.revealed);

  for (const { col, row } of [mine, safe]) {
    game.toggleFlag(col, row, 2);
    assert.equal(game.reveal(col, row).ignored, true);
    assert.equal(game.grid[col][row].revealed, false);
  }
  assert.equal(game.mistakes, 0);

  game.toggleFlag(safe.col, safe.row, 0);
  assert.equal(game.reveal(safe.col, safe.row).ignored, undefined);
  assert.equal(game.grid[safe.col][safe.row].revealed, true);
});

test('la propagation n’ouvre pas une case « ? »', () => {
  const grid = createGrid(5, 1);
  decorateAdjacency('pointy', grid, 5, 1);
  grid[2][0].questioned = true;

  const next = flood('pointy', grid, 0, 0, 5, 1);

  assert.deepEqual(next.map(column => column[0].revealed), [true, true, false, false, false]);
});

test('les « ? » ne comptent ni comme drapeaux ni pour la victoire', () => {
  const game = createGame();
  firstClick(game);
  const minesLeft = game.minesLeft;
  for (const { col, row, active, isMine } of game.grid.flat()) {
    if (active && isMine) game.toggleFlag(col, row, 2);
  }
  const safe = game.grid.flat().find(cell => cell.active && !cell.isMine && !cell.revealed);
  const { col, row } = safe;
  game.toggleFlag(col, row, 2);
  assert.equal(game.minesLeft, minesLeft);

  revealSafeCells(game);
  assert.equal(game.state, 'playing');
  assert.equal(game.checkWin(), false);

  game.toggleFlag(col, row, 0);
  assert.equal(game.reveal(col, row).won, true);
});

test('findHint peut désigner une case « ? » comme une case non marquée', () => {
  const grid = createGrid(4, 1);
  grid[0][0].revealed = true;
  grid[2][0].revealed = true;
  grid[3][0].isMine = true;
  decorateAdjacency('pointy', grid, 4, 1);
  grid[1][0].questioned = true;

  assert.deepEqual(findHint('pointy', grid, 4, 1, { showLineHints: false }, 1),
    { col: 1, row: 0, action: 'reveal' });
});

test('toClientView n’expose questioned que sur les cases fermées marquées « ? »', () => {
  const game = createGame({ settings: { mistakesAllowed: 0 } });
  firstClick(game);
  const [first, second] = game.grid.flat().filter(cell => cell.active && cell.isMine);
  game.toggleFlag(first.col, first.row, 2);

  const closed = game.toClientView().grid[first.col][first.row];
  assert.deepEqual(closed, {
    col: first.col, row: first.row, active: true, revealed: false, flagged: false, questioned: true,
  });
  assert.equal(game.toClientView().grid.flat().filter(cell => 'questioned' in cell).length, 1);

  assert.equal(game.reveal(second.col, second.row).lost, true);
  assert.equal('questioned' in game.toClientView({ revealAll: true }).grid[first.col][first.row], false);
});

test('toggleFlag refuse les cellules révélées et inactives', () => {
  const game = createGame();
  firstClick(game);
  const minesLeft = game.minesLeft;
  const revealed = game.grid.flat().find(cell => cell.active && cell.revealed);
  const inactive = game.grid.flat().find(cell => !cell.active);

  for (const cell of [revealed, inactive]) {
    assert.ok(cell);
    for (const mark of [undefined, 0, 1, 2]) {
      assert.equal(game.toggleFlag(cell.col, cell.row, mark), null);
    }
    assert.equal(cell.flagged, false);
    assert.equal(cell.questioned, false);
    assert.equal(game.minesLeft, minesLeft);
  }
});

for (const mistakesAllowed of [2, -1]) {
  test(`révéler une mine la marque automatiquement avec une tolérance de ${mistakesAllowed}`, () => {
    const game = createGame({ settings: { mistakesAllowed } });
    firstClick(game);
    const mines = game.grid.flat().filter(cell => cell.active && cell.isMine);
    const attempts = mistakesAllowed === -1 ? mines.length : mistakesAllowed + 1;
    assert.ok(attempts >= 3);

    for (const [index, cell] of mines.slice(0, attempts).entries()) {
      const mistakes = index + 1;
      const lost = mistakesAllowed >= 0 && mistakes > mistakesAllowed;
      assert.equal(cell.revealed, false);
      const result = game.reveal(cell.col, cell.row);

      assert.equal(result.hitMine, true);
      assert.equal(result.mistake, true);
      assert.equal(result.mistakes, mistakes);
      assert.equal(game.mistakes, mistakes);
      assert.equal(cell.revealed, true);
      assert.equal(cell.flagged, true);
      assert.equal(cell.autoFlagged, true);
      assert.equal(game.minesLeft, mines.length - mistakes);
      assert.equal(result.lost, lost);
      assert.equal(result.state, lost ? 'lost' : 'playing');
      assert.equal(game.state, result.state);
      assert.equal(result.livesRemaining,
        mistakesAllowed === -1 ? Infinity : mistakesAllowed - mistakes + 1);
    }
  });
}

test('révéler toutes les cellules actives sûres déclenche la victoire', () => {
  const game = createGame();
  firstClick(game);
  assert.equal(game.state, 'playing');
  assert.equal(game.checkWin(), false);

  const result = revealSafeCells(game);

  assert.equal(result.won, true);
  assert.equal(result.state, 'won');
  assert.equal(game.state, 'won');
  assert.equal(game.checkWin(), true);
  assert.ok(game.grid.flat().every(cell => !cell.active || cell.isMine || cell.revealed));
  assert.ok(game.grid.flat().some(cell => cell.active && cell.isMine && !cell.revealed));
});

test('useHint fournit une action correcte et décompte le dernier indice disponible', () => {
  const game = createGame({ settings: { hintsCount: 1 } });
  firstClick(game);
  assert.equal(game.state, 'playing');
  assert.equal(game.hintsLeft, 1);

  const hint = game.useHint();

  assertValidHint(game.grid, hint);
  assert.deepEqual(hint, { col: hint.col, row: hint.row, action: hint.action, hintsLeft: 0 });
  assert.equal(game.hintsLeft, 0);
  assert.equal(game.useHint(), null);
  assert.equal(game.hintsLeft, 0);
});

for (const restoreTool of [true, false]) {
  test(`applyBoardRewards respecte restoreTool=${restoreTool} et le plafond des indices`, () => {
    const game = createGame({
      mode: 'infinite', settings: { hintsCount: 3 }, infiniteOptions: { restoreTool },
    });
    game.hintsLeft = 1;

    const expected = restoreTool ? [[1, 2], [1, 3], [0, 3]] : [[0, 1], [0, 1], [0, 1]];
    for (const [index, [hint, hintsLeft]] of expected.entries()) {
      const result = game.applyBoardRewards();

      assert.equal(result.boardsCleared, index + 1);
      assert.equal(result.rewards.hint, hint);
      assert.equal(result.hintsLeft, hintsLeft);
      assert.equal(game.hintsLeft, hintsLeft);
    }
  });
}

for (const restoreHeart of [true, false]) {
  test(`applyBoardRewards respecte restoreHeart=${restoreHeart}, la cadence et le minimum de zéro`, () => {
    const game = createGame({
      mode: 'infinite', infiniteOptions: { restoreHeart, heartEvery: 3 },
    });
    game.mistakes = 2;

    for (let board = 1; board <= 9; board++) {
      const result = game.applyBoardRewards();
      const heart = Number(restoreHeart && (board === 3 || board === 6));
      const mistakes = restoreHeart ? Math.max(0, 2 - Math.floor(board / 3)) : 2;

      assert.equal(result.boardsCleared, board);
      assert.equal(result.rewards.heart, heart);
      assert.equal(result.mistakes, mistakes);
      assert.equal(game.mistakes, mistakes);
    }
  });
}

test('initializeNextLevel applique les récompenses et prépare un nouveau plateau jouable', () => {
  const game = createGame({
    mode: 'infinite',
    infiniteOptions: { restoreTool: true, restoreHeart: true, heartEvery: 3 },
  });
  firstClick(game);
  game.level = 3;
  game.boardsCleared = 2;
  game.score = 2;
  game.streak = 1;
  game.mistakesAtLevelStart = game.mistakes = 2;
  game.hintsLeft = 1;
  assert.equal(revealSafeCells(game).won, true);
  const previousGrid = game.grid;

  const result = game.initializeNextLevel('niveau-suivant');

  assert.deepEqual(result, {
    level: 4, score: 3, streak: 2, boardsCleared: 3,
    rewards: { hint: 1, heart: 1 }, mistakes: 1, hintsLeft: 2,
  });
  assert.deepEqual([game.level, game.score, game.streak, game.boardsCleared], [4, 3, 2, 3]);
  assert.equal(game.mistakes, 1);
  assert.equal(game.mistakesAtLevelStart, 1);
  assert.equal(game.hintsLeft, 2);
  assert.notStrictEqual(game.grid, previousGrid);
  assert.equal(game.isGenerated, true);
  assert.equal(game.state, 'playing');
  assert.ok(game.grid.flat().some(cell => cell.active && !cell.isMine && cell.revealed));
  const unopenedSafe = game.grid.flat().find(cell => cell.active && !cell.isMine && !cell.revealed);
  assert.ok(unopenedSafe);
  assert.ok(game.reveal(unopenedSafe.col, unopenedSafe.row).changes.length > 0);
});

test('initializeNextLevel remet la série à zéro après un plateau avec une faute', () => {
  const game = createGame({ mode: 'infinite' });
  firstClick(game);
  game.streak = 2;
  const mine = game.grid.flat().find(cell => cell.active && cell.isMine);
  assert.equal(game.reveal(mine.col, mine.row).mistake, true);
  assert.equal(revealSafeCells(game).won, true);

  const result = game.initializeNextLevel('après-une-faute');

  assert.equal(result.streak, 0);
  assert.equal(game.streak, 0);
  assert.equal(game.mistakes, 1);
  assert.equal(game.mistakesAtLevelStart, 1);
});

const privateCellKeys = [
  'isMine', 'adjacentMines', 'adjacentConsecutive', 'distantMines',
  'number', 'consecutive', 'isGiven', 'isDistant',
];

function assertMaskedCell(viewCell, boardCell) {
  for (const key of privateCellKeys) {
    const message = `champ ${key} sur la cellule ${boardCell.col},${boardCell.row}`;
    assert.equal(viewCell[key], undefined, message);
    assert.equal(Object.hasOwn(viewCell, key), false, message);
  }
  const { col, row, active, flagged } = boardCell;
  assert.deepEqual(viewCell, { col, row, active, revealed: false, flagged });
}

test('toClientView masque toutes les cellules et les indices de ligne avant la génération', () => {
  const game = createGame({ settings: { showLineHints: true } });

  const view = game.toClientView();

  assert.equal(view.minesPlaced, false);
  assert.equal(view.cells, undefined);
  assert.equal(view.lineHints, null);
  assert.ok(Array.isArray(view.grid) && view.grid.length === game.cols);
  assert.ok(view.grid.every(column => column.length === game.rows));
  for (const cell of view.grid.flat()) {
    assertMaskedCell(cell, game.grid[cell.col][cell.row]);
  }
});

test('toClientView masque chaque case fermée pendant la partie, même avec les indices de ligne', () => {
  const game = createGame({ settings: { showLineHints: true } });
  firstClick(game);
  const mine = game.grid.flat().find(cell => cell.active && cell.isMine);
  assert.equal(game.toggleFlag(mine.col, mine.row).flagged, true);

  const view = game.toClientView();

  assert.equal(view.gameState, 'playing');
  assert.equal(view.minesPlaced, true);
  assert.equal(view.cells, undefined);
  assert.equal(view.state, undefined);
  assert.equal(view.isGenerated, undefined);
  assert.ok(Array.isArray(view.grid) && view.grid.length === game.cols);
  assert.ok(view.grid.every(column => column.length === game.rows));
  assert.ok(Array.isArray(view.lineHints) && view.lineHints.length > 0);
  const flat = view.grid.flat();
  assert.equal(new Set(flat.map(({ col, row }) => `${col},${row}`)).size, game.cols * game.rows);
  const hidden = flat.filter(({ col, row }) => !game.grid[col][row].revealed);
  assert.ok(hidden.some(({ col, row }) => game.grid[col][row].isMine));
  assert.ok(hidden.some(({ col, row }) => game.grid[col][row].active && !game.grid[col][row].isMine));
  assert.ok(hidden.some(cell => !cell.active));
  for (const cell of hidden) {
    assertMaskedCell(cell, game.grid[cell.col][cell.row]);
  }
  for (const cell of flat.filter(({ col, row }) => game.grid[col][row].revealed)) {
    const b = game.grid[cell.col][cell.row];
    assert.equal(cell.revealed, true);
    if (b.isMine) {
      assert.equal(cell.isMine, true);
      assert.equal(cell.autoFlagged, b.autoFlagged ? true : undefined);
    } else {
      assert.deepEqual(cell, {
        col: b.col, row: b.row, active: true, revealed: true, flagged: b.flagged,
        isGiven: b.isGiven, isDistant: b.isDistant,
        adjacentMines: b.isDistant ? 0 : b.adjacentMines,
        adjacentConsecutive: b.isDistant ? true : b.adjacentConsecutive,
        distantMines: b.isDistant ? b.distantMines : 0,
      });
    }
  }
});

test('toClientView avec revealAll expose exactement les mines du plateau', () => {
  const game = createGame();
  firstClick(game);
  const mines = game.grid.flat().filter(cell => cell.active && cell.isMine);
  assert.ok(mines.length > 0 && mines.every(cell => !cell.revealed));

  const view = game.toClientView({ revealAll: true });
  const mineKeys = new Set(mines.map(({ col, row }) => `${col},${row}`));
  const flat = view.grid.flat();
  const exposedKeys = new Set(flat.filter(cell => cell.isMine === true)
    .map(({ col, row }) => `${col},${row}`));

  assert.deepEqual(exposedKeys, mineKeys);
  assert.ok(flat.filter(cell => cell.active).every(cell => cell.revealed === true));
});
