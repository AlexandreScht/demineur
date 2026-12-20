// GÉNÉRÉ depuis server/ — ne pas éditer
// Source : server/rng.js — modifier la source puis lancer : node scripts/sync-engine.mjs
// Moteur universel : doit tourner à l'identique dans Node et dans un navigateur / Web Worker
// (pas de node:crypto ni de Buffer — voir scripts/sync-engine.mjs).
function randomSeed() {
  return globalThis.crypto.getRandomValues(new Uint32Array(1))[0];
}

const utf8 = new TextEncoder();

function hashSeed(seed) {
  let hash = 0x811c9dc5;
  for (const byte of utf8.encode(seed)) {
    hash = Math.imul(hash ^ byte, 0x01000193);
  }
  return hash >>> 0;
}

function createRng(seed) {
  let state = (typeof seed === 'string' ? hashSeed(seed) : (seed ?? randomSeed())) >>> 0;

  return function mulberry32() {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), state | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 0x100000000;
  };
}

function randInt(max, rng = Math.random) {
  return max <= 0 ? 0 : Math.floor(rng() * max);
}

function shuffle(arr, rng = Math.random) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = randInt(i + 1, rng);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

module.exports = { hashSeed, createRng, randomSeed, shuffle, randInt };
