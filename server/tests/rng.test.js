// rng.js universel (sans node:crypto/Buffer) : mêmes valeurs qu'avant.
// tests/golden/rng.json a été généré AVEC l'ancienne implémentation (randomBytes + Buffer.from).
const { test, mock } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRng, randomSeed } = require('../rng');

const golden = JSON.parse(fs.readFileSync(path.join(__dirname, 'golden', 'rng.json'), 'utf8'));

test('doré : createRng(chaîne) = valeurs de l\'ancienne implémentation (>= 1000 chaînes)', () => {
  assert.ok(golden.strings.length >= 1000, `seulement ${golden.strings.length} chaînes`);
  for (const [seed, expected] of golden.strings) {
    const rng = createRng(seed);
    assert.deepEqual([rng(), rng(), rng()], expected, `graine ${JSON.stringify(seed)}`);
  }
});

test('doré : createRng(nombre) = valeurs de l\'ancienne implémentation', () => {
  for (const [seed, expected] of golden.numbers) {
    const rng = createRng(seed);
    assert.deepEqual([rng(), rng(), rng()], expected, `graine ${seed}`);
  }
});

test('le hash de graine suit les octets UTF-8 (Buffer.from) y compris surrogates isolés', () => {
  const fnv = bytes => {
    let h = 0x811c9dc5;
    for (const b of bytes) h = Math.imul(h ^ b, 0x01000193);
    return h >>> 0;
  };
  for (const s of ['', 'abc', 'Démineur', '日本語', '🙂', 'a\ud800b', '\udc00']) {
    const viaBuffer = createRng(fnv(Buffer.from(s, 'utf8')));
    const viaString = createRng(s);
    assert.equal(viaString(), viaBuffer(), JSON.stringify(s));
  }
});

test('randomSeed : entier 32 bits non signé issu de crypto.getRandomValues', () => {
  const stub = mock.method(globalThis.crypto, 'getRandomValues', arr => {
    arr[0] = 0xdeadbeef;
    return arr;
  });
  try {
    assert.equal(randomSeed(), 0xdeadbeef);
    assert.equal(stub.mock.callCount(), 1);
  } finally {
    stub.mock.restore();
  }
  for (let i = 0; i < 50; i++) {
    const v = randomSeed();
    assert.ok(Number.isInteger(v) && v >= 0 && v <= 0xffffffff);
  }
  assert.ok(new Set(Array.from({ length: 20 }, randomSeed)).size > 1);
});

test('createRng sans graine utilise randomSeed (déterministe si getRandomValues est figé)', () => {
  const stub = mock.method(globalThis.crypto, 'getRandomValues', arr => {
    arr[0] = 42;
    return arr;
  });
  try {
    const a = createRng();
    const b = createRng(42);
    assert.equal(a(), b());
  } finally {
    stub.mock.restore();
  }
});

test('rng.js n\'importe aucun module Node (universel navigateur / worker)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'rng.js'), 'utf8').replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(src, /require\(|node:|Buffer/);
});
