// GÉNÉRÉ depuis server/ — ne pas éditer
// Source : server/engine/boardWire.js — modifier la source puis lancer : node scripts/sync-engine.mjs
'use strict';
// Plateau caché et état public au format compact, pour le Versus joué chez le client (puis la coop). Aucune
// graine : le destinataire ne connaît que les plateaux qu'on lui transmet. Les nombres sont recalculés.
// `unpack*` valide dimensions, longueurs et bornes et lève une erreur sinon.
const MinesweeperGame = require('../gameLogic');
const { buildEmptyGrid, decorateAdjacency } = require('../hex/shape');
const { withinRadius } = require('../hex/geometry');

const MAX_DIM = 100;
const MS_COUNTERS = ['hp', 'initialHp', 'scansAvailable', 'initialScans', 'boardsCleared', 'minesCount', 'level',
  'isGenerated'];
const HEX_COUNTERS = ['mistakes', 'hintsLeft', 'initialHints', 'boardsCleared', 'minesLeft', 'totalMines', 'level',
  'state', 'score', 'streak', 'isGenerated'];
const HEX_STATES = ['idle', 'playing', 'won', 'lost'];

function check(ok) {
  if (!ok) throw new Error('Plateau invalide');
}

const isCount = (n, max = Number.MAX_SAFE_INTEGER) => Number.isInteger(n) && n >= 0 && n <= max;
const isDim = n => isCount(n, MAX_DIM) && n > 0;

// Un bit par case, en base64.
function toBits(cells, test) {
  const bytes = new Uint8Array(Math.ceil(cells.length / 8));
  cells.forEach((cell, i) => { if (test(cell)) bytes[i >> 3] |= 1 << (i & 7); });
  return btoa(String.fromCharCode(...bytes));
}

function fromBits(text, count) {
  check(typeof text === 'string' && text.length <= count);
  const bytes = atob(text);
  check(bytes.length === Math.ceil(count / 8));
  return i => Boolean(bytes.charCodeAt(i >> 3) & (1 << (i & 7)));
}

// Un caractère par case : '0' + drapeaux d'état.
const toMarks = (cells, code) => cells.map(cell => String.fromCharCode(48 + code(cell))).join('');

function fromMarks(text, count, max) {
  check(typeof text === 'string' && text.length === count);
  return Array.from(text, char => {
    const code = char.charCodeAt(0) - 48;
    check(isCount(code, max));
    return code;
  });
}

// Démineur : drapeau (0, 1, 2) + 4 ouverte + 8 scan sûr ou 16 scan mine.
function packMs(game) {
  const cells = game.grid.flat();
  return {
    rows: game.rows,
    cols: game.cols,
    minesCount: game.minesCount,
    mines: toBits(cells, c => c.isMine),
    given: cells.flatMap((c, i) => (c.given ? [i] : [])),
    lying: cells.flatMap((c, i) => (c.lyingNumbers ? [[i, ...c.lyingNumbers]] : [])),
    cells: toMarks(cells, c => c.flag + (c.isOpen ? 4 : 0) + (c.scanned === 'safe' ? 8 : c.scanned === 'mine' ? 16 : 0)),
  };
}

function unpackMs(wire) {
  check(wire && isDim(wire.rows) && isDim(wire.cols));
  const { rows, cols, minesCount, given, lying } = wire;
  const total = rows * cols;
  check(isCount(minesCount, total));
  const mine = fromBits(wire.mines, total);
  const marks = fromMarks(wire.cells, total, 22);
  check(Array.isArray(given) && given.length <= total && given.every(i => isCount(i, total - 1)));
  check(Array.isArray(lying) && lying.length <= total && lying.every(entry => Array.isArray(entry)
    && entry.length === 3 && isCount(entry[0], total - 1) && isCount(entry[1], 8) && isCount(entry[2], 8)));

  const game = new MinesweeperGame(rows, cols, 0);
  game.initializeEmptyGrid();
  const cells = game.grid.flat();
  cells.forEach((cell, i) => {
    const mark = marks[i];
    check((mark & 3) !== 3 && (mark & 24) !== 24);
    Object.assign(cell, {
      isMine: mine(i), flag: mark & 3, isOpen: Boolean(mark & 4),
      scanned: mark & 8 ? 'safe' : mark & 16 ? 'mine' : null,
    });
  });
  game.calculateNumbers();
  for (const i of given) cells[i].given = true;
  for (const [i, a, b] of lying) cells[i].lyingNumbers = [a, b];
  return { rows, cols, minesCount, grid: game.grid };
}

// Hexcells (grid[col][row], à plat colonne par colonne) : drapeau 1, « ? » 2, ouverte 4, drapeau automatique 8.
function packHex(game) {
  const cells = game.grid.flat();
  return {
    orient: game.orient,
    rows: game.rows,
    cols: game.cols,
    totalMines: game.totalMines,
    active: toBits(cells, c => c.active),
    mines: toBits(cells, c => c.isMine),
    given: toBits(cells, c => c.isGiven),
    distant: toBits(cells, c => c.isDistant),
    cells: toMarks(cells, c => (c.flagged ? 1 : 0) + (c.questioned ? 2 : 0) + (c.revealed ? 4 : 0)
      + (c.autoFlagged ? 8 : 0)),
  };
}

function unpackHex(wire) {
  check(wire && (wire.orient === 'pointy' || wire.orient === 'flat') && isDim(wire.rows) && isDim(wire.cols));
  const { orient, rows, cols, totalMines } = wire;
  const total = rows * cols;
  check(isCount(totalMines, total));
  const [active, mine, given, distant] = [wire.active, wire.mines, wire.given, wire.distant]
    .map(text => fromBits(text, total));
  const marks = fromMarks(wire.cells, total, 15);
  const shape = Array.from({ length: cols }, (_, c) => Array.from({ length: rows }, (_, r) => active(c * rows + r)));
  const grid = buildEmptyGrid(cols, rows, shape);
  const cells = grid.flat();
  cells.forEach((cell, i) => {
    const mark = marks[i];
    Object.assign(cell, {
      isMine: mine(i), isGiven: given(i), isDistant: distant(i), flagged: Boolean(mark & 1),
      questioned: Boolean(mark & 2), revealed: Boolean(mark & 4), autoFlagged: Boolean(mark & 8),
    });
  });
  decorateAdjacency(orient, grid, cols, rows);
  for (const cell of cells) {
    if (!cell.isDistant) continue;
    cell.distantMines = withinRadius(orient, cell.col, cell.row, cols, rows, 2)
      .filter(([c, r]) => grid[c][r].active && grid[c][r].isMine).length;
  }
  return { orient, rows, cols, totalMines, grid };
}

// Compteurs d'une partie (vies, outils, plateaux finis…) : à part du plateau, ils survivent aux changements.
const counterKeys = game => ('orient' in game ? HEX_COUNTERS : MS_COUNTERS);

function packCounters(game) {
  return Object.fromEntries(counterKeys(game).filter(key => game[key] !== undefined).map(key => [key, game[key]]));
}

function applyCounters(game, counters) {
  check(counters && typeof counters === 'object');
  for (const key of counterKeys(game)) {
    const value = counters[key];
    if (value === undefined) continue;
    if (key === 'state') check(HEX_STATES.includes(value));
    else if (key === 'isGenerated') check(typeof value === 'boolean');
    else check(isCount(value));
    game[key] = value;
  }
  return game;
}

module.exports = { packMs, unpackMs, packHex, unpackHex, packCounters, applyCounters };
