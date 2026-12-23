// Les créations et adhésions répondent sans attendre l'écriture SQL (la base peut être lente ou coupée) ;
// la requête est tout de même émise dans le même tour, donc avant celles que le client déclenchera ensuite.
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');

const writes = [];
const hanging = {
  select: () => ({ from: () => ({ where: async () => [] }) }),
  update: () => ({ set: (fields) => ({ where: () => { writes.push(fields); return new Promise(() => {}); } }) }),
};
require('../db').db = hanging;
const { registerHexcellsHandlers } = require('../handlers/hexcells');
const { registerMinesweeperHandlers } = require('../handlers/minesweeper');
const { registerVersusHandlers, handleVersusJoin } = require('../handlers/versus');
const { rooms } = require('../rooms');

beforeEach(() => { rooms.clear(); writes.length = 0; });
afterEach(() => rooms.clear());

function setup() {
  const sent = [];
  const io = { to: (target) => ({ emit: (event, payload) => sent.push({ target, event, payload }) }) };
  const ctx = {
    db: hanging,
    accKey: (pseudo, tag) => `${pseudo}#${tag}`,
    notifyFriendsAboutMe: () => {},
    getDifficultyPreset: () => ({ rows: 10, cols: 10, mines: 15 }),
    runTask: () => new Promise(() => {}),
  };
  const connect = (id) => {
    const listeners = new Map();
    const emitted = [];
    const socket = {
      id,
      userAccount: { pseudo: id, tag: 'ABCD' },
      rooms: new Set([id]),
      on: (event, handler) => listeners.set(event, handler),
      emit: (event, payload) => emitted.push({ event, payload }),
      join: (room) => socket.rooms.add(room),
      leave: (room) => socket.rooms.delete(room),
      to: () => ({ emit: () => {} }),
    };
    registerHexcellsHandlers(io, socket, ctx);
    registerMinesweeperHandlers(io, socket, ctx);
    registerVersusHandlers(io, socket, ctx);
    return { socket, emitted, receive: (event, payload) => { void listeners.get(event)(payload); } };
  };
  return { io, ctx, sent, connect };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));
const names = (list) => list.map(({ event }) => event);

test('create_room répond avant la fin de l’écriture', async () => {
  const host = setup().connect('hote');
  host.receive('create_room', { mode: 'classic', difficulty: 'easy' });
  await settle();
  assert.deepEqual(names(host.emitted), ['room_created', 'init_game']);
  assert.equal(writes.length, 1);
});

test('hex:create_room répond avant la fin de l’écriture', async () => {
  const host = setup().connect('hote');
  host.receive('hex:create_room', { mode: 'classic', preset: 'easy' });
  await settle();
  assert.deepEqual(names(host.emitted), ['hex:room_created', 'hex:init_game']);
  assert.equal(writes.length, 1);
});

test('versus:create_room puis join : le salon est annoncé avant la fin des écritures', async () => {
  const { io, ctx, sent, connect } = setup();
  const host = connect('hote');
  host.receive('versus:create_room', { gameType: 'minesweeper', format: 'infinite', style: 'full', minesweeperConfig: { difficulty: 'easy' } });
  await settle();
  const lobby = sent.find(({ event }) => event === 'versus:lobby_state');
  assert.ok(lobby, 'salon non annoncé');
  sent.length = 0;
  const guest = connect('invite');
  void handleVersusJoin(io, guest.socket, ctx, { roomId: lobby.payload.roomId });
  await settle();
  assert.ok(sent.some(({ event }) => event === 'versus:lobby_state'), 'adhésion non annoncée');
  assert.equal(writes.length, 2);
});
