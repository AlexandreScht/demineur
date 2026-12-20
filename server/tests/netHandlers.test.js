const { test } = require('node:test');
const assert = require('node:assert/strict');
const { registerNetHandlers } = require('../handlers/net');

function connect() {
  const listeners = new Map();
  registerNetHandlers({}, { on: (event, handler) => listeners.set(event, handler) });
  return listeners;
}

test('net:ping répond immédiatement par un ack portant l\'heure du serveur', () => {
  const ping = connect().get('net:ping');
  const acks = [];

  const before = Date.now();
  ping(before, value => acks.push(value));

  assert.equal(acks.length, 1);
  assert.ok(acks[0] >= before && acks[0] <= Date.now());
});

test('net:ping sans ack est ignoré sans erreur', () => {
  const ping = connect().get('net:ping');

  assert.doesNotThrow(() => ping(Date.now()));
  assert.doesNotThrow(() => ping());
  assert.doesNotThrow(() => ping(Date.now(), 'pas une fonction'));
});
