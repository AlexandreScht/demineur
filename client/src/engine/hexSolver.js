// GÉNÉRÉ depuis server/ — ne pas éditer
// Source : server/hexSolver.js — modifier la source puis lancer : node scripts/sync-engine.mjs
const { getNeighbors, withinRadius, buildLineSegments } = require('./hex/geometry');

const CONTRADICTION = -999;

function buildConstraints(orient, g, cols, rows, settings, totalMines) {
  const constraints = [];
  const allActive = [];

  for (let c = 0; c < cols; c++) {
    for (let r = 0; r < rows; r++) {
      const cell = g[c][r];
      if (!cell.active) continue;

      const ownerKey = `${c},${r}`;
      allActive.push(ownerKey);
      if (cell.isMine) continue;

      const positions = cell.isDistant
        ? withinRadius(orient, c, r, cols, rows, 2)
        : getNeighbors(orient, c, r, cols, rows);
      const cells = positions
        .filter(([nc, nr]) => g[nc][nr].active)
        .map(([nc, nr]) => `${nc},${nr}`);
      const mines = cell.isDistant ? cell.distantMines : cell.adjacentMines;
      constraints.push({ cells, mines, ownerKey });
    }
  }

  if (settings.showLineHints) {
    const flat = orient === 'flat';
    const lineCount = flat ? cols : rows;
    for (let lineIndex = 0; lineIndex < lineCount; lineIndex++) {
      const line = flat ? g[lineIndex] : Array.from({ length: cols }, (_, c) => g[c][lineIndex]);
      for (const { startIdx, length, mineCount } of buildLineSegments(line)) {
        const cells = [];
        for (let i = startIdx; i < startIdx + length; i++) {
          cells.push(flat ? `${lineIndex},${i}` : `${i},${lineIndex}`);
        }
        constraints.push({ cells, mines: mineCount });
      }
    }
  }

  constraints.push({ cells: allActive, mines: totalMines });
  return constraints;
}

function reduceAll(constraints, states) {
  const reduced = [];
  for (const { cells, mines, ownerKey } of constraints) {
    if (ownerKey !== undefined && states[ownerKey] !== 'safe') continue;

    const unk = [];
    let remainingMines = mines;
    for (const key of cells) {
      const state = states[key];
      if (state === 'mine') remainingMines--;
      else if (state !== 'safe') unk.push(key);
    }

    if (remainingMines < 0 || remainingMines > unk.length) {
      reduced.push({ unk: [], unkSet: new Set(), mines: CONTRADICTION });
      break;
    }
    if (unk.length) reduced.push({ unk, unkSet: new Set(unk), mines: remainingMines });
  }
  return reduced;
}

function forcedState(size, minMines, maxMines = minMines) {
  if (size === 0) return null;
  if (maxMines === 0) return 'safe';
  if (minMines === size) return 'mine';
  return null;
}

function assignState(states, cells, state, except) {
  for (const key of cells) {
    if (except?.has(key)) continue;
    const previous = states[key];
    if ((previous === 'mine' || previous === 'safe') && previous !== state) return false;
    states[key] = state;
  }
  return true;
}

function applyPairRules(reduced, states) {
  const earlierByCell = new Map();
  let progress = false;

  for (const a of reduced) {
    if (a.unk.length > 18) continue;

    const sharedCounts = new Map();
    for (const key of a.unk) {
      let earlier = earlierByCell.get(key);
      if (!earlier) {
        earlier = [];
        earlierByCell.set(key, earlier);
      }
      for (const b of earlier) sharedCounts.set(b, (sharedCounts.get(b) ?? 0) + 1);
      earlier.push(a);
    }

    // An empty difference covers the subset case with the same bounds.
    for (const [b, shared] of sharedCounts) {
      const aOnly = a.unk.length - shared;
      const bOnly = b.unk.length - shared;
      const lo = Math.max(0, a.mines - aOnly, b.mines - bOnly);
      const hi = Math.min(shared, a.mines, b.mines);
      if (lo > hi) return { ok: false, progress };

      const stateA = forcedState(aOnly, a.mines - hi, a.mines - lo);
      const stateB = forcedState(bOnly, b.mines - hi, b.mines - lo);
      if (stateA && !assignState(states, a.unk, stateA, b.unkSet)) return { ok: false, progress };
      if (stateB && !assignState(states, b.unk, stateB, a.unkSet)) return { ok: false, progress };
      if (stateA || stateB) progress = true;
    }
  }

  return { ok: true, progress };
}

function solveFully(initialStates, constraints, _opts) {
  const states = { ...initialStates };

  while (true) {
    const reduced = reduceAll(constraints, states);
    if (reduced.some(({ mines }) => mines === CONTRADICTION)) return { states, ok: false };

    let progress = false;
    for (const { unk, mines } of reduced) {
      const state = forcedState(unk.length, mines);
      if (!state) continue;
      if (!assignState(states, unk, state)) return { states, ok: false };
      progress = true;
    }
    if (progress) continue;

    const pairs = applyPairRules(reduced, states);
    if (!pairs.ok || !pairs.progress) return { states, ok: pairs.ok };
  }
}

function findHint(orient, g, cols, rows, settings, totalMines) {
  const initial = {};
  for (let c = 0; c < cols; c++) {
    for (let r = 0; r < rows; r++) {
      const cell = g[c][r];
      if (!cell.active) continue;

      const key = `${c},${r}`;
      if (cell.revealed && !cell.isMine) initial[key] = 'safe';
      else if (cell.revealed || cell.autoFlagged) initial[key] = 'mine';
      else initial[key] = 'unknown';
    }
  }

  const constraints = buildConstraints(orient, g, cols, rows, settings, totalMines);
  const { states, ok } = solveFully(initial, constraints);
  if (!ok) return null;

  let flaggedSafe = null;
  for (let c = 0; c < cols; c++) {
    for (let r = 0; r < rows; r++) {
      const cell = g[c][r];
      if (!cell.active || cell.revealed) continue;

      const state = states[`${c},${r}`];
      if (cell.flagged) {
        if (!flaggedSafe && !cell.autoFlagged && state === 'safe') {
          flaggedSafe = { col: c, row: r, action: 'reveal' };
        }
        continue;
      }
      if (state === 'safe') return { col: c, row: r, action: 'reveal' };
      if (state === 'mine') return { col: c, row: r, action: 'flag' };
    }
  }
  return flaggedSafe;
}

function isSolvableNoGuess(orient, g, cols, rows, settings, totalMines, initialStates) {
  if (initialStates == null) {
    initialStates = {};
    for (let c = 0; c < cols; c++) {
      for (let r = 0; r < rows; r++) {
        const cell = g[c][r];
        if (!cell.active) continue;

        let state = 'unknown';
        if (cell.isMine) {
          if (cell.revealed || cell.autoFlagged) state = 'mine';
        } else if (cell.revealed || cell.isGiven) {
          state = 'safe';
        }
        initialStates[`${c},${r}`] = state;
      }
    }
  }

  const constraints = buildConstraints(orient, g, cols, rows, settings, totalMines);
  const { states, ok } = solveFully(initialStates, constraints);
  if (!ok) return false;

  for (let c = 0; c < cols; c++) {
    for (let r = 0; r < rows; r++) {
      const cell = g[c][r];
      if (cell.active && !cell.isMine && states[`${c},${r}`] !== 'safe') return false;
    }
  }
  return true;
}

module.exports = { buildConstraints, reduceAll, solveFully, findHint, isSolvableNoGuess };
