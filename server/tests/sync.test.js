const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const { rooms, createRoom } = require('../rooms');
const { createGame } = require('../engine/msJournal');
const { stateHash } = require('../engine/stateHash');
const { compactBoard } = require('../engine/compactBoard');
const writes = [];
require('../db').db = {
  select: () => ({ from: () => ({ where: async () => [] }) }),
  update: () => ({
    set: (fields) => ({
      where: async () => {
        writes.push(fields);
      },
    }),
  }),
};
const config = { difficulty: 'easy', mode: 'classic', hp: 3 };
function generate(type, { start, lastRow, config: c }) {
  const g = createGame(c);
  const meta = start
    ? g.generateNoGuess(start.x, start.y, { seed: 13 })
    : g.initializeNextLevel(lastRow, { seed: 43 });
  return Promise.resolve({ grid: g.grid, minesCount: g.minesCount, meta });
}
require('../workers/pool').runTask = generate;
const { registerSyncHandlers } = require('../handlers/sync');
const { registerMinesweeperHandlers } = require('../handlers/minesweeper');
const params = { gameId: 'test', writer: 'tab', kind: 'ms', config };
// Server-side sockets, as io.sockets.sockets; `alive` is what the tab answers to sync:probe.
const sockets = new Map();
function setup(id = 'host') {
  const events = [],
    listeners = {};
  const socket = {
    id,
    userAccount: { pseudo: id, tag: 'A' },
    rooms: new Set([id]),
    connected: true,
    alive: true,
    timeout() {
      return { emitWithAck: async () => (this.alive ? true : Promise.reject(new Error('timeout'))) };
    },
    join(r) {
      this.rooms.add(r);
    },
    leave(r) {
      this.rooms.delete(r);
    },
    emit: (name, payload) => events.push({ name, payload }),
    on: (event, fn) => {
      listeners[event] = fn;
    },
  };
  const ctx = {
    accKey: (p) => p,
    notifyFriendsAboutMe() {},
    getDifficultyPreset: () => ({ rows: 10, cols: 10, mines: 15 }),
  };
  sockets.set(id, socket);
  const io = { to: () => ({ emit: socket.emit }), sockets: { sockets } };
  registerSyncHandlers(io, socket, ctx);
  registerMinesweeperHandlers(io, socket, ctx);
  const request = (event, data) =>
    new Promise((resolve) => listeners['sync:' + event]({ ...params, ...data }, resolve));
  return { events, listeners, request, socket };
}
afterEach(() => {
  rooms.clear();
  sockets.clear();
  writes.length = 0;
});

test('seq contigus, trou, doublon, conflit et plateau falsifié sans mutation', async () => {
  const { request } = setup();
  const { roomId } = await request('open');
  const push = (actions) => request('push', { roomId, actions });
  const flag = { seq: 1, k: 'f', x: 2, y: 3, m: 1 };
  assert.deepEqual(await push([{ ...flag, seq: 2 }]), { need: 1 });
  assert.deepEqual(await push([flag, flag]), { ackSeq: 1 });
  assert.deepEqual(await push([flag]), { ackSeq: 1 });
  assert.deepEqual(await request('open', { writer: 'other' }), { conflict: 'writer' });
  assert.ok((await push(Array(33).fill(flag))).conflict);
  const g = createGame(config);
  g.generateNoGuess(4, 4, { seed: 12 });
  const board = compactBoard(g, [4, 4]);
  const hash = stateHash(rooms.get(roomId).game);
  const { x, y } = g.grid.flat().find((c) => c.isMine);
  for (const bad of [{ rows: 2 }, { neighborCount: 8 }, { start: [x, y] }, { mines: '!!' }]) {
    const [cx, cy] = bad.start || board.start;
    const action = { seq: 2, k: 'gen', x: cx, y: cy, board: { ...board, ...bad } };
    assert.ok((await push([action])).conflict);
    assert.equal(stateHash(rooms.get(roomId).game), hash);
  }
  rooms.clear();
  assert.deepEqual(await push([]), { restore: true });
  const restored = await request('restore', { log: [flag] });
  assert.equal(stateHash(rooms.get(restored.roomId).game), hash);
});

