// Non-régression de la revue adverse : charges mal formées, bornes, ordre init / SQL, pool de workers.
const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const path = require('node:path');

// Écritures SQL suspendues à la demande : `hold()` fait attendre les suivantes jusqu'à `release()`.
let held = null;
const hold = () => {
  let release;
  held = { promise: new Promise((r) => { release = r; }), release: () => { held = null; release(); } };
  return held;
};
const sql = () => (held ? held.promise : Promise.resolve());
const fakeDb = {
  select: () => ({ from: () => ({ where: () => sql().then(() => []) }) }),
  update: () => ({ set: () => ({ where: () => sql() }) }),
};
require('../db').db = fakeDb;

const { guardSocket, installProcessGuards } = require('../safeSocket');
const { registerMinesweeperHandlers } = require('../handlers/minesweeper');
const { registerHexcellsHandlers } = require('../handlers/hexcells');
const { rooms, createRoom, getLiveRoom, addMember } = require('../rooms');
const { createFakeNetwork } = require('./helpers/fakeNetwork');
const { sanitizeVersusConfig } = require('../versus/match');
const { WorkerPool } = require('../workers/pool');
const MinesweeperGame = require('../gameLogic');

afterEach(() => {
  rooms.clear();
  held?.release();
});

const ctx = {
  accKey: (p, t) => `${p}#${t}`,
  notifyFriendsAboutMe() {},
  getDifficultyPreset: () => ({ rows: 10, cols: 10, mines: 15 }),
  db: fakeDb,
};
const register = (io, socket) => {
  registerMinesweeperHandlers(io, socket, ctx);
  registerHexcellsHandlers(io, socket, ctx);
};
const tick = () => new Promise((r) => setImmediate(r));

function network() {
  const net = createFakeNetwork();
  const connect = (id, account = null) => net.connect(id, { account, handlers: [register] });
  return { net, connect };
}

async function msRoom(socket, extra = {}) {
  await socket.receive('create_room', { difficulty: 'easy', mode: 'classic', noGuess: false, ...extra });
  return socket.events('room_created')[0].payload;
}

test('guardSocket : exception ou rejet d’un listener → journalisé, ack INTERNAL une seule fois', async () => {
  const listeners = {};
  const logged = [];
  const socket = guardSocket({ on: (event, fn) => (listeners[event] = fn) }, (...args) => logged.push(args));
  socket.on('sync', () => {
    throw new TypeError('boom');
  });
  socket.on('async', async (_payload, ack) => {
    ack({ ok: true });
    throw new Error('après l’ack');
  });
  socket.on('noack', async ({ roomId }) => roomId);
  const acks = [];
  assert.doesNotThrow(() => listeners.sync(null, (r) => acks.push(r)));
  listeners.async({}, (r) => acks.push(r));
  listeners.noack(null);
  await tick();
  assert.deepEqual(acks, [{ ok: false, reason: 'INTERNAL' }, { ok: true }]);
  assert.equal(logged.length, 3);
});

test('installProcessGuards : erreurs globales journalisées sans arrêter le processus', () => {
  const proc = new EventEmitter();
  const logged = [];
  installProcessGuards(proc, (...args) => logged.push(args));
  proc.emit('uncaughtException', new Error('timer'));
  proc.emit('unhandledRejection', new Error('promesse'));
  assert.equal(logged.length, 2);
});

test('Démineur : coordonnées non entières, salle Hexcells et charges nulles refusées sans exception', async () => {
  const { connect } = network();
  const host = connect('A');
  const roomId = await msRoom(host);
  await host.receive('hex:create_room', { preset: 'easy' });
  const hexId = host.events('hex:room_created')[0].payload.roomId;
  const acks = [];
  const ack = (r) => acks.push(r);
  assert.doesNotThrow(() => host.receive('flag_cell', { roomId, x: 0.5, y: 1 }, ack));
  assert.doesNotThrow(() => host.receive('scan_cell', { roomId, x: 0, y: 1.5 }, ack));
  assert.doesNotThrow(() => host.receive('scan_cell', { roomId: hexId, x: 1, y: 1 }, ack));
  await assert.doesNotReject(async () => host.receive('click_cell', { roomId, x: 1, y: 0.25 }, ack));
  await assert.doesNotReject(async () => host.receive('click_cell', { roomId: hexId, x: 1, y: 1 }, ack));
  assert.deepEqual(acks.map((a) => a.reason), ['INVALID', 'INVALID', 'NOT_FOUND', 'INVALID', 'NOT_FOUND']);
  for (const event of ['cursor_move', 'cursor_leave']) assert.doesNotThrow(() => host.receive(event, null));
  for (const event of ['restart_game', 'create_room', 'join_room', 'leave_room']) {
    await assert.doesNotReject(async () => host.receive(event, null), event);
  }
});

test('Hexcells : charges nulles refusées sans exception, réglages hors bornes ignorés', async () => {
  const { connect } = network();
  const host = connect('A');
  for (const event of ['hex:hint', 'hex:cursor_move', 'hex:cursor_leave']) {
    assert.doesNotThrow(() => host.receive(event, null), event);
  }
  for (const event of ['hex:restart', 'hex:create_room']) {
    await assert.doesNotReject(async () => host.receive(event, null), event);
  }
  host.drain();
  await host.receive('hex:create_room', { settings: { cols: 41, rows: 2, mineDensity: 5, holeDensity: 0 } });
  const { roomId } = host.events('hex:room_created')[0].payload;
  const { game } = getLiveRoom(roomId);
  assert.deepEqual([game.cols, game.rows, game.settings.mineDensity, game.settings.holeDensity], [15, 12, 0.22, 0]);
});

