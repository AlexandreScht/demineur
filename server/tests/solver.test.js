const test = require('node:test');
const assert = require('node:assert/strict');
const { createRng, shuffle, randInt } = require('../rng');
const { solveConstraints } = require('../solver/constraintEngine');
const { simulateMinesweeper } = require('../minesweeperSolver');

const UNKNOWN = -1;
const SAFE = 0;
const MINE = 1;

function exact(cells, total) {
  return { cells, min: total, max: total };
}

function assertDeductions(expected, constraints, options = {}) {
  const result = solveConstraints({
    cellCount: expected.length,
    initialStates: Array(expected.length).fill(UNKNOWN),
    constraints,
    ...options,
  });
  assert.equal(result.ok, true);
  assert.deepEqual([...result.states], expected);
  assert.equal(result.stuckCount, expected.filter(state => state === UNKNOWN).length);
}

for (const [seed, otherSeed] of [[424242, 424243], ['démineur', 'démineur bis']]) {
  test(`createRng reproduit la suite pour une graine de type ${typeof seed}`, () => {
    const sample = rng => Array.from({ length: 16 }, () => rng());
    const values = sample(createRng(seed));
    assert.deepEqual(sample(createRng(seed)), values);
    assert.notDeepEqual(sample(createRng(otherSeed)), values);
  });
}

test('shuffle reproduit la permutation à graine identique et conserve tous les éléments', () => {
  const input = Array.from({ length: 16 }, (_, index) => index);
  const shuffled = shuffle([...input], createRng(42));
  assert.deepEqual(shuffle([...input], createRng(42)), shuffled);
  assert.notDeepEqual(shuffle([...input], createRng(43)), shuffled);
  assert.deepEqual([...shuffled].sort((a, b) => a - b), input);
});

test('randInt produit des entiers entre 0 et max - 1 inclus', () => {
  const rng = createRng(42);
  for (const max of [1, 2, 15, 110]) {
    for (let draw = 0; draw < 100; draw++) {
      const value = randInt(max, rng);
      assert.ok(Number.isInteger(value) && value >= 0 && value < max, `max=${max}, valeur=${value}`);
    }
  }
  assert.equal(randInt(15, () => 0), 0);
  assert.equal(randInt(15, () => 1 - Number.EPSILON), 14);
});

test('solveConstraints propage un total de zéro mines vers toutes les cases sûres', () => {
  assertDeductions([SAFE, SAFE], [exact([0, 1], 0)], { maxCspNodes: 0 });
});

test('solveConstraints propage un total égal au nombre de cases vers toutes les mines', () => {
  assertDeductions([MINE, MINE], [exact([0, 1], 2)], { maxCspNodes: 0 });
});

test('solveConstraints déduit la case sûre du motif 1-1 en bordure', () => {
  assertDeductions([UNKNOWN, UNKNOWN, SAFE], [exact([0, 1], 1), exact([0, 1, 2], 1)], { maxCspNodes: 0 });
});

test('solveConstraints déduit la mine excédentaire du motif 1-2', () => {
  assertDeductions([UNKNOWN, UNKNOWN, MINE], [exact([0, 1], 1), exact([0, 1, 2], 2)], { maxCspNodes: 0 });
});

test('solveConstraints déduit mine, sûre, mine pour le motif 1-2-1', () => {
  assertDeductions(
    [MINE, SAFE, MINE],
    [exact([0, 1], 1), exact([0, 1, 2], 2), exact([1, 2], 1)],
    { maxCspNodes: 0 },
  );
});

test('solveConstraints ouvre toutes les inconnues quand les mines sont déjà localisées', () => {
  assertDeductions([MINE, SAFE, SAFE, SAFE], [], {
    initialStates: [MINE, SAFE, UNKNOWN, UNKNOWN], totalMines: 1,
  });
});

test('solveConstraints marque toutes les inconnues quand elles sont toutes minées', () => {
  assertDeductions([MINE, SAFE, MINE, MINE], [], {
    initialStates: [MINE, SAFE, UNKNOWN, UNKNOWN], totalMines: 3,
  });
});

test('solveConstraints combine deux composantes avec le total global et les cases hors frontière', () => {
  // Chaque composante accepte une mine centrale ou deux mines aux extrémités.
  const constraints = [
    exact([0, 1], 1), exact([1, 2], 1),
    exact([3, 4], 1), exact([4, 5], 1),
  ];
  assertDeductions(Array(7).fill(UNKNOWN), constraints);
  assertDeductions([SAFE, MINE, SAFE, SAFE, MINE, SAFE, SAFE], constraints, {
    totalMines: 2, maxComponentSize: 3,
  });
  assertDeductions([MINE, SAFE, MINE, MINE, SAFE, MINE, MINE], constraints, {
    totalMines: 5, maxComponentSize: 3,
  });
});

test('solveConstraints élimine le total 3 du chiffre menteur 1 ou 3 quand il est inaccessible', () => {
  assertDeductions([MINE, SAFE], [{ cells: [0, 1], min: 1, max: 3, allowed: [1, 3] }], {
    initialStates: [MINE, UNKNOWN], maxCspNodes: 0,
  });
});

test('solveConstraints signale des contraintes incompatibles', () => {
  const result = solveConstraints({
    cellCount: 3,
    initialStates: [UNKNOWN, UNKNOWN, UNKNOWN],
    constraints: [exact([0, 1], 1), exact([1, 2], 1), exact([0, 2], 1)],
  });
  assert.equal(result.ok, false);
});

function readGrid(...rows) {
  return rows.map(row => Array.from(row, value => ({
    isMine: value === '*',
    neighborCount: value === '*' ? 0 : Number(value),
  })));
}

test('simulateMinesweeper résout une grille par cascade de zéros puis par le motif 1-2-1', () => {
  const grid = readGrid('*2*', '121', '000', '000');
  const result = simulateMinesweeper(grid, { initialOpen: [{ x: 1, y: 3 }], totalMines: 2 });

  assert.equal(result.ok, true);
  assert.equal(result.solved, true);
  assert.equal(result.stuckCount, 0);
  assert.equal(result.openedCount, 10);
  assert.deepEqual([...result.states.slice(0, 3)], [MINE, SAFE, MINE]);
  assert.deepEqual([...result.opened.slice(0, 3)], [0, 1, 0]);
});

test('simulateMinesweeper laisse intactes les deux cases d’un 50/50', () => {
  const result = simulateMinesweeper(readGrid('*11'), { initialOpen: [1], totalMines: 1 });

  assert.equal(result.ok, true);
  assert.equal(result.solved, false);
  assert.ok(result.stuckCount > 0);
  assert.deepEqual([...result.states], [UNKNOWN, SAFE, UNKNOWN]);
});

test('simulateMinesweeper résout une grille avec un chiffre menteur déductible', () => {
  const grid = readGrid('*101*');
  const options = { initialOpen: [0, 1], totalMines: 2 };
  grid[0][1].lyingNumbers = [1, 2];
  assert.equal(simulateMinesweeper(grid, options).solved, false);

  grid[0][1].lyingNumbers = [1, 3];
  const result = simulateMinesweeper(grid, options);
  assert.equal(result.ok, true);
  assert.equal(result.solved, true);
  assert.deepEqual([...result.states], [MINE, SAFE, SAFE, SAFE, MINE]);
});
