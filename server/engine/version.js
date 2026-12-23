'use strict';
// Liste des sources du moteur copiées vers le client (scripts/sync-engine.mjs) et leur empreinte commune :
// le serveur refuse de synchroniser une partie Hexcells jouée avec une autre version des règles.
// Ce fichier lit le disque : il reste côté serveur.
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const ENGINE_FILES = [
  'rng.js',
  'gameLogic.js',
  'minesweeperSolver.js',
  'solver/constraintEngine.js',
  'hexGameLogic.js',
  'hexSolver.js',
  'hex/geometry.js',
  'hex/shape.js',
  'views.js',
  'limits.js',
  'engine/msRoom.js',
  'engine/compactBoard.js', 'engine/stateHash.js', 'engine/msJournal.js', 'engine/hexRoom.js',
  'engine/boardWire.js', 'engine/versusPlayer.js', 'engine/coopOps.js',
];

const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const versionOf = (hashes) => sha256(ENGINE_FILES.map((rel) => `${rel}:${hashes[rel]}\n`).join('')).slice(0, 16);

let current;
function engineVersion() {
  current ??= versionOf(Object.fromEntries(
    ENGINE_FILES.map((rel) => [rel, sha256(readFileSync(join(__dirname, '..', rel)))]),
  ));
  return current;
}

module.exports = { ENGINE_FILES, sha256, versionOf, engineVersion };
