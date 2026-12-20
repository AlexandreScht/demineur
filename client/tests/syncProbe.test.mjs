import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SyncClient } from '../src/engine/syncClient.ts';
import { LocalRoom } from '../src/engine/localRoom.ts';
import { newGame } from '../src/engine/localStore.ts';

test('sync:probe : seul l’onglet qui joue la partie répond vrai, plus après stop', () => {
  globalThis.window ??= { addEventListener() {}, removeEventListener() {} };
  const listeners = {};
  const socket = {
    connected: false,
    on: (e, fn) => (listeners[e] = fn),
    off: (e) => delete listeners[e],
  };
  const room = new LocalRoom(newGame({ difficulty: 'easy', hp: 3, mode: 'classic' }, 'tab'), () => {});
  const sync = new SyncClient(room, { schedule() {}, cancel() {}, clear() {} }, socket);
  sync.start();
  const answer = (gameId) => {
    let value;
    listeners['sync:probe']?.({ gameId }, (v) => (value = v));
    return value;
  };
  assert.equal(answer(room.data.gameId), true);
  assert.equal(answer('autre'), false);
  sync.stop();
  assert.equal(listeners['sync:probe'], undefined);
});
