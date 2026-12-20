// GÉNÉRÉ depuis server/ — ne pas éditer
// Source : server/minesweeperSolver.js — modifier la source puis lancer : node scripts/sync-engine.mjs
const { solveConstraints } = require('./solver/constraintEngine');

const UNKNOWN = -1;
const SAFE = 0;
const MINE = 1;

function getNeighbors(index, rows, cols) {
  const y = Math.floor(index / cols);
  const x = index % cols;
  const neighbors = [];

  for (let ny = Math.max(0, y - 1); ny <= Math.min(rows - 1, y + 1); ny++) {
    for (let nx = Math.max(0, x - 1); nx <= Math.min(cols - 1, x + 1); nx++) {
      if (nx !== x || ny !== y) neighbors.push(ny * cols + nx);
    }
  }
  return neighbors;
}

function getInitialIndex(entry, rows, cols) {
  if (Number.isInteger(entry)) return entry >= 0 && entry < rows * cols ? entry : -1;

  const { x, y } = Array.isArray(entry) ? { x: entry[0], y: entry[1] } : (entry ?? {});
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || x >= cols || y < 0 || y >= rows) {
    return -1;
  }
  return y * cols + x;
}

function isLying(cell) {
  return Array.isArray(cell.lyingNumbers) && cell.lyingNumbers.length === 2;
}

function simulateMinesweeper(grid, {
  initialOpen = [], totalMines = null, maxCspNodes = 250000,
  maxComponentSize = 48, deadline = null,
} = {}) {
  const rows = grid.length;
  const cols = grid[0]?.length ?? 0;
  const cells = grid.flat();
  const cellCount = cells.length;
  const neighbors = cells.map((_, index) => getNeighbors(index, rows, cols));
  const initiallyOpen = new Set(initialOpen.map((entry) => getInitialIndex(entry, rows, cols)));
  const opened = new Uint8Array(cellCount);
  let states = new Int8Array(cellCount).fill(UNKNOWN);
  let openedCount = 0;
  let passes = 0;
  let budgetExceeded = false;

  totalMines ??= cells.reduce((count, cell) => count + (cell.isMine ? 1 : 0), 0);

  function result(ok, stuckCount = states.reduce((count, state) => count + (state === UNKNOWN), 0)) {
    const solved = ok && cells.every((cell, index) => cell.isMine || opened[index] || states[index] === SAFE);
    return { solved, ok, states, opened, stuckCount, openedCount, passes, budgetExceeded };
  }

  function openCell(index, state, zeros) {
    states[index] = state;
    opened[index] = 1;
    openedCount++;
    if (state === SAFE && cells[index].neighborCount === 0 && !isLying(cells[index])) zeros.push(index);
  }

  function spreadZeros(zeros) {
    for (let i = 0; i < zeros.length; i++) {
      for (const neighbor of neighbors[zeros[i]]) {
        if (states[neighbor] === MINE || cells[neighbor].isMine) return false;
        if (!opened[neighbor]) openCell(neighbor, SAFE, zeros);
      }
    }
    return true;
  }

  const initialZeros = [];
  for (let i = 0; i < cellCount; i++) {
    if (cells[i].isOpen === true || initiallyOpen.has(i)) {
      openCell(i, cells[i].isMine ? MINE : SAFE, initialZeros);
    }
  }
  if (!spreadZeros(initialZeros)) return result(false);

  for (;;) {
    const constraints = [];
    for (let i = 0; i < cellCount; i++) {
      if (!opened[i] || states[i] !== SAFE) continue;
      if (!neighbors[i].some((neighbor) => states[neighbor] === UNKNOWN)) continue;

      const cell = cells[i];
      const [a, b] = isLying(cell) ? cell.lyingNumbers : [cell.neighborCount, cell.neighborCount];
      constraints.push({
        cells: neighbors[i], min: Math.min(a, b), max: Math.max(a, b), allowed: (1 << a) | (1 << b),
      });
    }

    passes++;
    const deduction = solveConstraints({
      cellCount, initialStates: states, constraints, totalMines, maxCspNodes, maxComponentSize, deadline,
    });
    states = deduction.states;
    budgetExceeded ||= deduction.budgetExceeded;
    if (!deduction.ok) return result(false, deduction.stuckCount);

    const previousOpenedCount = openedCount;
    const zeros = [];
    for (let i = 0; i < cellCount; i++) {
      if (states[i] !== SAFE || opened[i]) continue;
      if (cells[i].isMine) return result(false, deduction.stuckCount);
      openCell(i, SAFE, zeros);
    }
    if (!spreadZeros(zeros)) return result(false);
    if (openedCount === previousOpenedCount) return result(true, deduction.stuckCount);
  }
}

module.exports = { simulateMinesweeper };
