'use strict';
// Worker de test du pool : répond { id } après `payload.ms` millisecondes.
const { parentPort } = require('node:worker_threads');

parentPort.on('message', ({ id, payload }) => {
  setTimeout(() => parentPort.postMessage({ id, ok: true, result: payload.tag ?? id }), payload.ms ?? 0);
});
