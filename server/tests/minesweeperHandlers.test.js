const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const MinesweeperGame = require('../gameLogic');
const { registerMinesweeperHandlers } = require('../handlers/minesweeper');
const { rooms, createRoom, emitRoomPresence, leaveAllRooms } = require('../rooms');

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

test('cursor_move relaie le curseur au format inchangé et ignore les rafales sous 25 ms', () => {
  const emitted = [];
  const socket = {
    id: 'hote',
    rooms: new Set(['hote']),
    on: (event, handler) => listeners.set(event, handler),
    to: roomId => ({ emit: (event, payload) => emitted.push({ roomId, event, payload }) }),
  };
  const listeners = new Map();
  let t = 1000;
  registerMinesweeperHandlers({}, socket, { now: () => t });
  const game = new MinesweeperGame(2, 2, 1);
  game.initializeEmptyGrid();
  createRoom({ id: 'CURSOR', game });
  const move = payload => listeners.get('cursor_move')({ roomId: 'CURSOR', ...payload });

  move({ x: 10, y: 20, role: 'P2' });
  t += 10;
  move({ x: 11, y: 21 });
  t += 14;
  move({ x: 12, y: 22 });
  t += 1;
  move({ x: 13, y: 23 });

  assert.deepEqual(emitted, [
    { roomId: 'CURSOR', event: 'partner_cursor', payload: { id: 'hote', x: 10, y: 20, role: 'P2' } },
    { roomId: 'CURSOR', event: 'partner_cursor', payload: { id: 'hote', x: 13, y: 23, role: 'P1' } },
  ]);
});

test('flag_cell ignore une marque invalide', () => {
  const { game, broadcasts, flag } = setup();

  for (const mark of [5, '1', null]) flag({ mark });

  assert.equal(game.grid[0][1].flag, 0);
  assert.deepEqual(broadcasts, []);
});

// --- room_presence : le nombre de membres de la salle est annoncé à chaque arrivée et départ ---

function connectPlayers() {
  const events = [];
  const io = { to: target => ({ emit: (event, payload) => events.push({ target, event, payload }) }) };
  const ctx = {};
  const connect = id => {
    const listeners = new Map();
    const socket = {
      id,
      rooms: new Set([id]),
      on: (event, handler) => listeners.set(event, handler),
      emit: () => {},
      join: roomId => socket.rooms.add(roomId),
      leave: roomId => socket.rooms.delete(roomId),
    };
    registerMinesweeperHandlers(io, socket, ctx);
    return { socket, receive: (event, ...args) => listeners.get(event)(...args) };
  };
  const presence = () => events.filter(e => e.event === 'room_presence');
  return { io, events, presence, connect };
}

const customRoom = { difficulty: 'custom', rows: 4, cols: 4, mines: 2, mode: 'classic' };

test('room_presence annonce 1 à la création, 2 à l\'arrivée du partenaire, 1 à son départ', async () => {
  const { presence, events, connect } = connectPlayers();
  const host = connect('hote');
  const guest = connect('invite');

  await host.receive('create_room', customRoom);
  const roomId = [...rooms.keys()][0];
  assert.deepEqual(presence(), [{ target: roomId, event: 'room_presence', payload: { roomId, count: 1 } }]);

  events.length = 0;
  await guest.receive('join_room', roomId);
  assert.deepEqual(presence(), [{ target: roomId, event: 'room_presence', payload: { roomId, count: 2 } }]);

  events.length = 0;
  await guest.receive('leave_room', roomId);
  assert.deepEqual(presence(), [{ target: roomId, event: 'room_presence', payload: { roomId, count: 1 } }]);
});

test('quitter la salle précédente en rejoignant une autre met à jour les deux présences', async () => {
  const { presence, events, connect } = connectPlayers();
  const host = connect('hote');
  const guest = connect('invite');
  await host.receive('create_room', customRoom);
  const [firstId] = [...rooms.keys()];
  await guest.receive('create_room', customRoom);
  const secondId = [...rooms.keys()].find(id => id !== firstId);
  events.length = 0;

  await host.receive('join_room', secondId);

  assert.deepEqual(presence().map(e => [e.target, e.payload.count]), [[firstId, 0], [secondId, 2]]);
});

test('la déconnexion d\'un joueur annonce la nouvelle présence à la salle', async () => {
  const { io, presence, events, connect } = connectPlayers();
  const host = connect('hote');
  const guest = connect('invite');
  await host.receive('create_room', customRoom);
  const roomId = [...rooms.keys()][0];
  await guest.receive('join_room', roomId);
  events.length = 0;

  assert.deepEqual(leaveAllRooms(io, 'invite'), [roomId]);

  assert.deepEqual(presence(), [{ target: roomId, event: 'room_presence', payload: { roomId, count: 1 } }]);
});

test('room_presence n\'est pas émis pour une salle Versus', () => {
  const { io, presence } = connectPlayers();
  createRoom({ id: 'DUEL', kind: 'versus', versus: {} });

  emitRoomPresence(io, 'DUEL');
  emitRoomPresence(io, 'INCONNUE');

  assert.deepEqual(presence(), []);
});