const skip = !existsSync(__dirname + '/../../client/src/engine/localRoom.ts');
async function local(config, emit = () => {}) {
  const { LocalRoom } = await import('../../client/src/engine/localRoom.ts');
  const { newGame } = await import('../../client/src/engine/localStore.ts');
  const room = new LocalRoom(newGame(config, 'tab'), emit);
  room.generate = generate;
  room.by = 'host';
  return room;
}
test('parité des événements LocalRoom et handler sur la même graine', { skip }, async () => {
  const { events, listeners } = setup();
  const observed = [];
  const client = await local(config, (name, payload) => observed.push({ name, payload }));
  const room = createRoom({ id: 'parity', game: createGame(config) });
  const play = async (type, { x, y }) => {
    await listeners[type]({ x, y, roomId: room.id });
    await client.play({ type, x, y });
    assert.deepEqual(observed, events);
    assert.equal(stateHash(room.game), stateHash(client.game));
  };
  await play('click_cell', { x: 4, y: 4 });
  const mine = room.game.grid.flat().find((c) => c.isMine);
  for (let i = 0; i < 3; i++) await play('flag_cell', mine);
  await play('scan_cell', mine);
  for (let i = 0; i < 3; i++) await play('click_cell', mine);
  assert.equal(events.at(-1).name, 'game_over');
});

test('Infini entièrement hors ligne puis reconnexion, lots de 32 et présence', { skip }, async () => {
  const { SyncClient } = await import('../../client/src/engine/syncClient.ts');
  const { request } = setup();
  const client = await local({ ...config, mode: 'infinite' });
  const socket = {
    connected: false,
    timeout: () => socket,
    emitWithAck: (event, data) => request(event.slice(5), data),
  };
  const sync = new SyncClient(client, { schedule() {}, clear() {} }, socket);
  await sync.play({ type: 'click_cell', x: 4, y: 4 });
  const row = client.game.grid.at(-1);
  const mine = client.game.grid.flat().find((c) => c.isMine);
  for (let i = 0; i < 36; i++) await sync.play({ type: 'flag_cell', x: mine.x, y: mine.y });
  for (const { x, y, isMine } of client.game.grid.flat()) {
    if (!isMine && !client.game.grid[y][x].isOpen) await sync.play({ type: 'click_cell', x, y });
    if (client.game.level > 1) break;
  }
  assert.equal(client.game.level, 2);
  assert.deepEqual(
    client.game.grid[0].map((c) => c.isMine),
    row.map((c) => c.isMine),
  );
  assert.equal(rooms.size, 0);
  socket.connected = true;
  await sync.flush();
  assert.equal(client.data.ackSeq, client.data.log.length);
  assert.equal(stateHash(rooms.get(client.data.roomId).game), stateHash(client.game));
  assert.equal(writes.at(-1).gameLevel, 2);
});

test('handoff vidage du journal, vue P2 masquée, prédiction concurrente et retour solo', { skip }, async () => {
  const { Prediction } = await import('../../client/src/engine/prediction.ts');
  const host = setup();
  const guest = setup('guest');
  const client = await local(config);
  const { roomId } = await host.request('open');
  const room = rooms.get(roomId);
  await client.play({ type: 'click_cell', x: 4, y: 4 });
  const joining = guest.listeners.join_room(roomId);
  assert.equal(guest.events.at(-1).name, 'sync:handoff_request');
  assert.equal(room.members.size, 1);
  await host.request('push', { roomId, actions: client.data.log });
  const hash = stateHash(client.game);
  assert.equal(stateHash(room.game), hash);
  await host.request('handoff', { roomId, lastSeq: 1, hash });
  await joining;
  assert.equal(room.authority, 'server');
  assert.equal(room.members.size, 2);
  assert.equal(host.events.at(-1).name, 'sync:authority');
  const init = guest.events.at(-1).payload;
  assert.equal(init.role, 'P2');
  assert.ok(init.grid.flat().every((c) => c.isOpen || !('isMine' in c || 'neighborCount' in c)));
  const prediction = new Prediction(client);
  const { x, y } = client.game.grid.flat().find((c) => c.isMine);
  const apply = (player, move) => {
    player.listeners.flag_cell({ roomId, x, y, ...move });
    prediction.confirm(player.events.at(-1).payload);
  };
  const action = prediction.enqueue({ type: 'flag_cell', x, y });
  apply(guest, { mark: 2 });
  assert.equal(client.game.grid[y][x].flag, 1);
  apply(host, action);
  assert.equal(stateHash(client.game), stateHash(room.game));
  const second = prediction.enqueue({ type: 'flag_cell', x, y });
  apply(host, second);
  apply(guest, { mark: 0 });
  assert.equal(stateHash(client.game), stateHash(room.game));
  const click = prediction.enqueue({ type: 'click_cell', x, y });
  apply(guest, { mark: 1 });
  await host.listeners.click_cell({ ...click, roomId });
  prediction.confirm(host.events.at(-1).payload);
  assert.equal(stateHash(client.game), stateHash(room.game));
  assert.equal(client.game.hp, 3);
  await guest.listeners.leave_room(roomId);
  await host.listeners.restart_game({ roomId });
  assert.equal(room.authority, 'client');
  assert.ok(host.events.some((e) => e.name === 'sync:authority' && e.payload.authority === 'client'));
});

