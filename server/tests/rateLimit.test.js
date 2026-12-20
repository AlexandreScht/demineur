const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createIntervalGate, createWindowLimiter, pruneRateMap, startRatePurge } = require('../rateLimit');

test('createIntervalGate laisse passer le premier appel puis ignore ceux trop rapprochés', () => {
  let t = 1000;
  const allow = createIntervalGate(40, () => t);

  assert.equal(allow(), true);
  t += 10;
  assert.equal(allow(), false);
  t += 29;
  assert.equal(allow(), false);
  t += 1;
  assert.equal(allow(), true);
  t += 39;
  assert.equal(allow(), false);
});

test('createIntervalGate : un appel ignoré ne repousse pas la fenêtre', () => {
  let t = 0;
  const allow = createIntervalGate(40, () => t);

  assert.equal(allow(), true);
  t = 30;
  assert.equal(allow(), false);
  t = 40;
  assert.equal(allow(), true);
});

test('createIntervalGate repart si l’horloge recule', () => {
  let t = 5000;
  const allow = createIntervalGate(40, () => t);

  assert.equal(allow(), true);
  t = 100;
  assert.equal(allow(), true);
  t = 110;
  assert.equal(allow(), false);
});

test('createIntervalGate garde un état par instance', () => {
  const t = 0;
  const a = createIntervalGate(40, () => t);
  const b = createIntervalGate(40, () => t);

  assert.equal(a(), true);
  assert.equal(b(), true);
  assert.equal(a(), false);
  assert.equal(b(), false);
});

test('pruneRateMap retire les horodatages expirés et supprime la clé quand il n’en reste aucun', () => {
  const map = new Map([
    ['vieux', [100, 200]],
    ['mixte', [100, 900, 950]],
    ['récent', [980]],
  ]);

  const removed = pruneRateMap(map, 500, 1000);

  assert.equal(removed, 1);
  assert.equal(map.has('vieux'), false);
  assert.deepEqual(map.get('mixte'), [900, 950]);
  assert.deepEqual(map.get('récent'), [980]);
});

test('pruneRateMap utilise la même borne que le filtre des handlers (now - t < window)', () => {
  const map = new Map([['limite', [500]]]);

  pruneRateMap(map, 500, 1000);

  assert.equal(map.has('limite'), false);
});

test('pruneRateMap supprime aussi une entrée vide ou invalide', () => {
  const map = new Map([['vide', []], ['null', null]]);

  pruneRateMap(map, 500, 1000);

  assert.equal(map.size, 0);
});

test('startRatePurge purge périodiquement chaque map avec sa fenêtre et ne retient pas le process', async () => {
  const short = new Map([['a', [Date.now() - 1000]]]);
  const long = new Map([['b', [Date.now() - 1000]]]);

  const timer = startRatePurge([[short, 100], [long, 60_000]], 10);
  try {
    assert.equal(typeof timer.hasRef, 'function');
    assert.equal(timer.hasRef(), false);
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal(short.has('a'), false);
    assert.equal(long.has('b'), true);
  } finally {
    clearInterval(timer);
  }
});

test('createWindowLimiter : au plus max appels par fenêtre, puis nouvelle fenêtre', () => {
  let t = 0;
  const allow = createWindowLimiter(2, 1000, () => t);
  assert.equal(allow(), true);
  assert.equal(allow(), true);
  assert.equal(allow(), false);
  t = 999;
  assert.equal(allow(), false);
  t = 1000;
  assert.equal(allow(), true);
});
