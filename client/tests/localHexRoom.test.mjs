// Partie Hexcells locale : jouable sans réseau, journal rejouable à l'identique, synchronisation facultative.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LocalHexRoom } from '../src/engine/localHexRoom.ts';
import { HexSyncClient, hexChannel } from '../src/engine/hexSyncClient.ts';
import { LocalStore, newHexGame, recoverHex, newGame } from '../src/engine/localStore.ts';
import { hexHash, buildNextBoard, restoreHex, revealCell, serializeHex } from '../src/engine/engine/hexRoom.js';
import manifest from '../src/engine/manifest.json' with { type: 'json' };

globalThis.window ??= { addEventListener() {}, removeEventListener() {} };

const config = {
  mode: 'infinite', seed: 'test',
  settings: { cols: 7, rows: 6, holeDensity: 0.1, mineDensity: 0.18, mistakesAllowed: 8, hintsCount: 3 },
};
const flush = () => new Promise((resolve) => setImmediate(resolve));

function memoryStorage() {
  const map = new Map();
  return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k) };
}

// Le worker du navigateur, exécuté sur place.
const worker = async (type, payload) => {
  if (type === 'hex:nextBoard') return { board: buildNextBoard(payload.config, payload.seed) };
  const game = restoreHex(payload.config, structuredClone(payload.state));
  const result = revealCell(game, payload.col, payload.row);
  return structuredClone({ state: serializeHex(game), result });
};

function room(cfg = config, generate = worker) {
  const events = [];
  const local = new LocalHexRoom(newHexGame(cfg, 'tab'), (name, payload) => events.push([name, payload]));
  local.generate = generate;
  return { local, events };
}

const names = (events) => events.map(([name]) => name);
const active = (game) => game.grid.flat().filter((cell) => cell.active);
const safeClosed = (game) => active(game).filter((c) => !c.revealed && !c.isMine && !c.flagged && !c.questioned);
const start = (local) => {
  const cell = active(local.game)[9];
  return local.handle('hex:reveal', { col: cell.col, row: cell.row });
};

test('sans worker ni réseau : ouvrir, marquer, demander une aide, recommencer ; rejeu identique', async () => {
  const { local, events } = room(config, async () => { throw new Error('pas de worker'); });
  local.init();
  assert.deepEqual(names(events), ['hex:init_game']);
  assert.equal(await start(local), true);
  const mine = active(local.game).find((c) => c.isMine && !c.revealed);
  for (let i = 0; i < 3; i++) await local.handle('hex:flag', { col: mine.col, row: mine.row });
  assert.deepEqual(local.data.log.filter((a) => a.k === 'f').map((a) => a.m), [1, 2, 0]);
  assert.equal(await local.handle('hex:flag', { col: -1, row: 0 }), false);
  await local.handle('hex:hint', {});
  assert.ok(names(events).includes('hex:hint_result'));
  const store = new LocalStore('a#b', memoryStorage(), 'hex');
  assert.equal(store.key, 'deminor:hex:v1:a#b');
  store.save(local.data, local.game);
  assert.equal(new LocalStore('a#b', store.storage).read(), null, 'la sauvegarde Démineur est distincte');
  assert.equal(hexHash(await recoverHex(store.read())), hexHash(local.game));
  await assert.rejects(recoverHex({ ...store.read(), engine: 'ancien', hash: 0 }));
  await local.handle('hex:restart', {});
  assert.equal(local.game.isGenerated, false);
  assert.equal(local.data.log.at(-1).k, 'r');
  assert.equal(events.at(-1)[0], 'hex:init_game');
  await start(local);
  assert.equal(hexHash(await recoverHex(local.data)), hexHash(local.game));
});

