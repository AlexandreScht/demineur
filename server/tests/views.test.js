const test = require('node:test');
const assert = require('node:assert/strict');
const { toCellView, toGridView } = require('../views');

const hiddenProperties = ['isMine', 'neighborCount', 'lyingNumbers'];

test('une case fermée conserve son état public et masque les données de jeu', () => {
  for (const isMine of [false, true]) {
    for (const counts of [{}, { neighborCount: 2 }]) {
      for (const numbers of [{}, { lyingNumbers: [2, 4] }]) {
        const state = { x: 3, y: 1, isOpen: false, flag: 2, scanned: 'safe' };
        const cell = { ...state, isMine, ...counts, ...numbers };
        const view = toCellView(cell);

        for (const property of hiddenProperties) {
          assert.equal(property in view, false, property);
        }
        assert.deepEqual(view, state);
      }
    }
  }
});

test('une case ouverte normale expose son nombre de mines voisines', () => {
  const view = toCellView({
    x: 0, y: 1, isOpen: true, isMine: false, neighborCount: 3, lyingNumbers: null,
  });

  assert.equal(view.isOpen, true);
  assert.equal(view.neighborCount, 3);
  assert.equal('isMine' in view, false);
  assert.equal('lyingNumbers' in view, false);
});

test('une case ouverte menteuse expose une copie des deux nombres', () => {
  const lyingNumbers = [2, 4];
  const view = toCellView({
    x: 0, y: 1, isOpen: true, isMine: false, neighborCount: 2, lyingNumbers,
  });

  assert.deepEqual(view.lyingNumbers, [2, 4]);
  assert.notStrictEqual(view.lyingNumbers, lyingNumbers);
  assert.equal('neighborCount' in view, false);
  assert.equal('isMine' in view, false);
});

test('une mine ouverte expose son statut sans nombre de mines voisines', () => {
  const view = toCellView({ x: 0, y: 0, isOpen: true, isMine: true, neighborCount: 3 });

  assert.equal(view.isOpen, true);
  assert.equal(view.isMine, true);
  assert.equal('neighborCount' in view, false);
});

test('reveal expose une mine fermée comme ouverte', () => {
  const cell = { x: 0, y: 0, isOpen: false, isMine: true };
  const view = toCellView(cell, { reveal: true });

  assert.equal(view.isOpen, true);
  assert.equal(view.isMine, true);
  assert.equal(cell.isOpen, false);
});

test('given reste visible sur une case fermée ou révélée', () => {
  const cell = { x: 0, y: 0, isOpen: false, isMine: false, given: true };

  assert.equal(toCellView(cell).given, true);
  assert.equal(toCellView(cell, { reveal: true }).given, true);
});

const grid = [
  [
    { x: 0, y: 0, isOpen: false, isMine: true, flag: 1 },
    { x: 1, y: 0, isOpen: true, isMine: false, neighborCount: 2 },
  ],
  [
    { x: 0, y: 1, isOpen: false, isMine: false, neighborCount: 1, scanned: 'safe' },
    { x: 1, y: 1, isOpen: false, isMine: false, neighborCount: 2, lyingNumbers: [2, 4] },
  ],
];

const closedView = [
  [
    { x: 0, y: 0, isOpen: false, flag: 1, scanned: null },
    { x: 1, y: 0, isOpen: true, flag: 0, scanned: null, neighborCount: 2 },
  ],
  [
    { x: 0, y: 1, isOpen: false, flag: 0, scanned: 'safe' },
    { x: 1, y: 1, isOpen: false, flag: 0, scanned: null },
  ],
];

const revealedView = [
  [
    { ...closedView[0][0], isOpen: true, isMine: true },
    closedView[0][1],
  ],
  [
    { ...closedView[1][0], isOpen: true, neighborCount: 1 },
    { ...closedView[1][1], isOpen: true, lyingNumbers: [2, 4] },
  ],
];

test('toGridView masque et révèle les cases à partir de la grille', () => {
  assert.deepEqual(toGridView(grid), closedView);
  assert.deepEqual(toGridView(grid, { reveal: true }), revealedView);
});

test('toGridView masque et révèle les cases à partir de la partie', () => {
  const game = { grid };

  assert.deepEqual(toGridView(game), closedView);
  assert.deepEqual(toGridView(game, { reveal: true }), revealedView);
});
