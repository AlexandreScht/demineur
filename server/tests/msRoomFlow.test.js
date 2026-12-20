const { test } = require('node:test');
const assert = require('node:assert/strict');
const { existsSync, readFileSync } = require('node:fs');
const { join } = require('node:path');
const MinesweeperGame = require('../gameLogic');
const { createRng } = require('../rng');

const pool = require('../workers/pool');
const dbModule = require('../db');
const { createRoom, rooms } = require('../rooms');

let runWorker;
pool.runTask = (...args) => runWorker(...args);
dbModule.db = {
  select: () => ({ from: () => ({ where: async () => [] }) }),
  update: () => ({ set: () => ({ where: async () => {} }) }),
};
const { registerMinesweeperHandlers } = require('../handlers/minesweeper');
const { applyMsAction } = require('../engine/msRoom');

function workerFor(Game) {
  return (type, { config: c, start, lastRow, seed }) => {
    const game = new Game(c.rows, c.cols, c.minesCount, c.mode, c.hp, c.difficulty,
      c.customScans, c.allowLying, c.lyingChance, { infiniteOptions: c.infiniteOptions, noGuess: c.noGuess });
    game.initializeEmptyGrid();
    const meta = type === 'ms:generate'
      ? game.generateNoGuess(start.x, start.y, { seed, maxAttempts: 0 })
      : game.initializeNextLevel(lastRow, { seed, noGuess: c.noGuess });
    return { grid: game.grid, minesCount: game.minesCount, meta };
  };
}

function handlerDriver(game, events, worker) {
  runWorker = worker;
  const room = createRoom({ id: 'TEST', game });
  const listeners = new Map();
  const io = { to: to => ({ emit: (...args) => events.push({ to, args }) }) };
  const socket = { id: 'hote', on: (name, fn) => listeners.set(name, fn) };
  registerMinesweeperHandlers(io, socket, {});
  return {
    send: (name, { x, y }, mark) => listeners.get(name)({ x, y, mark, roomId: room.id }),
    replace: () => { room.game = {}; },
  };
}

const start = { x: 0, y: 0 };
const last = { x: 4, y: 4 };

async function play(Game, rng, drive, scenario) {
  rng.random = createRng(42);
  rng.seed = 3;
  const events = [];
  const game = new Game(5, 5, 3, scenario === 'infinite' ? 'infinite' : 'classic',
    2, 'custom', 1, false, 12.5, {
      noGuess: scenario !== 'infinite',
      infiniteOptions: { restoreTool: true, restoreHeart: true, heartEvery: 3 },
    });
  game.initializeEmptyGrid();
  game.level = 1;

  const generate = workerFor(Game);
  let release;
  const worker = (type, config) => {
    if (type === 'ms:generate') {
      return new Promise((resolve, reject) => {
        release = () => {
          if (scenario === 'fallback') reject(new Error('worker indisponible'));
          else resolve(generate(type, config));
        };
      });
    }
    return Promise.resolve(generate(type, config));
  };

  const { send, replace } = drive(game, events, worker);
  const click = cell => send('click_cell', cell);
  const flag = (cell, mark) => send('flag_cell', cell, mark);
  const scan = cell => send('scan_cell', cell);
  const silent = async action => {
    const count = events.length;
    await action();
    assert.equal(events.length, count);
  };
  const clearBoard = async () => {
    const grid = game.grid;
    for (const cell of grid.flat()) {
      if (!cell.isMine && !cell.isOpen) await click(cell);
      if (game.grid !== grid) break;
    }
  };

  if (scenario === 'infinite') {
    await click(start);
    await click(game.grid.flat().find(cell => cell.isMine));
    assert.equal(game.hp, 1);
    for (let level = 1; level <= 3; level++) {
      const row = game.grid.at(-1);
      await scan(game.grid.flat().find(cell => !cell.isOpen));
      assert.equal(game.scansAvailable, 0);
      await clearBoard();
      assert.equal(game.level, level + 1);
      assert.equal(game.score, level);
      assert.equal(game.scansAvailable, 1);
      assert.equal(game.hp, level === 3 ? 2 : 1);
      assert.deepEqual(game.grid[0].map(cell => cell.isMine), row.map(cell => cell.isMine));
      assert.ok(game.grid[0].every(cell => cell.isOpen && cell.flag === 0));
    }
  } else {
    await flag(last, 2);
    const first = click(start);
    assert.equal(game.pending, true);
    assert.deepEqual(events.at(-1).args, ['board_generating', { by: 'hote' }]);
    await silent(() => click(last));
    await scan(last); // les scans restent autorisés pendant la génération
    await silent(() => scan(start)); // stock épuisé
    const beforeRelease = events.length;
    if (scenario === 'replaced') replace();
    release();
    await first;
    assert.equal(game.pending, false);
    if (scenario === 'replaced') {
      assert.equal(events.length, beforeRelease);
      assert.equal(game.isGenerated, false);
      return events;
    }
    assert.equal(game.isGenerated, true);
    await silent(() => flag(start, 1)); // case déjà ouverte
    if (scenario === 'fallback') {
      const mine = game.grid.flat().find(cell => cell.isMine);
      await click(mine);
      await click(mine);
      assert.equal(mine.isOpen, false);
      assert.equal(game.hp, 0);
      await silent(() => click(mine));
      await silent(() => flag(mine, 1));
      game.scansAvailable = 1;
      await silent(() => scan(mine));
    } else {
      const closed = game.grid.flat().find(cell => !cell.isOpen && !cell.isMine);
      assert.ok(closed);
      await flag(closed, 1);
      await click(closed);
      assert.equal(closed.isOpen, false);
      await flag(closed, 2);
      await click(closed);
      assert.equal(closed.isOpen, true);
      await clearBoard();
      assert.deepEqual(events.at(-1).args, ['game_win']);
    }
  }
  return events;
}