test('écart de hash au transfert, snapshot validé puis adopté', async () => {
  const { snapshot } = require('../engine/compactBoard');
  const host = setup(),
    guest = setup('guest');
  const { roomId } = await host.request('open');
  const joining = guest.listeners.join_room(roomId);
  const game = createGame(config);
  game.toggleFlag(2, 2);
  const info = { roomId, lastSeq: 0, hash: stateHash(game) };
  assert.deepEqual(await host.request('handoff', info), { snapshot: true });
  await host.request('snapshot', { ...info, ...snapshot(game, 0) });
  await joining;
  assert.equal(stateHash(rooms.get(roomId).game), info.hash);
});

test('hôte hors ligne : refus sous 3 s, autorité inchangée', async () => {
  const host = setup(),
    guest = setup('guest');
  const { roomId } = await host.request('open');
  rooms.get(roomId).members.clear();
  const started = Date.now();
  await guest.listeners.join_room(roomId);
  assert.ok(Date.now() - started < 500, 'hôte absent : refus immédiat');
  assert.deepEqual(guest.events.at(-1), { name: 'error', payload: 'Hôte injoignable' });
  assert.equal(rooms.get(roomId).authority, 'client');
});

test('fin hors ligne, purge serveur, renvoi complet et journal effacé seulement après ack', { skip }, async () => {
  const { SyncClient } = await import('../../client/src/engine/syncClient.ts');
  const host = setup();
  const client = await local(config);
  const socket = {
    connected: true,
    timeout: () => socket,
    emitWithAck: (event, data) => host.request(event.slice(5), data),
  };
  let cleared = false;
  const sync = new SyncClient(
    client,
    {
      schedule() {},
      clear() {
        cleared = true;
      },
    },
    socket,
  );
  await sync.flush();
  socket.connected = false;
  rooms.clear();
  await sync.play({ type: 'click_cell', x: 4, y: 4 });
  const { x, y } = client.game.grid.flat().find((c) => c.isMine);
  for (let i = 0; i < 3; i++) await sync.play({ type: 'click_cell', x, y });
  assert.equal(client.game.hp, 0);
  assert.equal(cleared, false);
  socket.connected = true;
  await sync.flush();
  assert.equal(cleared, true);
  assert.equal(stateHash(rooms.get(client.data.roomId).game), stateHash(client.game));
  assert.equal(writes.at(-1).currentRoomId, null);
});

test('second onglet en lecture seule et aucune mutation par les anciens événements', { skip }, async () => {
  const { SyncClient } = await import('../../client/src/engine/syncClient.ts');
  const host = setup();
  const client = await local(config);
  const { roomId } = await host.request('open', { gameId: client.data.gameId });
  const second = setup('tab2');
  second.socket.userAccount = host.socket.userAccount;
  const socket = {
    connected: true,
    timeout: () => socket,
    emitWithAck: (event, data) => second.request(event.slice(5), data),
  };
  const sync = new SyncClient(client, { cancel() {} }, socket);
  await sync.flush();
  assert.ok(sync.readonlyMode);
  await sync.play({ type: 'flag_cell', x: 0, y: 0 });
  assert.equal(client.data.log.length, 0);
  host.listeners.flag_cell({ roomId, x: 0, y: 0 });
  assert.equal(rooms.get(roomId).game.grid[0][0].flag, 0);
});

