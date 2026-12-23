// Synchronisation d'une partie Hexcells locale : rejeu strict côté serveur, version des règles, passage en coop.
const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
require('../db').db = {
  select: () => ({ from: () => ({ where: async () => [] }) }),
  update: () => ({ set: () => ({ where: async () => {} }) }),
};
const pool = require('../workers/pool');
const realRunTask = pool.runTask;
const {
  createHexGame, revealCell, nextLevel, hintResult, restartGame, hexHash, replayBatch,
} = require('../engine/hexRoom');
pool.runTask = async (type, payload) => replayBatch(payload);
const { engineVersion } = require('../engine/version');
const { createRng } = require('../hexGameLogic');
const { registerSyncHandlers } = require('../handlers/sync');
const { registerHexcellsHandlers, handleHexJoin } = require('../handlers/hexcells');
const { rooms } = require('../rooms');

const sockets = new Map();
let clock = 0;
function setup(id = 'host') {
  const events = [];
  const listeners = {};
  const socket = {
    id,
    userAccount: { pseudo: id, tag: 'A' },
    rooms: new Set([id]),
    connected: true,
    timeout: () => ({ emitWithAck: async () => true }),
    join(r) { this.rooms.add(r); },
    leave(r) { this.rooms.delete(r); },
    emit: (name, payload) => events.push({ name, payload }),
    on: (event, fn) => { listeners[event] = fn; },
    to: () => ({ emit: () => {} }),
  };
  sockets.set(id, socket);
  const io = {
    to: (target) => ({
      emit: (name, payload) => {
        for (const s of sockets.values()) if (s.id === target || s.rooms.has(target)) s.emit(name, payload);
      },
    }),
    sockets: { sockets },
  };
  const ctx = { accKey: (p) => p, notifyFriendsAboutMe() {}, now: () => (clock += 100) };
  registerSyncHandlers(io, socket, ctx);
  registerHexcellsHandlers(io, socket, ctx);
  const request = (event, data) => new Promise((resolve) => listeners['sync:' + event](
    { gameId: 'hex', writer: 'tab', kind: 'hex', engine: engineVersion(), config: config('g'), ...data }, resolve));
  return { events, listeners, request, socket, io, ctx };
}
afterEach(() => {
  rooms.clear();
  sockets.clear();
});

const config = (seed) => ({
  mode: 'infinite', seed,
  settings: { cols: 7, rows: 6, holeDensity: 0.1, mineDensity: 0.18, mistakesAllowed: 8, hintsCount: 3 },
});

// Une partie locale au hasard et son journal numéroté, comme le produit le client.
function play(seed, steps) {
  const random = createRng(`joueur:${seed}`);
  const pick = (list) => list[Math.floor(random() * list.length)];
  let game = createHexGame(config(seed));
  const log = [];
  for (let i = 0; i < steps; i++) {
    const closed = game.grid.flat().filter((c) => c.active && !c.revealed);
    const roll = random();
    let action;
    // « won » en Infini : niveau suivant entièrement ouvert dès sa génération (cas rare du moteur).
    if (game.state === 'lost' || game.state === 'won' || roll < 0.02) {
      action = { k: 'r', s: `${seed}-${i}` };
      game = restartGame(game, action.s);
    } else if (roll < 0.6) {
      const cell = pick(closed.filter((c) => !c.flagged && !c.questioned && (!c.isMine || random() < 0.1)));
      if (!cell) continue;
      action = { k: 'c', col: cell.col, row: cell.row };
      if (revealCell(game, cell.col, cell.row).won) nextLevel(game);
    } else if (roll < 0.9) {
      const cell = pick(closed.filter((c) => !c.autoFlagged));
      if (!cell) continue;
      action = { k: 'f', col: cell.col, row: cell.row, m: Math.floor(random() * 3) };
      game.toggleFlag(action.col, action.row, action.m);
    } else {
      action = { k: 'h' };
      if (hintResult(game).none) continue;
    }
    log.push({ ...action, seq: log.length + 1, t: i });
  }
  return { game, log };
}

