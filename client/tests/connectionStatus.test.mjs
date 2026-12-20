import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PING_INTERVAL_MS, PING_TIMEOUT_MS, connectionLabel, connectionLevel,
} from '../src/utils/connectionStatus.ts';

const online = latency => ({ connected: true, latency });

test('vert sous 150 ms, ambre sous 400 ms, rouge au-delà (bornes comprises côté supérieur)', () => {
  assert.equal(connectionLevel(online(0)), 'good');
  assert.equal(connectionLevel(online(149.9)), 'good');
  assert.equal(connectionLevel(online(150)), 'warn');
  assert.equal(connectionLevel(online(399.9)), 'warn');
  assert.equal(connectionLevel(online(400)), 'bad');
  assert.equal(connectionLevel(online(PING_TIMEOUT_MS)), 'bad');
});

test('hors ligne, quelle que soit la dernière latence ; inconnu avant la première mesure', () => {
  assert.equal(connectionLevel({ connected: false, latency: 20 }), 'offline');
  assert.equal(connectionLevel({ connected: false, latency: null }), 'offline');
  assert.equal(connectionLevel(online(null)), 'unknown');
});

test('libellés affichés dans la pastille', () => {
  assert.equal(connectionLabel(online(42.4)), '42 ms');
  assert.equal(connectionLabel(online(310)), '310 ms');
  assert.equal(connectionLabel(online(PING_TIMEOUT_MS)), 'Réseau lent');
  assert.equal(connectionLabel(online(null)), 'Connexion…');
  assert.equal(connectionLabel({ connected: false, latency: null }), 'Hors ligne');
});

test('le ping part toutes les 5 s avec un délai de réponse de 3 s', () => {
  assert.equal(PING_INTERVAL_MS, 5000);
  assert.equal(PING_TIMEOUT_MS, 3000);
});