test('scan et marque immédiats pendant la génération, mêmes événements et même rejeu', { skip }, async () => {
  const { events, listeners } = setup();
  const observed = [];
  const client = await local(config, (name, payload) => observed.push({ name, payload }));
  const room = createRoom({ id: 'busy', game: createGame(config) });
  const first = listeners.click_cell({ roomId: room.id, x: 4, y: 4 });
  const pending = client.play({ type: 'click_cell', x: 4, y: 4 });
  for (const type of ['scan_cell', 'flag_cell']) {
    listeners[type]({ roomId: room.id, x: 0, y: 0 });
    void client.play({ type, x: 0, y: 0 });
    assert.deepEqual(observed, events);
  }
  await Promise.all([pending, first]);
  assert.deepEqual(observed, events);
  const { recover } = await import('../../client/src/engine/localStore.ts');
  assert.equal(stateHash(await recover(client.data)), stateHash(room.game));
});

test('reconnexion avant détection de la coupure : la socket fantôme est remplacée', async () => {
  const ghost = setup();
  const { roomId } = await ghost.request('open');
  ghost.socket.alive = false; // half-open TCP: the old socket no longer answers
  const fresh = setup('host2');
  fresh.socket.userAccount = ghost.socket.userAccount;
  const reply = await fresh.request('restore', { roomId });
  assert.equal(reply.roomId, roomId);
  const room = rooms.get(roomId);
  assert.equal(room.hostId, 'host2');
  assert.deepEqual([...room.members.keys()], ['host2']);
  const flag = { seq: 1, k: 'f', x: 0, y: 0, m: 1 };
  assert.deepEqual(await fresh.request('push', { roomId, actions: [flag] }), { ackSeq: 1 });
});

test('sync:* limité par socket : au-delà du plafond, retry sans traitement', async () => {
  const { request } = setup();
  const { roomId } = await request('open');
  const replies = [];
  for (let i = 0; i < 25; i++) replies.push(await request('push', { roomId, actions: [] }));
  assert.ok(replies.some((r) => r.retry));
  assert.ok(replies.slice(0, 18).every((r) => r.ackSeq === 0));
});

test('le journal local est sauvegardé avant tout push acquitté', { skip }, async () => {
  const { SyncClient } = await import('../../client/src/engine/syncClient.ts');
  const host = setup();
  const client = await local(config);
  const order = [];
  const socket = {
    connected: true,
    timeout: () => socket,
    emitWithAck: (event, data) => {
      order.push(event);
      return host.request(event.slice(5), data);
    },
  };
  const store = {
    timer: undefined,
    schedule() {
      this.timer ??= 1;
    },
    cancel() {
      this.timer = undefined;
    },
    save() {
      this.cancel();
      order.push('save');
    },
    clear() {},
  };
  const sync = new SyncClient(client, store, socket);
  await sync.flush();
  await sync.play({ type: 'flag_cell', x: 0, y: 0 });
  await sync.flush();
  assert.deepEqual(order.slice(-2), ['save', 'sync:push']);
});

test('salle recréée pendant la coop : le plateau prédit est remplacé par le rejeu du journal', { skip }, async () => {
  const { SyncClient } = await import('../../client/src/engine/syncClient.ts');
  const host = setup();
  const observed = [];
  const client = await local(config, (name) => observed.push(name));
  const socket = {
    connected: true,
    timeout: () => socket,
    emitWithAck: (event, data) => host.request(event.slice(5), data),
    on() {},
  };
  const sync = new SyncClient(client, { schedule() {}, clear() {} }, socket);
  await sync.play({ type: 'click_cell', x: 4, y: 4 });
  await sync.flush();
  const journal = stateHash(client.game);
  // Coop in progress: the predicted board diverges from the journal, then the server restarts.
  client.data.coop = true;
  client.game = createGame(config);
  rooms.clear();
  sync['opened'] = false; // as after a reconnection
  const before = observed.length;
  await sync.flush();
  assert.equal(client.data.coop, false);
  assert.equal(stateHash(client.game), journal);
  assert.equal(stateHash(rooms.get(client.data.roomId).game), journal);
  assert.deepEqual(observed.slice(before), ['init_game', 'sync:room']);
});