test('Infini : niveau suivant calculé d’avance, rejeu identique', async () => {
  const { local, events } = room();
  local.init();
  await start(local);
  for (let guard = 0; local.game.level === 1 && guard < 80; guard++) {
    const cell = safeClosed(local.game)[0];
    await local.handle('hex:reveal', { col: cell.col, row: cell.row });
  }
  assert.equal(local.game.level, 2);
  assert.ok(names(events).includes('hex:level_complete'));
  assert.equal(hexHash(await recoverHex(local.data)), hexHash(local.game));
});

test('pendant une génération, les actions suivantes attendent leur tour', async () => {
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const { local } = room(config, async (type, payload) => {
    if (type === 'hex:reveal') await gate;
    return worker(type, payload);
  });
  const first = start(local);
  const cell = active(local.game).at(-1);
  const flag = local.handle('hex:flag', { col: cell.col, row: cell.row, mark: 2 });
  await flush();
  assert.equal(local.busy, true);
  assert.equal(local.data.log.length, 0);
  release();
  assert.equal(await first, true);
  await flag;
  assert.equal(local.data.log[0].k, 'c');
  assert.equal(hexHash(await recoverHex(local.data)), hexHash(local.game));
});

function sync(replies) {
  const sent = [];
  const listeners = {};
  const socket = {
    connected: true,
    on: (event, fn) => (listeners[event] = fn),
    off: (event) => delete listeners[event],
    emit: (event, payload) => sent.push([event, payload]),
    timeout: () => ({
      emit: (event, payload, cb) => { sent.push([event, payload]); cb(null, { ok: true }); },
      emitWithAck: async (event, payload) => {
        sent.push([event, payload]);
        return replies.shift() ?? { retry: true };
      },
    }),
  };
  const errors = [];
  const local = new LocalHexRoom(newHexGame(config, 'tab'), (name, payload) => name === 'error' && errors.push(payload));
  local.generate = worker;
  const client = new HexSyncClient(local, new LocalStore('a#T', memoryStorage(), 'hex'), socket);
  return { local, client, socket, sent, errors, listeners };
}

test('ouverture annoncée avec la version du moteur ; version refusée : la partie continue sans le serveur', async () => {
  const { local, client, sent, errors } = sync([{ conflict: 'version' }]);
  client.start();
  await client.flush();
  const [event, payload] = sent[0];
  assert.equal(event, 'sync:open');
  assert.equal(payload.kind, 'hex');
  assert.equal(payload.engine, manifest.engineVersion);
  assert.equal(client.readonlyMode, false);
  assert.equal(errors.length, 1);
  assert.equal(await start(local), true);
  await client.flush();
  assert.equal(sent.length, 1, 'plus de synchronisation');
  client.stop();
});

test('serveur pas encore à jour (kind refusé) : la partie reste jouable', async () => {
  const { client } = sync([{ conflict: 'writer' }]);
  client.start();
  await client.flush();
  assert.equal(client.readonlyMode, false);
  client.stop();
});

test('canal : solo local sans réseau, puis coop par le serveur', async () => {
  const { local, client, socket, sent } = sync([]);
  socket.connected = false;
  const channel = hexChannel(client, socket);
  client.start();
  const updates = [];
  channel.on('hex:update', (data) => updates.push(data));
  assert.equal(channel.connected, true);
  const cell = active(local.game)[9];
  const reply = await new Promise((resolve) => channel.timeout(1000).emit('hex:reveal',
    { roomId: '', col: cell.col, row: cell.row }, (error, response) => resolve(response)));
  assert.deepEqual(reply, { ok: true });
  assert.equal(updates.length, 1);
  assert.equal(sent.length, 0);
  local.data.coop = true;
  local.data.roomId = 'ABC123';
  assert.equal(channel.connected, false);
  channel.emit('hex:hint', { roomId: '' });
  assert.deepEqual(sent.at(-1), ['hex:hint', { roomId: 'ABC123' }]);
  client.stop();
});

test('le journal Démineur reste celui d’avant', () => {
  assert.equal(newGame({ difficulty: 'easy', hp: 3, mode: 'classic' }, 'tab').kind, 'ms');
});
