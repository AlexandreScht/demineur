// Parité du moteur : la copie client (src/engine/, générée par scripts/sync-engine.mjs) et les sources
// du serveur doivent produire exactement les mêmes grilles et vues pour une même graine.
// Si ce test échoue après un changement dans server/ : node scripts/sync-engine.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const SERVER = fileURLToPath(new URL('../../server/', import.meta.url));
const CLIENT = fileURLToPath(new URL('../src/engine/', import.meta.url));

// Déploiement « client/ seul » (Vercel) : pas de serveur à comparer.
const skip = existsSync(SERVER) ? false : 'dépôt partiel (server/ absent)';

const load = base => ({
  rng: require(`${base}rng`),
  Minesweeper: require(`${base}gameLogic`),
  hex: require(`${base}hexGameLogic`),
  views: require(`${base}views`),
});
const modules = skip ? null : { server: load(SERVER), client: load(CLIENT) };

const SEEDS = Array.from({ length: 50 }, (_, i) => i + 1);
// Mêmes dimensions que getDifficultyPreset (server/index.js).
const MS_PRESETS = {
  easy: { rows: 10, cols: 10, mines: 15 },
  medium: { rows: 16, cols: 16, mines: 50 },
  hard: { rows: 16, cols: 30, mines: 110 },
  hardcore: { rows: 20, cols: 35, mines: 150 },
};
const same = (a, b, label) => assert.equal(JSON.stringify(a), JSON.stringify(b), label);
// `startedAt` = Date.now() à la création : seule donnée de vue non déterministe.
const stable = view => ({ ...view, startedAt: null });

function newGame(side, preset, noGuess, extra = {}) {
  const { rows, cols, mines } = MS_PRESETS[preset];
  const { Minesweeper } = modules[side];
  const game = new Minesweeper(rows, cols, mines, extra.mode ?? 'classic', 3, preset, 0, false, 12.5, { noGuess });
  game.initializeEmptyGrid();
  return game;
}

test('les deux copies du moteur sont bien deux fichiers distincts', { skip }, () => {
  assert.notEqual(require.resolve(`${SERVER}gameLogic`), require.resolve(`${CLIENT}gameLogic`));
  assert.notEqual(modules.server.Minesweeper, modules.client.Minesweeper);
});

test('RNG : mêmes suites pour graines texte et nombre, shuffle identique', { skip }, () => {
  for (const seed of [...SEEDS, 'golden-1', 'Démineur', '日本語🙂', '']) {
    const a = modules.server.rng.createRng(seed);
    const b = modules.client.rng.createRng(seed);
    for (let i = 0; i < 10; i++) assert.equal(a(), b(), `graine ${JSON.stringify(seed)} tirage ${i}`);
    const sa = modules.server.rng.shuffle([...Array(30).keys()], modules.server.rng.createRng(seed));
    const sb = modules.client.rng.shuffle([...Array(30).keys()], modules.client.rng.createRng(seed));
    same(sa, sb, `shuffle graine ${JSON.stringify(seed)}`);
  }
});

for (const preset of Object.keys(MS_PRESETS)) {
  test(`Démineur ${preset} classique : grille, clic de départ et vues identiques (50 graines)`, { skip }, () => {
    for (const seed of SEEDS) {
      const grids = ['server', 'client'].map(side => {
        const game = newGame(side, preset, false);
        const x = seed % game.cols;
        const y = (seed * 7) % game.rows;
        game.generateMines(x, y, null, null, modules[side].rng.createRng(seed));
        const { views } = modules[side];
        const closed = views.toGridView(game);
        const changes = game.processClick(x, y);
        return {
          grid: game.grid, minesCount: game.minesCount, closed, changes,
          opened: views.toGridView(game), revealed: views.toGridView(game, { reveal: true }),
        };
      });
      same(grids[0], grids[1], `${preset} graine ${seed}`);
    }
  });
}

