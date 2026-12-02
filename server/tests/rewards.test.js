const test = require('node:test');
const assert = require('node:assert/strict');
const MinesweeperGame = require('../gameLogic');

function createInfiniteGame(infiniteOptions) {
  return new MinesweeperGame(10, 10, 15, 'infinite', 3, 'medium', 0, false, 12.5, {
    infiniteOptions,
  });
}

for (const [mode, expected] of [['hardcore', 'infinite'], ['infinite', 'infinite'], ['classic', 'classic']]) {
  test(`le mode ${mode} est normalisé en ${expected}`, () => {
    assert.equal(new MinesweeperGame(10, 10, 15, mode).mode, expected);
  });
}

test('les options Infini ont les valeurs attendues par défaut', () => {
  assert.deepEqual(createInfiniteGame().infiniteOptions, {
    restoreTool: true, restoreHeart: false, heartEvery: 3,
  });
});

for (const [heartEvery, expected] of [[1, 3], [2, 3], [3, 3], [4, 4], [5, 5], [9, 5], [NaN, 3]]) {
  test(`heartEvery normalise ${heartEvery} en ${expected}`, () => {
    assert.deepEqual(createInfiniteGame({ restoreTool: false, restoreHeart: true, heartEvery }).infiniteOptions, {
      restoreTool: false, restoreHeart: true, heartEvery: expected,
    });
  });
}

test('les récompenses rendent un seul scanner par plateau jusqu’au plafond', () => {
  const game = createInfiniteGame({ restoreTool: true });
  assert.equal(game.initialScans, 2);
  game.scansAvailable = 0;

  for (const [scansAvailable, toolRestored] of [[1, true], [2, true], [2, false]]) {
    const reward = game.applyBoardRewards();
    assert.equal(reward.toolRestored, toolRestored);
    assert.equal(reward.scansAvailable, scansAvailable);
    assert.equal(game.scansAvailable, scansAvailable);
  }
});

test('restoreTool désactivé conserve le stock de scanners', () => {
  const game = createInfiniteGame({ restoreTool: false });
  game.scansAvailable = 1;

  const reward = game.applyBoardRewards();
  assert.equal(reward.toolRestored, false);
  assert.equal(reward.scansAvailable, 1);
  assert.equal(game.scansAvailable, 1);
});

test('restoreHeart désactivé conserve les PV même aux plateaux de récompense', () => {
  const game = createInfiniteGame({ restoreHeart: false, heartEvery: 3 });
  game.hp = 1;

  for (let board = 1; board <= 6; board++) {
    const reward = game.applyBoardRewards();
    assert.equal(game.boardsCleared, board);
    assert.equal(reward.heartRestored, false);
    assert.equal(reward.hp, 1);
    assert.equal(game.hp, 1);
  }
});

for (const heartEvery of [3, 4, 5]) {
  test(`les récompenses rendent un cœur tous les ${heartEvery} plateaux jusqu’au plafond`, () => {
    const game = createInfiniteGame({ restoreHeart: true, heartEvery });
    assert.equal(game.initialHp, 3);
    game.hp = 1;

    for (let board = 1; board <= 3 * heartEvery; board++) {
      const expectedHp = Math.min(3, 1 + Math.floor(board / heartEvery));
      const reward = game.applyBoardRewards();
      assert.equal(game.boardsCleared, board);
      assert.equal(reward.heartRestored, board === heartEvery || board === 2 * heartEvery, `plateau ${board}`);
      assert.equal(reward.hp, expectedHp);
      assert.equal(game.hp, expectedHp);
    }
  });
}

test('initializeNextLevel conserve un stock de scanners épuisé', () => {
  const game = createInfiniteGame({ restoreTool: true });
  game.generateNoGuess(5, 5, { seed: 1 });
  for (const cell of game.grid.flat()) {
    if (!cell.isMine) cell.isOpen = true;
  }
  game.scansAvailable = 0;

  game.initializeNextLevel(game.grid.at(-1), { seed: 2 });

  assert.equal(game.isGenerated, true);
  assert.equal(game.scansAvailable, 0);
});
