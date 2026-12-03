const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const MinesweeperGame = require('../gameLogic');
const { registerMinesweeperHandlers } = require('../handlers/minesweeper');
const { rooms, createRoom } = require('../rooms');

afterEach(() => rooms.clear());

function setup() {
  const broadcasts = [];
  const io = { to: target => ({ emit: (event, payload) => broadcasts.push({ target, event, payload }) }) };
  const listeners = new Map();
  const socket = { id: 'hote', rooms: new Set(['hote']), on: (event, handler) => listeners.set(event, handler) };
  registerMinesweeperHandlers(io, socket, {});
  const game = new MinesweeperGame(2, 2, 1);
  game.initializeEmptyGrid();
  createRoom({ id: 'MARKS', game });
  return { game, broadcasts, flag: payload => listeners.get('flag_cell')({ x: 1, y: 0, roomId: 'MARKS', ...payload }) };
}

test('flag_cell fait défiler la marque sans valeur, ou pose la marque explicite demandée', () => {
  const { game, broadcasts, flag } = setup();
  const cell = game.grid[0][1];

  flag();
  assert.equal(cell.flag, 1);
  flag({ mark: 2 });
  assert.equal(cell.flag, 2);
  flag({ mark: 2 });
  assert.equal(cell.flag, 2);
  flag({ mark: 0 });
  assert.equal(cell.flag, 0);
  assert.deepEqual(broadcasts.map(b => b.payload[0].flag), [1, 2, 2, 0]);
});

test('flag_cell ignore une marque invalide', () => {
  const { game, broadcasts, flag } = setup();

  for (const mark of [5, '1', null]) flag({ mark });

  assert.equal(game.grid[0][1].flag, 0);
  assert.deepEqual(broadcasts, []);
});