test('create_room custom : dimensions et mines hors bornes ramenées dans celles de createGame', async () => {
  const { connect } = network();
  const host = connect('A');
  const roomId = await msRoom(host, { difficulty: 'custom', rows: 60, cols: 3.5, mines: 9999 });
  const { game } = getLiveRoom(roomId);
  assert.deepEqual([game.rows, game.cols, game.minesCount], [16, 16, 255]);
});

test('join_room : init envoyée avant l’écriture SQL, fantôme retiré de la salle Socket.IO', async () => {
  const { connect } = network();
  const host = connect('A', { pseudo: 'a', tag: 'T' });
  const roomId = await msRoom(host);
  const ghost = connect('G1', { pseudo: 'b', tag: 'T' });
  await ghost.receive('join_room', roomId);
  const fresh = connect('G2', { pseudo: 'b', tag: 'T' });
  hold();
  const joining = fresh.receive('join_room', roomId);
  assert.equal(fresh.events('init_game').length, 1, 'init avant la fin de la requête SQL');
  assert.equal(fresh.events('init_game')[0].payload.role, 'P2');
  held.release();
  await joining;
  ghost.drain();
  host.receive('flag_cell', { roomId, x: 0, y: 0 });
  assert.equal(ghost.events('update_grid').length, 0, 'l’onglet remplacé ne reçoit plus la salle');
  assert.equal(fresh.events('update_grid').length, 1);
});

test('restart_game : identité de partie dans init_game, retour solo et init avant l’attente SQL', async () => {
  const { connect } = network();
  const host = connect('A', { pseudo: 'a', tag: 'T' });
  const roomId = await msRoom(host);
  const init = host.events('init_game')[0].payload;
  assert.deepEqual([init.roomId, init.gameId, init.won], [roomId, 1, false]);
  const room = getLiveRoom(roomId);
  Object.assign(room, { authority: 'server', hostId: 'A', lastSeq: 4 });
  host.drain();
  hold();
  const restarting = host.receive('restart_game', { roomId });
  const names = host.drain().map((m) => m.event);
  assert.ok(names.includes('sync:authority'), 'retour solo sans attendre la base');
  assert.equal(room.authority, 'client');
  assert.ok(names.includes('init_game'));
  held.release();
  await restarting;
  // Une victoire manquée pendant une coupure est annoncée par l'init de reprise.
  const won = new MinesweeperGame(2, 2, 1);
  won.initializeEmptyGrid();
  won.grid[0][0].isMine = true;
  won.calculateNumbers();
  won.isGenerated = true;
  for (const cell of won.grid.flat()) cell.isOpen = !cell.isMine;
  const wonRoom = createRoom({ id: 'WON', game: won });
  wonRoom.gameNo = 3;
  const late = connect('P2', { pseudo: 'c', tag: 'T' });
  await late.receive('join_room', 'WON');
  const payload = late.events('init_game')[0].payload;
  assert.deepEqual([payload.gameId, payload.won], [3, true]);
});

test('Versus : preset surchargé borné comme une partie custom, réglages Hexcells bornés', () => {
  const ms = sanitizeVersusConfig({ minesweeperConfig: { difficulty: 'easy', rows: 1000, cols: 41 } }).minesweeperConfig;
  assert.deepEqual([ms.rows, ms.cols], [10, 10]);
  const hex = sanitizeVersusConfig({ gameType: 'hexcells', hexSettings: { preset: 'easy', cols: 100000, rows: 9 } });
  assert.deepEqual([hex.hexSettings.cols, hex.hexSettings.rows], [11, 9]);
});

const SLEEP_WORKER = path.join(__dirname, 'helpers', 'sleepWorker.js');

test('pool : file plafonnée, tâche de fond évincée par une tâche interactive', async () => {
  const pool = new WorkerPool({ size: 1, workerPath: SLEEP_WORKER, maxQueue: 2, timeoutMs: 5000 });
  try {
    const running = pool.runTask('t', { ms: 50, tag: 'run' });
    const background = pool.runTask('t', { tag: 'bg' }, { priority: -1 });
    const queued = pool.runTask('t', { tag: 'q' });
    const interactive = pool.runTask('t', { tag: 'i' });
    await assert.rejects(background, /queue full/);
    await assert.rejects(pool.runTask('t', { tag: 'x' }), /queue full/);
    assert.deepEqual(await Promise.all([running, queued, interactive]), ['run', 'q', 'i']);
  } finally {
    await pool.shutdown();
  }
});

test('pool : une tâche annulée quitte la file, l’attente compte dans l’échéance', async () => {
  const pool = new WorkerPool({ size: 1, workerPath: SLEEP_WORKER, timeoutMs: 5000 });
  try {
    const running = pool.runTask('t', { ms: 150, tag: 'run' });
    const controller = new AbortController();
    const stale = pool.runTask('t', { tag: 'stale' }, { signal: controller.signal });
    controller.abort();
    await assert.rejects(stale, /aborted/);
    assert.equal(pool.queue.length, 0);
    const late = pool.runTask('t', { tag: 'late' }, { timeoutMs: 60 });
    await assert.rejects(late, /timeout/);
    assert.equal(await running, 'run', 'la tâche en cours n’est pas touchée');
  } finally {
    await pool.shutdown();
  }
});

test('Versus : un précalcul encore en file est retiré quand le salon l’abandonne', async () => {
  const { VersusMatch } = require('../versus/match');
  const signals = [];
  const match = new VersusMatch({
    roomId: 'V', hostKey: 'h', config: { format: 'infinite' }, masterSeed: 'seed',
    runTask: (_type, _payload, opts) => {
      signals.push(opts.signal);
      return new Promise(() => {});
    },
  });
  void match.prefetchBoard(0);
  match._cancelPrefetch();
  assert.equal(signals[0].aborted, true);
});
