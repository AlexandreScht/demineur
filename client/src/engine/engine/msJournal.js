// GÉNÉRÉ depuis server/ — ne pas éditer
// Source : server/engine/msJournal.js — modifier la source puis lancer : node scripts/sync-engine.mjs
const Game = require('../gameLogic');
const { toGridView } = require('../views');
const { applyMsAction } = require('./msRoom');
const { unpack } = require('./compactBoard');

const presets = { easy: [10, 10, 15], medium: [16, 16, 50], hard: [16, 30, 110], hardcore: [20, 35, 150] };
function createGame(config) {
  const { difficulty, hp = 3, mode = 'classic' } = config;
  const custom = difficulty === 'custom';
  const [rows, cols, mines] = custom ? [config.rows, config.cols, config.mines] : presets[difficulty];
  const scans = custom ? (config.scansAvailable ?? 0) : 0;
  const chance = (custom && config.lyingChance) || 12.5;
  if (
    ![rows, cols, mines, hp, scans].every(Number.isInteger) ||
    rows < 2 ||
    cols < 2 ||
    rows > 50 ||
    cols > 50 ||
    mines < 1 ||
    mines >= rows * cols ||
    hp < 1 ||
    hp > 100 ||
    scans < 0 ||
    scans > 100 ||
    !Number.isFinite(chance) ||
    !['classic', 'infinite', 'hardcore'].includes(mode)
  )
    throw new Error('Configuration invalide');
  const game = new Game(
    rows,
    cols,
    mines,
    mode,
    hp,
    difficulty,
    scans,
    custom && !!config.allowLying,
    chance,
    config,
  );
  game.initializeEmptyGrid();
  game.level = 1;
  return game;
}

function initPayload(g, role) {
  const {
    hp,
    rows,
    cols,
    scansAvailable,
    mode,
    difficulty,
    level,
    initialHp,
    initialScans,
    infiniteOptions,
    noGuess,
    boardsCleared,
  } = g;
  return {
    grid: toGridView(g),
    hp,
    rows,
    cols,
    mines: g.minesCount,
    scansAvailable,
    mode,
    difficulty,
    level,
    initialHp,
    initialScans,
    infiniteOptions,
    noGuess,
    boardsCleared,
    role,
  };
}

function ended(game) {
  return game.hp <= 0 || (game.mode === 'classic' && game.isGenerated && game.checkWin());
}

// Plateau généré chez l'auteur du premier clic (journal local ou coop) : validé, marques posées reportées
// (sauf `transient`, posées pendant la génération et absentes du plateau affiché).
function applyGeneration(game, board, [x, y], transient = []) {
  const generated = unpack(game, board, [x, y]);
  const skipped = new Set(transient);
  for (const c of game.grid.flat()) {
    if ((c.flag || c.scanned) && !skipped.has(c.y * game.cols + c.x)) {
      const dest = generated.grid[c.y][c.x];
      if (!dest.isOpen) Object.assign(dest, { flag: c.flag, scanned: c.scanned });
    }
  }
  Object.assign(game, {
    grid: generated.grid,
    minesCount: generated.minesCount,
    start: [x, y],
    isGenerated: true,
  });
}

// gen/lvl include the triggering click so a batch can never split a transition.
async function replay(game, action) {
  const { k, x, y, m, board, next } = action;
  if (k === 'r') throw new Error('Restart requires a fresh game');
  if (
    ended(game) ||
    !Number.isInteger(x) ||
    !Number.isInteger(y) ||
    !game.isValid(x, y) ||
    !['gen', 'c', 'lvl', 's', 'f'].includes(k) ||
    (k === 'f' && ![0, 1, 2].includes(m))
  )
    throw new Error('Action invalide');
  const type = k === 'f' ? 'flag_cell' : k === 's' ? 'scan_cell' : 'click_cell';
  const first = !game.isGenerated && type === 'click_cell' && (game.noGuess || game.grid[y][x].flag !== 1);
  if (first !== (k === 'gen') || !!board !== first) throw new Error('Génération invalide');
  if (first) applyGeneration(game, board, [x, y], action.transient);
  const level = game.level;
  await applyMsAction(
    game,
    { type, x, y, mark: m },
    {
      generateNextLevel(g, row) {
        const result = unpack(g, next, null, row);
        Object.assign(g, { grid: result.grid, minesCount: result.minesCount, start: null });
      },
    },
  );
  if ((game.level !== level) !== !!next || (k === 'lvl') !== (!!next && !first))
    throw new Error('Niveau invalide');
}

module.exports = { createGame, initPayload, replay, ended, applyGeneration };
