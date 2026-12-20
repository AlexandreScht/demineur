import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import {
  nextMark, msMarkTarget, msCanReveal, msCanScan, hexMarkTarget, hexCanReveal, startBlocksMarks,
  msCellState, hexCellState, overlayMsGrid, overlayHexGrid,
} from '../src/utils/cellRules.ts';

// Moteur de la copie client (identique au serveur, vérifié par engine-parity.test.mjs) : les règles locales
// doivent coïncider avec ce que le serveur accepte ou ignore.
const require = createRequire(import.meta.url);
const Minesweeper = require('../src/engine/gameLogic');
const { HexcellsGame } = require('../src/engine/hexGameLogic');
const { createRng, randInt } = require('../src/engine/rng');
const { toGridView } = require('../src/engine/views');

const ms = (over = {}) => ({ x: 0, y: 0, isOpen: false, flag: 0, scanned: null, ...over });
const hex = (over = {}) => ({ col: 0, row: 0, active: true, revealed: false, flagged: false, ...over });

// --- Règles unitaires ---

test('le cycle des marques : vide, drapeau, « ? », vide', () => {
  assert.deepEqual([0, 1, 2].map(nextMark), [1, 2, 0]);
});

test('Démineur : le cycle part de la marque affichée ; une marque explicite est posée telle quelle', () => {
  assert.equal(msMarkTarget(ms({ flag: 0 })), 1);
  assert.equal(msMarkTarget(ms({ flag: 1 })), 2);
  assert.equal(msMarkTarget(ms({ flag: 2 })), 0);
  for (const mark of [0, 1, 2]) assert.equal(msMarkTarget(ms({ flag: 1 }), mark), mark);
});

test('Démineur : pas de marque sur une case ouverte, absente, ou avec une marque invalide', () => {
  assert.equal(msMarkTarget(ms({ isOpen: true })), null);
  assert.equal(msMarkTarget(ms({ isOpen: true }), 1), null);
  assert.equal(msMarkTarget(undefined), null);
  for (const mark of [3, -1, '1', null, 1.5]) assert.equal(msMarkTarget(ms(), mark), null);
});

test('Démineur : un clic n’agit que sur une case fermée sans drapeau ; le « ? » ne protège pas', () => {
  assert.equal(msCanReveal(ms()), true);
  assert.equal(msCanReveal(ms({ flag: 2 })), true);
  assert.equal(msCanReveal(ms({ flag: 1 })), false);
  assert.equal(msCanReveal(ms({ isOpen: true })), false);
  assert.equal(msCanReveal(undefined), false);
});

test('Démineur : un scan n’agit que sur une case fermée non scannée (un drapeau n’empêche pas)', () => {
  assert.equal(msCanScan(ms()), true);
  assert.equal(msCanScan(ms({ flag: 1 })), true);
  assert.equal(msCanScan(ms({ scanned: 'safe' })), false);
  assert.equal(msCanScan(ms({ scanned: 'mine' })), false);
  assert.equal(msCanScan(ms({ isOpen: true })), false);
  assert.equal(msCanScan(undefined), false);
});

test('Hexcells : cycle vide, drapeau, « ? », vide, seulement partie en cours', () => {
  assert.equal(hexMarkTarget(hex(), 'playing'), 1);
  assert.equal(hexMarkTarget(hex({ flagged: true }), 'playing'), 2);
  assert.equal(hexMarkTarget(hex({ questioned: true }), 'playing'), 0);
  for (const state of ['idle', 'won', 'lost']) assert.equal(hexMarkTarget(hex(), state, 1), null, state);
  assert.equal(hexMarkTarget(hex(), 'playing', 2), 2);
  assert.equal(hexMarkTarget(hex(), 'playing', 7), null);
});

test('Hexcells : case ouverte, inactive ou drapeau automatique : aucune marque (non retirable)', () => {
  assert.equal(hexMarkTarget(hex({ revealed: true }), 'playing'), null);
  assert.equal(hexMarkTarget(hex({ active: false }), 'playing'), null);
  assert.equal(hexMarkTarget(hex({ revealed: true, flagged: true, autoFlagged: true, isMine: true }), 'playing', 0), null);
  assert.equal(hexMarkTarget(hex({ flagged: true, autoFlagged: true }), 'playing', 0), null);
  assert.equal(hexMarkTarget(undefined, 'playing'), null);
});

test('Hexcells : le drapeau comme le « ? » protègent la case ; une partie finie ne répond plus', () => {
  assert.equal(hexCanReveal(hex(), 'idle'), true);
  assert.equal(hexCanReveal(hex(), 'playing'), true);
  assert.equal(hexCanReveal(hex({ flagged: true }), 'playing'), false);
  assert.equal(hexCanReveal(hex({ questioned: true }), 'playing'), false);
  assert.equal(hexCanReveal(hex({ revealed: true }), 'playing'), false);
  assert.equal(hexCanReveal(hex({ active: false }), 'playing'), false);
  assert.equal(hexCanReveal(hex(), 'won'), false);
  assert.equal(hexCanReveal(hex(), 'lost'), false);
  assert.equal(hexCanReveal(undefined, 'playing'), false);
});

