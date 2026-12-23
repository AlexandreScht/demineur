// La copie du moteur côté client (client/src/engine/) doit rester identique aux sources de server/.
// Si ce test échoue : `node scripts/sync-engine.mjs` (ou `npm run sync-engine` dans server/), puis commiter.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..', '..');
const SCRIPT = path.join(ROOT, 'scripts', 'sync-engine.mjs');
const ENGINE_DIR = path.join(ROOT, 'client', 'src', 'engine');
const HEADER_LINE = '// GÉNÉRÉ depuis server/ — ne pas éditer';
// Liste volontairement recopiée ici : un fichier retiré du script de synchronisation fait échouer le test.
const EXPECTED_FILES = [
  'rng.js', 'gameLogic.js', 'minesweeperSolver.js', 'solver/constraintEngine.js',
  'hexGameLogic.js', 'hexSolver.js', 'hex/geometry.js', 'hex/shape.js', 'views.js', 'limits.js',
  'engine/msRoom.js',
  'engine/compactBoard.js', 'engine/stateHash.js', 'engine/msJournal.js', 'engine/hexRoom.js',
  'engine/boardWire.js', 'engine/versusPlayer.js', 'engine/coopOps.js',
];
const sha256 = buf => crypto.createHash('sha256').update(buf).digest('hex');

// Déploiement « server/ seul » (Render) : ni client ni script, rien à vérifier.
const skip = !fs.existsSync(SCRIPT) || !fs.existsSync(path.join(ROOT, 'client'))
  ? 'dépôt partiel (client/ ou scripts/ absent)'
  : false;

const loadScript = () => import(pathToFileURL(SCRIPT).href);
const hint = stale => `copie périmée (${stale.join(', ')}) — lancer : node scripts/sync-engine.mjs`;

test('le script copie exactement les fichiers du moteur, sans flashGenerator', { skip }, async () => {
  const { ENGINE_FILES } = await loadScript();
  assert.deepEqual([...ENGINE_FILES].sort(), [...EXPECTED_FILES].sort());
  assert.ok(!ENGINE_FILES.some(f => f.includes('flashGenerator')));
  assert.ok(!fs.existsSync(path.join(ENGINE_DIR, 'flashGenerator.js')));
});

test('les hash du manifeste = sha256 des sources server/', { skip }, () => {
  const manifestPath = path.join(ENGINE_DIR, 'manifest.json');
  assert.ok(fs.existsSync(manifestPath), 'manifest.json absent — lancer : node scripts/sync-engine.mjs');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.deepEqual(Object.keys(manifest.files).sort(), [...EXPECTED_FILES].sort());
  for (const rel of EXPECTED_FILES) {
    const actual = sha256(fs.readFileSync(path.join(ROOT, 'server', rel)));
    assert.equal(manifest.files[rel], actual, `${rel} : source modifiée depuis la dernière synchronisation`);
  }
  const version = sha256(EXPECTED_FILES.map(rel => `${rel}:${manifest.files[rel]}\n`).join('')).slice(0, 16);
  assert.equal(manifest.engineVersion, version);
});

test('chaque copie = en-tête + source, octet pour octet (hash de la copie = hash de la source)', { skip }, () => {
  for (const rel of EXPECTED_FILES) {
    const copy = fs.readFileSync(path.join(ENGINE_DIR, rel));
    const source = fs.readFileSync(path.join(ROOT, 'server', rel));
    assert.ok(copy.toString('utf8').startsWith(`${HEADER_LINE}\n`), `${rel} : en-tête GÉNÉRÉ absent`);
    const afterHeader = copy.indexOf('\n', copy.indexOf('\n') + 1) + 1; // en-tête = 2 lignes
    assert.equal(sha256(copy.subarray(afterHeader)), sha256(source), `${rel} : copie différente de la source (édition manuelle ou copie périmée)`);
  }
});

test('findStale ne signale rien : copie et manifeste à jour', { skip }, async () => {
  const { findStale } = await loadScript();
  const stale = findStale();
  assert.deepEqual(stale, [], hint(stale));
});

test('findStale détecte une copie modifiée, supprimée ou un manifeste périmé', { skip }, async () => {
  const { syncEngine, findStale, buildEngine } = await loadScript();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-sync-'));
  try {
    syncEngine(tmp);
    assert.deepEqual(findStale(buildEngine(), tmp), []);

    fs.appendFileSync(path.join(tmp, 'rng.js'), '// édition manuelle\n');
    fs.rmSync(path.join(tmp, 'hex', 'shape.js'));
    const manifestPath = path.join(tmp, 'manifest.json');
    fs.writeFileSync(manifestPath, fs.readFileSync(manifestPath, 'utf8').replace('"engineVersion": "', '"engineVersion": "0'));
    assert.deepEqual(findStale(buildEngine(), tmp).sort(), ['hex/shape.js', 'manifest.json', 'rng.js']);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('la copie est autonome : ses require sont relatifs et résolus parmi les fichiers copiés', { skip }, () => {
  const known = new Set(EXPECTED_FILES.map(rel => path.posix.normalize(rel)));
  for (const rel of EXPECTED_FILES) {
    const code = fs.readFileSync(path.join(ENGINE_DIR, rel), 'utf8');
    for (const [, spec] of code.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      assert.ok(spec.startsWith('./') || spec.startsWith('../'), `${rel} : require non relatif '${spec}' (moteur non universel)`);
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(rel), `${spec}.js`));
      assert.ok(known.has(target), `${rel} : require('${spec}') pointe hors de la copie (${target})`);
    }
    assert.doesNotMatch(code.replace(/\/\/.*$/gm, ''), /\bBuffer\b|node:/, `${rel} : API Node dans le moteur`);
  }
});
