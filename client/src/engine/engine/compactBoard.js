// GÉNÉRÉ depuis server/ — ne pas éditer
// Source : server/engine/compactBoard.js — modifier la source puis lancer : node scripts/sync-engine.mjs
const Game = require('../gameLogic');

function check(ok) {
  if (!ok) throw new Error('Plateau invalide');
}

// Bien au-delà d'une partie réelle, et loin de la limite de la colonne SQL game_level (integer).
const MAX_LEVEL = 100000;

// Plancher du nombre de mines d'un plateau généré, déduit des générateurs (gameLogic.js) : le premier
// plateau pose min(mines, cases hors zone sûre) mines et la zone sûre organique tient dans deux bandes
// de 11 x 5 et 5 x 11 cases centrées sur le départ ; un plateau Infini en pose au moins
// min(mines, (rows - 2) * cols) sous la ligne importée. Les retouches n'en retirent jamais.
function minimumMines(game, start) {
  const { rows, cols, initialMinesCount } = game;
  if (!start) return Math.min(initialMinesCount, Math.max(0, rows - 2) * cols);
  const [sx, sy] = start;
  let outside = 0;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const dx = Math.abs(x - sx), dy = Math.abs(y - sy);
      if (!((dx <= 5 && dy <= 2) || (dx <= 2 && dy <= 5))) outside++;
    }
  }
  return Math.min(initialMinesCount, outside);
}

/** @param {number[] | null} [start] */
function compactBoard(game, start = null, seed = 0) {
  const { rows, cols } = game;
  const bits = new Uint8Array(Math.ceil((rows * cols) / 8));
  const given = [],
    lying = [];
  game.grid.flat().forEach((cell, i) => {
    if (cell.isMine) bits[i >> 3] |= 1 << (i & 7);
    if (cell.given) given.push(i);
    if (cell.lyingNumbers) lying.push([i, ...cell.lyingNumbers]);
  });
  return { rows, cols, mines: btoa(String.fromCharCode(...bits)), given, lying, start, seed };
}

// The wire format deliberately has no adjacency counts or open/scan state.
function unpack(game, board, start, previous) {
  const { rows, cols } = game;
  check(board && board.rows === rows && board.cols === cols);
  check(
    Object.keys(board).every((key) => ['rows', 'cols', 'mines', 'given', 'lying', 'seed', 'start'].includes(key)),
  );
  const { mines, given = [], lying = [] } = board;
  check(typeof mines === 'string' && mines.length <= rows * cols + 8);
  const bytes = atob(mines);
  check(btoa(bytes) === mines && bytes.length === Math.ceil((rows * cols) / 8));
  check(
    Array.isArray(given) && Array.isArray(lying) && given.length <= rows * cols && lying.length <= rows * cols,
  );
  const copy = new Game(rows, cols, 0);
  copy.initializeEmptyGrid();
  const cells = copy.grid.flat();
  let minesCount = 0;
  cells.forEach((c, i) => {
    c.isMine = !!(bytes.charCodeAt(i >> 3) & (1 << (i & 7)));
    if (c.isMine) minesCount++;
    if (!start && !c.y) {
      if (previous) check(c.isMine === previous[c.x].isMine);
      c.isOpen = true;
    }
  });
  if (start) {
    const [x, y] = start;
    check(Array.isArray(board.start) && board.start[0] === x && board.start[1] === y);
    check(Number.isInteger(x) && Number.isInteger(y) && game.isValid(x, y) && !copy.grid[y][x].isMine);
  } else check(board.start === null);
  copy.calculateNumbers(previous);
  if (start) {
    const [x, y] = start;
    check(copy.grid[y][x].neighborCount === 0);
  }
  const minesBelowImport = start ? minesCount : cells.filter((c) => c.y > 0 && c.isMine).length;
  check(minesBelowImport >= minimumMines(game, start));
  // Les cases données n'existent que dans le repli No-Guess du premier plateau.
  check(given.length === 0 || (start && game.noGuess));
  const givenCells = [];
  for (const i of given) {
    check(Number.isInteger(i) && cells[i] && !cells[i].isMine && !cells[i].isOpen);
    cells[i].given = cells[i].isOpen = true;
    givenCells.push({ x: cells[i].x, y: cells[i].y });
  }
  for (const pair of lying) {
    check(game.usesLyingNumbers() && Array.isArray(pair) && pair.length === 3 && pair.every(Number.isInteger));
    const [i, a, b] = pair;
    const c = cells[i];
    check(
      c &&
        !c.isMine &&
        a >= 1 &&
        b >= 1 &&
        a <= 8 &&
        b <= 8 &&
        a !== b &&
        Math.abs(a - b) <= 3 &&
        (c.neighborCount === a || c.neighborCount === b),
    );
    c.lyingNumbers = [a, b];
  }
  return { grid: copy.grid, minesCount, meta: { givenCells } };
}

function publicState(game) {
  const { hp, scansAvailable, level } = game;
  const marks = game.grid
    .flat()
    .map((c) => c.flag + (c.isOpen ? 4 : 0) + (c.scanned === 'safe' ? 8 : c.scanned === 'mine' ? 16 : 0));
  return { marks, counters: { hp, scansAvailable, level } };
}

function snapshot(game, seq) {
  const board = game.isGenerated ? compactBoard(game, game.start) : null;
  return { seq, board, ...publicState(game) };
}

function loadSnapshot(game, data) {
  const {
    board,
    marks,
    counters: { hp, scansAvailable, level },
  } = data;
  check(Number.isSafeInteger(data.seq) && data.seq >= 0);
  check(Number.isInteger(hp) && hp >= 0 && hp <= game.initialHp);
  check(Number.isInteger(scansAvailable) && scansAvailable >= 0 && scansAvailable <= game.initialScans);
  check(Number.isSafeInteger(level) && level >= 1 && level <= MAX_LEVEL && (level === 1 || game.mode === 'infinite'));
  check(Array.isArray(marks) && marks.length === game.rows * game.cols);
  if (board) {
    check(level === 1 ? Array.isArray(board.start) : board.start === null);
    const { grid, minesCount } = unpack(game, board, board.start);
    Object.assign(game, { grid, minesCount, start: board.start, isGenerated: true });
  } else check(level === 1);
  game.grid.flat().forEach((c, i) => {
    const m = marks[i];
    check(Number.isInteger(m) && m >= 0 && m < 24 && (m & 3) !== 3);
    check(!(m & 4) || (board && (!c.isMine || (level > 1 && !c.y))));
    check(!c.isOpen || m & 4);
    // Un scan « mine » n'est possible que sur une mine d'un plateau généré.
    check(!(m & 16) || (board && c.isMine));
    Object.assign(c, { flag: m & 3, isOpen: !!(m & 4), scanned: m & 8 ? 'safe' : m & 16 ? 'mine' : null });
  });
  Object.assign(game, { hp, scansAvailable, level, boardsCleared: level - 1, score: level - 1 });
  return game;
}

module.exports = { compactBoard, unpack, snapshot, loadSnapshot, publicState, MAX_LEVEL };