test('Versus : tant que le départ synchronisé n’est pas terminé, les marques sont bloquées', () => {
  assert.equal(startBlocksMarks({ done: false }), true);
  assert.equal(startBlocksMarks({ done: true }), false);
  assert.equal(startBlocksMarks(null), false); // plateaux suivants : pas de startSync
  assert.equal(startBlocksMarks(undefined), false);
});

test('état d’une case pour la file : marque et ouverture, undefined hors plateau ou case inactive', () => {
  const grid = [[ms({ x: 0, y: 0 }), ms({ x: 1, y: 0, flag: 2 })], [ms({ x: 0, y: 1, isOpen: true })]];
  assert.deepEqual(msCellState(grid, '1,0'), { mark: 2, open: false });
  assert.deepEqual(msCellState(grid, '0,1'), { mark: 0, open: true });
  assert.equal(msCellState(grid, '5,5'), undefined);
  const hexGrid = [[hex({ flagged: true }), hex({ row: 1, active: false })], [hex({ col: 1, revealed: true })]];
  assert.deepEqual(hexCellState(hexGrid, '0,0'), { mark: 1, open: false });
  assert.deepEqual(hexCellState(hexGrid, '1,0'), { mark: 0, open: true });
  assert.equal(hexCellState(hexGrid, '0,1'), undefined);
  assert.equal(hexCellState(hexGrid, '9,9'), undefined);
});

// --- Marques optimistes posées sur la vue serveur ---

test('surcouche Démineur : sans marque en attente, la grille est rendue telle quelle (même référence)', () => {
  const grid = [[ms(), ms({ x: 1 })]];
  assert.equal(overlayMsGrid(grid, new Map()), grid);
});

test('surcouche Démineur : seule la case visée change ; les autres lignes et cases gardent leur référence', () => {
  const grid = [[ms({ x: 0, y: 0 }), ms({ x: 1, y: 0 })], [ms({ x: 0, y: 1 }), ms({ x: 1, y: 1 })]];
  const shown = overlayMsGrid(grid, new Map([['1,0', 2]]));
  assert.notEqual(shown, grid);
  assert.equal(shown[0][1].flag, 2);
  assert.equal(grid[0][1].flag, 0); // la vue serveur n'est pas modifiée
  assert.equal(shown[0][0], grid[0][0]);
  assert.equal(shown[1], grid[1]);
});

test('surcouche Démineur : jamais sur une case ouverte, une case absente ou déjà à la bonne marque', () => {
  const grid = [[ms({ isOpen: true, neighborCount: 3 }), ms({ x: 1, flag: 1 })]];
  assert.equal(overlayMsGrid(grid, new Map([['0,0', 1], ['1,0', 1], ['9,9', 2]])), grid);
});

test('surcouche Démineur : ne montre aucune information cachée (seul `flag` change sur une case fermée)', () => {
  const grid = [[ms({ x: 0, y: 0 })]];
  const cell = overlayMsGrid(grid, new Map([['0,0', 1]]))[0][0];
  assert.deepEqual(Object.keys(cell).sort(), Object.keys(grid[0][0]).sort());
  assert.deepEqual({ ...cell, flag: 0 }, grid[0][0]);
});

test('surcouche Hexcells : drapeau, « ? » et vide, comme la vue serveur (`questioned` seulement quand vrai)', () => {
  const grid = [[hex(), hex({ row: 1, flagged: true }), hex({ row: 2, questioned: true })]];
  const shown = overlayHexGrid(grid, new Map([['0,0', 1], ['0,1', 2], ['0,2', 0]]));
  assert.deepEqual(shown[0][0], { col: 0, row: 0, active: true, revealed: false, flagged: true });
  assert.deepEqual(shown[0][1], { col: 0, row: 1, active: true, revealed: false, flagged: false, questioned: true });
  assert.deepEqual(shown[0][2], { col: 0, row: 2, active: true, revealed: false, flagged: false });
  assert.equal('questioned' in shown[0][2], false);
  assert.equal(grid[0][0].flagged, false);
});

test('surcouche Hexcells : jamais sur une case ouverte, inactive, ou un drapeau automatique', () => {
  const grid = [[
    hex({ revealed: true, flagged: true, autoFlagged: true, isMine: true }),
    hex({ row: 1, active: false }),
    hex({ row: 2, revealed: true, adjacentMines: 2 }),
    hex({ row: 3, flagged: true }),
  ]];
  const marks = new Map([['0,0', 0], ['0,1', 1], ['0,2', 1], ['0,3', 1]]);
  assert.equal(overlayHexGrid(grid, marks), grid);
  assert.equal(overlayHexGrid(grid, new Map()), grid);
});

// --- Parité avec le moteur : une règle locale ne doit jamais contredire le serveur ---

const MARKS = [undefined, 0, 1, 2, 5];

