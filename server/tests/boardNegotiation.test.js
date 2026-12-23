'use strict';
// Négociation du mode local (Versus chez le client) : le client annonce la version de son moteur dans l'auth de
// connexion (`board`). Égale à celle du serveur : mode local. Sinon : protocole actuel, trames identiques.

const { test, mock } = require('node:test');
const assert = require('node:assert/strict');
const { engineVersion } = require('../engine/version');
const { socketSupportsBoard, socketIdSupportsBoard } = require('../deltaSupport');

const socketWith = auth => ({ handshake: { auth } });

test('version égale : mode local ; absente, différente ou de mauvais type : protocole actuel', () => {
  const warn = mock.method(console, 'warn', () => {});
  try {
    assert.equal(socketSupportsBoard(socketWith({ deltas: 1, board: engineVersion() })), true);
    for (const auth of [{}, { deltas: 1 }, { board: 'autre' }, { board: 1 }, { board: { v: engineVersion() } }, undefined]) {
      assert.equal(socketSupportsBoard(socketWith(auth)), false, JSON.stringify(auth));
    }
    assert.equal(socketSupportsBoard(undefined), false);
  } finally {
    warn.mock.restore();
  }
});

test('une version différente est journalisée une seule fois par connexion ; sans annonce, rien', () => {
  const warn = mock.method(console, 'warn', () => {});
  try {
    const stale = socketWith({ board: 'x'.repeat(500) });
    socketSupportsBoard(stale);
    socketSupportsBoard(stale);
    socketSupportsBoard(socketWith({ deltas: 1 }));
    assert.equal(warn.mock.callCount(), 1);
    const line = warn.mock.calls[0].arguments.join(' ');
    assert.ok(line.includes(engineVersion()));
    assert.ok(line.length < 200, 'la valeur reçue est tronquée');
  } finally {
    warn.mock.restore();
  }
});

test('socketIdSupportsBoard retrouve la socket par son identifiant', () => {
  const io = { sockets: { sockets: new Map([['a', socketWith({ board: engineVersion() })], ['b', socketWith({})]]) } };
  assert.equal(socketIdSupportsBoard(io, 'a'), true);
  assert.equal(socketIdSupportsBoard(io, 'b'), false);
  assert.equal(socketIdSupportsBoard(io, 'absent'), false);
});
