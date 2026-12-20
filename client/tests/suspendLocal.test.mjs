import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SyncClient } from '../src/engine/syncClient.ts';
import { LocalRoom } from '../src/engine/localRoom.ts';
import { LocalStore, newGame } from '../src/engine/localStore.ts';
import { SuspendedLocal } from '../src/engine/suspendedLocal.ts';

globalThis.window ??= { addEventListener() {}, removeEventListener() {} };

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

function client() {
  const socket = { connected: false, on() {}, off() {} };
  const data = newGame({ difficulty: 'easy', hp: 3, mode: 'classic' }, 'tab');
  data.roomId = 'LOCAL1';
  const room = new LocalRoom(data, () => {});
  const store = new LocalStore('a#T', memoryStorage());
  const sync = new SyncClient(room, store, socket);
  sync.start();
  return { sync, room, store };
}

test('rejoindre une autre salle : la partie locale est sauvegardée et conservée jusqu’à l’init', async () => {
  const { sync, room, store } = client();
  await sync.play({ type: 'flag_cell', x: 0, y: 0 }); // sauvegarde différée de 500 ms
  const suspended = new SuspendedLocal();
  suspended.hold(sync);
  assert.equal(store.read()?.log.length, 1, 'le dernier coup est écrit avant de quitter');
  assert.equal(suspended.abort(), 'LOCAL1', 'échec : la salle locale est à restaurer');
  assert.equal(store.read()?.gameId, room.data.gameId, 'sauvegarde intacte après l’échec');
  suspended.hold(sync);
  suspended.confirm();
  assert.equal(store.read(), null, 'init de la destination reçue : sauvegarde effacée');
  assert.equal(suspended.abort(), null);
});

test('retour en solo avec une base illisible : le client reste tel quel', () => {
  const listeners = {};
  const socket = { connected: false, on: (e, fn) => (listeners[e] = fn), off() {} };
  const errors = [];
  const data = newGame({ difficulty: 'easy', hp: 3, mode: 'classic' }, 'tab');
  data.roomId = 'R';
  data.coop = true;
  data.ackSeq = 7;
  const room = new LocalRoom(data, (name, payload) => name === 'error' && errors.push(payload));
  const game = room.game;
  const sync = new SyncClient(room, new LocalStore('a#T', memoryStorage()), socket);
  sync.start();
  // Niveau 1 généré sans case de départ : refusé par loadSnapshot (revue #14).
  const marks = Array(100).fill(0);
  const base = { seq: 7, board: { rows: 10, cols: 10, mines: 'AAAAAAAAAAAAAA==', given: [], lying: [], start: null, seed: 0 }, marks, counters: { hp: 3, scansAvailable: 1, level: 1 } };
  assert.doesNotThrow(() => listeners['sync:authority']({ roomId: 'R', authority: 'client', seq: 7, base }));
  assert.equal(data.coop, true);
  assert.equal(data.base, undefined);
  assert.equal(room.game, game);
  assert.deepEqual(errors, ['Retour en solo impossible']);
  sync.stop();
});