// Partie aléatoire reproductible : toujours la même suite d'actions pour une graine.
function msGame(seed) {
  const rng = createRng(seed);
  const game = new Minesweeper(7, 7, 9, 'classic', 3, 'custom', 4, false, 12.5, { noGuess: false });
  game.initializeEmptyGrid();
  if (seed % 3 !== 0) game.processClick(randInt(7, rng), randInt(7, rng), rng); // 1/3 des parties : pas encore générée
  for (let i = 0; i < 30; i++) {
    const x = randInt(7, rng);
    const y = randInt(7, rng);
    const roll = rng();
    if (roll < 0.35) game.toggleFlag(x, y, randInt(3, rng));
    else if (roll < 0.5) game.scanCell(x, y);
    else if (roll < 0.7 && game.isGenerated) game.processClick(x, y, rng);
  }
  return game;
}

test('parité Démineur : marque, clic et scan locaux = ce que le moteur serveur accepte', () => {
  for (let seed = 1; seed <= 12; seed++) {
    const view = toGridView(msGame(seed));
    for (let y = 0; y < 7; y++) {
      for (let x = 0; x < 7; x++) {
        const cell = view[y][x];
        const where = `graine ${seed} case ${x},${y}`;

        for (const mark of MARKS) {
          const game = msGame(seed);
          const result = game.toggleFlag(x, y, mark);
          const target = msMarkTarget(cell, mark);
          if (result) assert.equal(target, game.grid[y][x].flag, `${where} marque ${mark}`);
          else assert.equal(target, null, `${where} marque ${mark} refusée`);
        }

        const game = msGame(seed);
        const click = game.processClick(x, y, createRng(99));
        const acts = click.hitMine || click.changes.length > 0;
        assert.equal(msCanReveal(cell), acts, `${where} clic`);

        const scanning = msGame(seed);
        assert.equal(msCanScan(cell) && scanning.scansAvailable > 0, scanning.scanCell(x, y) !== null, `${where} scan`);
      }
    }
  }
});

// Partie Hexcells à un stade donné : 'idle' (rien révélé), 'playing' (premier clic, quelques actions), 'lost'.
function hexGame(seed, stage) {
  const rng = createRng(seed);
  const game = new HexcellsGame({ preset: 'easy', seed: `parity-${seed}` }).initializeEmptyBoard();
  if (stage === 'idle') return game;
  const active = game.grid.flat().filter(c => c.active);
  const first = active[randInt(active.length, rng)];
  game.reveal(first.col, first.row);
  for (let i = 0; i < 25 && game.state === 'playing'; i++) {
    const cell = active[randInt(active.length, rng)];
    if (rng() < 0.5) game.toggleFlag(cell.col, cell.row, randInt(3, rng));
    else game.reveal(cell.col, cell.row);
  }
  if (stage === 'lost') {
    for (const c of active) if (c.isMine) game.reveal(c.col, c.row);
    game.state = 'lost';
  }
  return game;
}

test('parité Hexcells : marque et clic locaux = ce que le moteur serveur accepte (marque : jamais plus large)', () => {
  for (const stage of ['idle', 'playing', 'lost']) {
    for (let seed = 1; seed <= 8; seed++) {
      const { grid, gameState } = hexGame(seed, stage).toClientView();
      for (const column of grid) {
        for (const cell of column) {
          const { col, row } = cell;
          const where = `${stage} graine ${seed} case ${col},${row}`;

          for (const mark of MARKS) {
            const game = hexGame(seed, stage);
            const result = game.toggleFlag(col, row, mark);
            const target = hexMarkTarget(cell, gameState, mark);
            if (target !== null) {
              // Le client ne prédit que ce que le serveur appliquerait, avec la même marque.
              assert.ok(result, `${where} marque ${mark} : le serveur refuserait`);
              const after = game.grid[col][row];
              assert.equal(after.flagged ? 1 : after.questioned ? 2 : 0, target, `${where} marque ${mark}`);
            } else if (result) {
              // Seul « idle » est plus strict que le serveur : rien ne se marque avant le premier clic.
              assert.equal(gameState, 'idle', `${where} marque ${mark} : refus local injustifié`);
            }
          }

          const game = hexGame(seed, stage);
          assert.equal(hexCanReveal(cell, gameState), !game.reveal(col, row).ignored, `${where} clic`);
        }
      }
    }
  }
});

test('l’aperçu de la marque suivante coïncide avec le cycle du serveur, sans marque explicite', () => {
  for (const seed of [1, 2, 3]) {
    const { grid, gameState } = hexGame(seed, 'playing').toClientView();
    for (const cell of grid.flat()) {
      if (hexMarkTarget(cell, gameState) === null) continue;
      const game = hexGame(seed, 'playing');
      game.toggleFlag(cell.col, cell.row);
      const after = game.grid[cell.col][cell.row];
      assert.equal(after.flagged ? 1 : after.questioned ? 2 : 0, hexMarkTarget(cell, gameState));
    }
  }
});
