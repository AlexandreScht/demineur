// Refus de synchronisation : une limite est passagère (B4), une autre fenêtre propriétaire se récupère (B2).
import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { SyncClient } from '../src/engine/syncClient.ts';
import { LocalRoom } from '../src/engine/localRoom.ts';
import { LocalStore, newGame } from '../src/engine/localStore.ts';

globalThis.window ??= { addEventListener() {}, removeEventListener() {} };
const flush = () => new Promise((resolve) => setImmediate(resolve));
let current;
afterEach(() => {
  current?.stop();
  mock.timers.reset();
});

function client(replies) {
  mock.timers.enable({ apis: ['setTimeout'] });
  const requests = [];
  const events = [];
  const map = new Map();
  const storage = { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, v), removeItem: (k) => map.delete(k) };
  const socket = {
    connected: true,
    on() {},
    off() {},
    timeout: () => ({
      emitWithAck: async (event, extra) => {
        requests.push(event);
        const next = replies.shift();
        if (next) return next;
        return event === 'sync:push' ? { ackSeq: extra.actions.at(-1).seq } : { roomId: 'R1', ackSeq: 0, authority: 'client' };
      },
    }),
  };
  const room = new LocalRoom(newGame({ difficulty: 'easy', hp: 3, mode: 'classic' }, 'tab'),
    (name, payload) => events.push([name, payload]));
  current = new SyncClient(room, new LocalStore('a#T', storage), socket);
  current.start();
  const tick = async (ms) => { mock.timers.tick(ms); await flush(); await flush(); };
  return { sync: current, requests, events, tick };
}

const errors = (events) => events.filter(([name]) => name === 'error').map(([, message]) => message);

test('limite atteinte : la partie reste jouable, un seul message, nouvel essai plus tard', async () => {
  const { sync, requests, events, tick } = client([{ conflict: 'limit' }, { conflict: 'limit' }]);
  await tick(0);
  assert.equal(sync.readonlyMode, false);
  assert.equal(errors(events).length, 1);
  sync.play({ type: 'flag_cell', x: 0, y: 0 });
  await tick(250);
  assert.equal(requests.length, 1, 'pas d’essai à chaque coup');
  await tick(10000);
  await tick(10000);
  assert.equal(requests.length >= 3, true, `${requests}`);
  assert.equal(errors(events).length, 1);
  assert.equal(events.some(([name]) => name === 'sync:elsewhere'), false);
});

test('partie tenue par un autre onglet : lecture seule, avec une porte de sortie', async () => {
  const { sync, events, tick } = client([{ conflict: 'writer' }]);
  await tick(0);
  assert.equal(sync.readonlyMode, true);
  assert.equal(events.filter(([name]) => name === 'sync:elsewhere').length, 1);
});

test('journal refusé : lecture seule, sans « Reprendre ici »', async () => {
  const { sync, events, tick } = client([{ conflict: 'invalid' }]);
  await tick(0);
  assert.equal(sync.readonlyMode, true);
  assert.deepEqual(errors(events), ['Journal invalide']);
});