for (const [preset, seeds] of [['easy', SEEDS], ['medium', SEEDS], ['hard', SEEDS.slice(0, 15)]]) {
  test(`Démineur ${preset} No-Guess : grille et méta identiques (${seeds.length} graines)`, { skip }, () => {
    for (const seed of seeds) {
      const results = ['server', 'client'].map(side => {
        const game = newGame(side, preset, true);
        const meta = game.generateNoGuess(Math.floor(game.cols / 2), Math.floor(game.rows / 2), { seed });
        assert.equal(meta.fallback, false, `${preset} graine ${seed} : repli inattendu (échéance atteinte ?)`);
        return { grid: game.grid, minesCount: game.minesCount, meta, view: modules[side].views.toGridView(game, { reveal: true }) };
      });
      same(results[0], results[1], `${preset} no-guess graine ${seed}`);
    }
  });
}

test('Démineur Infini : niveau suivant identique (classique et No-Guess)', { skip }, () => {
  for (const seed of SEEDS.slice(0, 10)) {
    for (const noGuess of [false, true]) {
      const results = ['server', 'client'].map(side => {
        const first = newGame(side, 'easy', false, { mode: 'infinite' });
        first.generateMines(5, 5, null, null, modules[side].rng.createRng(100 + seed));
        const lastRow = first.grid.at(-1).map(cell => ({ ...cell, isOpen: true, flag: 0 }));
        const game = newGame(side, 'easy', noGuess, { mode: 'infinite' });
        const meta = game.initializeNextLevel(lastRow, { seed, noGuess });
        return { grid: game.grid, minesCount: game.minesCount, meta };
      });
      same(results[0], results[1], `infini graine ${seed} noGuess=${noGuess}`);
    }
  }
});

test('Démineur : chiffres menteurs identiques', { skip }, () => {
  for (const seed of SEEDS.slice(0, 10)) {
    const results = ['server', 'client'].map(side => {
      const game = new modules[side].Minesweeper(12, 12, 20, 'classic', 3, 'custom', 0, true, 25, { noGuess: false });
      game.initializeEmptyGrid();
      game.generateMines(6, 6, null, null, modules[side].rng.createRng(seed));
      return game.grid;
    });
    same(results[0], results[1], `lying graine ${seed}`);
  }
});

for (const preset of ['easy', 'medium', 'hard']) {
  test(`Hexcells ${preset} : plateau, indices et vues identiques (50 graines)`, { skip }, () => {
    for (const seed of SEEDS) {
      const results = ['server', 'client'].map(side => {
        const { HexcellsGame } = modules[side].hex;
        const game = new HexcellsGame({ preset, seed: `parity-${seed}` }).initializeEmptyBoard();
        const col = Math.floor(game.cols / 2);
        const row = Math.floor(game.rows / 2);
        const start = game.grid[col][row].active ? game.grid[col][row] : game.grid.flat().find(cell => cell.active);
        game.reveal(start.col, start.row);
        return {
          view: stable(game.toClientView()), full: stable(game.toClientView({ revealAll: true })),
          lineHints: game.getLineHints(), orient: game.orient, totalMines: game.totalMines,
          minesLeft: game.minesLeft, noGuessFallback: game.noGuessFallback,
        };
      });
      same(results[0], results[1], `hex ${preset} graine ${seed}`);
    }
  });
}

test('Hexcells Infini : niveau suivant identique', { skip }, () => {
  for (const seed of SEEDS.slice(0, 10)) {
    const results = ['server', 'client'].map(side => {
      const { HexcellsGame } = modules[side].hex;
      const game = new HexcellsGame({ preset: 'easy', mode: 'infinite', seed: 'parity-1' }).initializeEmptyBoard();
      game.initializeNextLevel(`level-${seed}`);
      return { full: stable(game.toClientView({ revealAll: true })), lineHints: game.getLineHints() };
    });
    same(results[0], results[1], `hex infini level-${seed}`);
  }
});