async function pushAll(host, roomId, log, gameId = 'hex') {
  for (let from = 0; from < log.length; from += 32) {
    const actions = log.slice(from, from + 32);
    assert.deepEqual(await host.request('push', { roomId, gameId, actions }), { ackSeq: actions.at(-1).seq });
  }
}

test('ouverture puis journal : le serveur a exactement la partie du client', async () => {
  const host = setup();
  const opened = await host.request('open');
  assert.equal(opened.authority, 'client');
  const { game, log } = play('g', 80);
  await pushAll(host, opened.roomId, log);
  const room = rooms.get(opened.roomId);
  assert.equal(room.gameType, 'hexcells');
  assert.equal(hexHash(room.game), hexHash(game));
  assert.deepEqual(await host.request('push', { roomId: opened.roomId, actions: log.slice(-3) }), { ackSeq: log.length });
});

test('autre version des règles : refus, la partie locale continue', async () => {
  const host = setup();
  assert.deepEqual(await host.request('open', { engine: 'ancienne' }), { conflict: 'version' });
  assert.equal(rooms.size, 0);
});

test('action sans effet, restart sans graine ou base de checkpoint : refusés sans mutation', async () => {
  const host = setup();
  const { roomId } = await host.request('open');
  const before = hexHash(rooms.get(roomId).game);
  for (const action of [{ k: 'h' }, { k: 'r' }, { k: 'c', col: 99, row: 0 }]) {
    assert.deepEqual(await host.request('push', { roomId, actions: [{ seq: 1, ...action }] }), { conflict: 'invalid' });
  }
  assert.equal(hexHash(rooms.get(roomId).game), before);
  assert.deepEqual(await host.request('open', { gameId: 'autre', config: {} }), { conflict: 'invalid' });
});

test('500 parties : aucun lot refusé, même état', async () => {
  for (let n = 0; n < 500; n++) {
    const host = setup(`h${n}`);
    const { game, log } = play(`f${n}`, 40);
    const { roomId } = await host.request('open', { gameId: `j${n}`, config: config(`f${n}`) });
    await pushAll(host, roomId, log, `j${n}`);
    assert.equal(hexHash(rooms.get(roomId).game), hexHash(game), `partie ${n}`);
    rooms.clear();
    sockets.clear();
  }
});

test('un invité : le serveur reprend la main après vérification de l’empreinte', async () => {
  const host = setup();
  const guest = setup('guest');
  const { roomId } = await host.request('open');
  const { game, log } = play('g', 40);
  await pushAll(host, roomId, log);
  // Coup d'un non-membre sur une salle tenue en local : ignoré.
  let refused;
  guest.listeners['hex:reveal']({ roomId, col: 0, row: 0 }, (r) => (refused = r));
  await new Promise((r) => setImmediate(r));
  assert.equal(refused.ok, false);
  const joining = handleHexJoin(host.io, guest.socket, guest.ctx, { roomId });
  await new Promise((r) => setImmediate(r));
  assert.ok(host.events.some((e) => e.name === 'sync:handoff_request'));
  const reply = await host.request('handoff', { roomId, lastSeq: log.length, hash: hexHash(game) });
  assert.deepEqual(reply, { authority: 'server' });
  assert.equal(await joining, true);
  assert.equal(rooms.get(roomId).authority, 'server');
  for (const who of [host, guest]) assert.ok(who.events.some((e) => e.name === 'hex:init_game'), who.socket.id);
  assert.ok(host.events.some((e) => e.name === 'sync:authority' && e.payload.authority === 'server'));
  // Une réouverture de l'hôte après coupure reçoit la vue du serveur.
  host.events.length = 0;
  const again = await host.request('restore', { roomId });
  assert.equal(again.authority, 'server');
  assert.ok(host.events.some((e) => e.name === 'hex:init_game'));
});

test('le worker réel rejoue un lot', async () => {
  pool.runTask = realRunTask;
  try {
    const host = setup();
    const { roomId } = await host.request('open');
    const { game, log } = play('g', 20);
    await pushAll(host, roomId, log);
    assert.equal(hexHash(rooms.get(roomId).game), hexHash(game));
  } finally {
    pool.runTask = async (type, payload) => replayBatch(payload);
    await pool.shutdown();
  }
});
