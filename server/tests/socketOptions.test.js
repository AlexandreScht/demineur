const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { Server } = require('socket.io');
const socketOptions = require('../socketOptions');

test('socketOptions : compression par seuil, heartbeat défini, transports non forcés', () => {
  assert.equal(socketOptions.perMessageDeflate.threshold, 1024);
  assert.ok(socketOptions.pingInterval > 0);
  assert.ok(socketOptions.pingTimeout > 0);
  assert.equal('transports' in socketOptions, false);
  assert.deepEqual(socketOptions.cors, { origin: '*', methods: ['GET', 'POST'] });
});

test('un Server construit avec socketOptions applique les options et garde polling + websocket', async () => {
  const httpServer = http.createServer();
  const io = new Server(httpServer, socketOptions);
  try {
    assert.equal(io.engine.opts.perMessageDeflate.threshold, 1024);
    assert.equal(io.engine.opts.pingInterval, socketOptions.pingInterval);
    assert.equal(io.engine.opts.pingTimeout, socketOptions.pingTimeout);
    assert.deepEqual(io.engine.opts.transports, ['polling', 'websocket']);
  } finally {
    await new Promise(resolve => io.close(resolve));
  }
});
