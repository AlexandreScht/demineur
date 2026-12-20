#!/usr/bin/env node
// Copie le moteur de jeu (source de vérité : server/) vers le client (client/src/engine/),
// avec les MÊMES chemins relatifs pour que les require('./…') restent valides.
//
//   node scripts/sync-engine.mjs           écrit la copie + client/src/engine/manifest.json
//   node scripts/sync-engine.mjs --check   n'écrit rien, sort en erreur si la copie est périmée
//
// flashGenerator.js n'est volontairement PAS copié : il reste réservé au Versus serveur.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const SRC_DIR = join(ROOT, 'server');
export const DEST_DIR = join(ROOT, 'client', 'src', 'engine');

export const ENGINE_FILES = [
  'rng.js',
  'gameLogic.js',
  'minesweeperSolver.js',
  'solver/constraintEngine.js',
  'hexGameLogic.js',
  'hexSolver.js',
  'hex/geometry.js',
  'hex/shape.js',
  'views.js',
  'engine/msRoom.js',
  'engine/compactBoard.js', 'engine/stateHash.js', 'engine/msJournal.js',
];

export const HEADER_LINE = '// GÉNÉRÉ depuis server/ — ne pas éditer';
export const header = rel => `${HEADER_LINE}\n// Source : server/${rel} — modifier la source puis lancer : node scripts/sync-engine.mjs\n`;

const sha256 = buf => createHash('sha256').update(buf).digest('hex');

// Contenu attendu de la copie et du manifeste, calculé depuis les sources (sans rien écrire).
export function buildEngine() {
  const files = ENGINE_FILES.map(rel => {
    const source = readFileSync(join(SRC_DIR, rel));
    return { rel, source, copy: Buffer.concat([Buffer.from(header(rel), 'utf8'), source]), sha256: sha256(source) };
  });
  const hashes = Object.fromEntries(files.map(f => [f.rel, f.sha256]));
  const engineVersion = sha256(files.map(f => `${f.rel}:${f.sha256}\n`).join('')).slice(0, 16);
  const manifest = `${JSON.stringify({ engineVersion, files: hashes }, null, 2)}\n`;
  return { files, manifest, engineVersion };
}

// Liste les écarts entre la copie présente sur disque et celle qu'il faudrait (vide = à jour).
export function findStale(engine = buildEngine(), destDir = DEST_DIR) {
  const stale = [];
  for (const f of engine.files) {
    const dest = join(destDir, f.rel);
    if (!existsSync(dest) || !readFileSync(dest).equals(f.copy)) stale.push(f.rel);
  }
  const manifestPath = join(destDir, 'manifest.json');
  if (!existsSync(manifestPath) || readFileSync(manifestPath, 'utf8') !== engine.manifest) stale.push('manifest.json');
  return stale;
}

export function syncEngine(destDir = DEST_DIR) {
  const engine = buildEngine();
  for (const f of engine.files) {
    const dest = join(destDir, f.rel);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, f.copy);
  }
  writeFileSync(join(destDir, 'manifest.json'), engine.manifest);
  return engine;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.includes('--check')) {
    const stale = findStale();
    if (stale.length) {
      console.error(`Moteur client périmé : ${stale.join(', ')}\nLancer : node scripts/sync-engine.mjs`);
      process.exit(1);
    }
    console.log('Moteur client à jour.');
  } else {
    const engine = syncEngine();
    console.log(`Moteur synchronisé : ${engine.files.length} fichiers, engineVersion ${engine.engineVersion}`);
  }
}
