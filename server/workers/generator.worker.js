'use strict';
const { parentPort } = require('node:worker_threads');
const MinesweeperGame = require('../gameLogic');
const { randomSeed } = require('../rng');

function buildGame(config) {
  return new MinesweeperGame(
    config.rows, config.cols, config.minesCount, config.mode, config.hp, config.difficulty,
    config.customScans, config.allowLying, config.lyingChance,
    { infiniteOptions: config.infiniteOptions, noGuess: config.noGuess },
  );
}

const notImplemented = (type) => () => {
  throw new Error('Task handler not implemented: ' + type);
};

const handlers = {
  'ms:generate'({ config, start, seed, maxAttempts, deadlineMs }) {
    const game = buildGame(config);
    game.initializeEmptyGrid();
    const meta = game.generateNoGuess(start.x, start.y, { seed: seed ?? randomSeed(), maxAttempts, deadlineMs });
    return { grid: game.grid, minesCount: game.minesCount, meta };
  },
  'ms:nextLevel'({ config, lastRow, seed, maxAttempts, deadlineMs }) {
    const game = buildGame(config);
    const meta = game.initializeNextLevel(lastRow, {
      seed: seed ?? randomSeed(), noGuess: config.noGuess, maxAttempts, deadlineMs,
    });
    return { grid: game.grid, minesCount: game.minesCount, meta };
  },
  // Versus board (Full / Flash, Minesweeper / Hexcells): same code as VersusMatch's synchronous fallback.
  'versus:board'(payload) {
    return require('../versus/match').VersusMatch.generateBlueprint(payload);
  },
  // Lot d'un journal Hexcells local : les générations de niveau se calculent hors de la boucle principale.
  'hex:replay'(payload) {
    return require('../engine/hexRoom').replayBatch(payload);
  },
  'hex:generate': notImplemented('hex:generate'),
  'flash:generate': notImplemented('flash:generate'),
};

parentPort.on('message', ({ id, type, payload }) => {
  try {
    const handler = handlers[type];
    if (!handler) throw new Error('Task handler not implemented: ' + type);
    parentPort.postMessage({ id, ok: true, result: handler(payload || {}) });
  } catch (err) {
    parentPort.postMessage({ id, ok: false, error: err && err.message ? err.message : String(err) });
  }
});
