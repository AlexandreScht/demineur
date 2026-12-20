import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emitWithAck, parseAck, MARK_ACK_MS, REVEAL_ACK_MS } from '../src/utils/ackEmit.ts';

// Socket factice : `answer(callback)` joue le rôle du serveur (ou de l'échéance de socket.io).
function fakeSocket({ connected = true, answer } = {}) {
  const sent = [];
  const socket = {
    connected,
    timeouts: [],
    timeout(ms) {
      socket.timeouts.push(ms);
      return { emit: (event, payload, callback) => { sent.push({ event, payload }); answer?.(callback); } };
    },
  };
  return { socket, sent };
}

test('l’accusé du serveur : ok, refus avec raison, ou accusé vide (= ok)', () => {
  assert.deepEqual(parseAck({ ok: true }), { ok: true });
  assert.deepEqual(parseAck(undefined), { ok: true });
  assert.deepEqual(parseAck(null), { ok: true });
  assert.deepEqual(parseAck({ ok: false }), { ok: false });
  assert.deepEqual(parseAck({ ok: false, reason: 'IGNORED' }), { ok: false, reason: 'IGNORED' });
  assert.deepEqual(parseAck({ ok: false, reason: 12 }), { ok: false });
});

test('émet l’événement et la charge, avec l’échéance demandée', async () => {
  const { socket, sent } = fakeSocket({ answer: callback => callback(null, { ok: true }) });
  const result = await emitWithAck(socket, 'flag_cell', { x: 1, y: 2, mark: 1 }, 1234);
  assert.deepEqual(result, { ok: true });
  assert.deepEqual(sent, [{ event: 'flag_cell', payload: { x: 1, y: 2, mark: 1 } }]);
  assert.deepEqual(socket.timeouts, [1234]);
});

test('échéance par défaut : courte pour une marque, plus large pour une révélation', async () => {
  const { socket } = fakeSocket({ answer: callback => callback(null) });
  await emitWithAck(socket, 'x', {});
  assert.deepEqual(socket.timeouts, [MARK_ACK_MS]);
  assert.ok(REVEAL_ACK_MS > MARK_ACK_MS);
});

test('refus du serveur : ok false avec la raison', async () => {
  const { socket } = fakeSocket({ answer: callback => callback(null, { ok: false, reason: 'START_LOCKED' }) });
  assert.deepEqual(await emitWithAck(socket, 'versus:ms_flag', {}), { ok: false, reason: 'START_LOCKED' });
});

test('pas d’accusé (serveur ancien, coupure) : l’échéance de socket.io donne timeout', async () => {
  const { socket } = fakeSocket({ answer: callback => callback(new Error('operation has timed out')) });
  assert.deepEqual(await emitWithAck(socket, 'hex:flag', {}), { ok: false, timeout: true });
});

test('hors ligne : rien n’est émis, aucune mise en tampon', async () => {
  const { socket, sent } = fakeSocket({ connected: false, answer: callback => callback(null, { ok: true }) });
  assert.deepEqual(await emitWithAck(socket, 'flag_cell', {}), { ok: false, offline: true });
  assert.deepEqual(sent, []);
  assert.deepEqual(socket.timeouts, []);
});