const scenarios = ['classic', 'fallback', 'replaced', 'infinite'];
const fixture = join(__dirname, 'golden', 'msRoomFlow.json');
const readGolden = () => JSON.parse(readFileSync(fixture, 'utf8'));

function installRng(t) {
  const rng = {};
  t.mock.method(Math, 'random', () => rng.random());
  t.mock.method(globalThis.crypto, 'getRandomValues', values => {
    values[0] = rng.seed++;
    return values;
  });
  return rng;
}

test('Démineur : flux Socket.IO doré du handler', async t => {
  t.after(() => rooms.clear());
  const rng = installRng(t);
  const actual = {};
  for (const name of scenarios) actual[name] = await play(MinesweeperGame, rng, handlerDriver, name);
  assert.deepEqual(actual, readGolden());
});

function reducerDriver(apply, rng) {
  return (game, events, worker) => {
    let active = true;
    return {
      async send(type, { x, y }, mark) {
        const observed = [];
        const { events: returned } = await apply(game, { type, x, y, mark, to: 'TEST', by: 'hote' }, {
          generate: payload => worker('ms:generate', { ...payload, seed: rng.seed++ }),
          scheduleNextLevelPrecompute: payload => worker('ms:nextLevel', { ...payload, seed: rng.seed++ }),
          generateNextLevel: (game, lastRow) => game.initializeNextLevel(lastRow, { seed: rng.seed++ }),
          rng: rng.random,
          isCurrent: () => active,
          onEvent(event) {
            observed.push(event);
            const { name, payload, to } = event;
            events.push({ to, args: payload === undefined ? [name] : [name, payload] });
          },
        });
        assert.deepEqual(returned, observed);
      },
      replace: () => { active = false; },
    };
  };
}

const clientEngine = join(__dirname, '../../client/src/engine');
test('Démineur : les réducteurs serveur et client reproduisent le flux doré', {
  skip: !existsSync(clientEngine) && 'dépôt partiel (client/ absent)',
}, async () => {
  const ClientGame = require(join(clientEngine, 'gameLogic'));
  const { applyMsAction: applyClientAction } = require(join(clientEngine, 'engine/msRoom'));
  const golden = readGolden();
  for (const name of scenarios) {
    const serverRng = {};
    const clientRng = {};
    const server = await play(MinesweeperGame, serverRng, reducerDriver(applyMsAction, serverRng), name);
    const client = await play(ClientGame, clientRng, reducerDriver(applyClientAction, clientRng), name);
    assert.deepEqual(client, server, name);
    assert.deepEqual(server, golden[name], name);
  }
});
