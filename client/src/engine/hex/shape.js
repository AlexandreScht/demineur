// GÉNÉRÉ depuis server/ — ne pas éditer
// Source : server/hex/shape.js — modifier la source puis lancer : node scripts/sync-engine.mjs
const { getNeighbors, withinRadius, checkAdjacentConsecutive } = require('./geometry');

// Carve random holes. Returns [col][row] mask of active cells.
function generateShape(orient, cols, rows, holeDensity, sym, rng = Math.random) {
  if (holeDensity < 0.02) {
    return Array.from({ length: cols }, () => Array(rows).fill(true));
  }
  const active = Array.from({ length: cols }, () => Array(rows).fill(true));
  const total = cols * rows;
  const targetRemove = Math.floor(total * holeDensity);
  let removed = 0;

  const interior = [];
  const margin = Math.max(1, Math.floor(Math.min(cols, rows) * 0.15));
  for (let c = margin; c < cols - margin; c++) {
    for (let r = margin; r < rows - margin; r++) {
      interior.push([c, r]);
    }
  }
  for (let i = interior.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [interior[i], interior[j]] = [interior[j], interior[i]];
  }

  const numCarves = 3 + Math.floor(rng() * 5);
  for (let k = 0; k < numCarves && removed < targetRemove; k++) {
    let [c, r] = interior.length > 0 ? interior[k % interior.length] : [Math.floor(cols / 2), Math.floor(rows / 2)];
    const len = 3 + Math.floor(rng() * 9);
    for (let i = 0; i < len && removed < targetRemove; i++) {
      if (c >= 0 && c < cols && r >= 0 && r < rows && active[c][r]) {
        active[c][r] = false;
        removed++;
      }
      const ns = getNeighbors(orient, c, r, cols, rows);
      if (ns.length === 0) break;
      [c, r] = ns[Math.floor(rng() * ns.length)];
    }
  }

  const numHoles = 2 + Math.floor(rng() * 3);
  for (let i = 0; i < numHoles; i++) {
    let attempts = 0;
    while (attempts++ < 50 && removed < targetRemove) {
      const hc = Math.floor(rng() * cols);
      const hr = Math.floor(rng() * rows);
      if (active[hc][hr]) {
        active[hc][hr] = false;
        removed++;
        break;
      }
    }
  }

  const symmetric = applySymmetry(active, cols, rows, sym);
  const connected = keepLargestComponent(orient, symmetric, cols, rows);

  let count = 0;
  for (let c = 0; c < cols; c++) for (let r = 0; r < rows; r++) if (connected[c][r]) count++;
  if (count < total * 0.45) {
    return Array.from({ length: cols }, () => Array(rows).fill(true));
  }
  return connected;
}

function applySymmetry(active, cols, rows, sym) {
  if (sym === "none") return active;
  const result = active.map(c => c.slice());
  for (let c = 0; c < cols; c++) {
    for (let r = 0; r < rows; r++) {
      if (!active[c][r]) {
        let mc = c, mr = r;
        if (sym === "horizontal") { mc = cols - 1 - c; }
        else if (sym === "radial")     { mc = cols - 1 - c; mr = rows - 1 - r; }
        if (mc >= 0 && mc < cols && mr >= 0 && mr < rows) result[mc][mr] = false;
      }
    }
  }
  return result;
}

function keepLargestComponent(orient, active, cols, rows) {
  const visited = Array.from({ length: cols }, () => Array(rows).fill(false));
  const components = [];

  for (let c = 0; c < cols; c++) {
    for (let r = 0; r < rows; r++) {
      if (!active[c][r] || visited[c][r]) continue;
      const comp = [];
      const queue = [[c, r]];
      while (queue.length) {
        const [qc, qr] = queue.shift();
        if (visited[qc][qr]) continue;
        visited[qc][qr] = true;
        comp.push([qc, qr]);
        for (const [nc, nr] of getNeighbors(orient, qc, qr, cols, rows)) {
          if (active[nc][nr] && !visited[nc][nr]) queue.push([nc, nr]);
        }
      }
      components.push(comp);
    }
  }

  if (components.length <= 1) return active;
  let largest = components[0];
  for (const comp of components) if (comp.length > largest.length) largest = comp;
  const result = Array.from({ length: cols }, () => Array(rows).fill(false));
  for (const [c, r] of largest) result[c][r] = true;
  return result;
}

function buildEmptyGrid(cols, rows, shape) {
  return Array.from({ length: cols }, (_, col) =>
    Array.from({ length: rows }, (_, row) => ({
      col, row,
      isMine: false, revealed: false, flagged: false, questioned: false, autoFlagged: false, adjacentMines: 0,
      adjacentConsecutive: true,
      active: shape[col][row],
      isGiven: false, isDistant: false, distantMines: 0,
    }))
  );
}

// Decorate: compute adjacencies + consecutiveness for every active cell.
function decorateAdjacency(orient, g, cols, rows) {
  for (let c = 0; c < cols; c++) {
    for (let r = 0; r < rows; r++) {
      if (g[c][r].active && !g[c][r].isMine) {
        g[c][r].adjacentMines = getNeighbors(orient, c, r, cols, rows)
          .filter(([nc, nr]) => g[nc][nr].active && g[nc][nr].isMine).length;
        g[c][r].adjacentConsecutive = checkAdjacentConsecutive(orient, c, r, cols, rows, g);
      }
    }
  }
}

function placeMinesRandom(base, cols, rows, mines, forbidden, rng = Math.random) {
  const g = base.map(c => c.map(cell => ({ ...cell })));
  const placeable = [];
  for (let c = 0; c < cols; c++) {
    for (let r = 0; r < rows; r++) {
      if (g[c][r].active && !forbidden.has(`${c},${r}`)) placeable.push([c, r]);
    }
  }
  for (let i = placeable.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [placeable[i], placeable[j]] = [placeable[j], placeable[i]];
  }
  const actual = Math.min(mines, placeable.length);
  for (let i = 0; i < actual; i++) {
    const [c, r] = placeable[i];
    g[c][r].isMine = true;
  }
  return g;
}

// Pick K safe non-mine cells as "givens", optionally distant.
function pickGivens(orient, g, cols, rows, settings, exclude, rng = Math.random) {
  const candidates = [];
  for (let c = 0; c < cols; c++) {
    for (let r = 0; r < rows; r++) {
      const cell = g[c][r];
      if (!cell.active || cell.isMine) continue;
      if (exclude.has(`${c},${r}`)) continue;
      candidates.push([c, r]);
    }
  }
  for (let i = candidates.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
  }

  const numGivens = Math.floor(candidates.length * settings.givenRatio);
  const numDistant = settings.distantIndices ? Math.floor(numGivens * settings.distantRatio) : 0;

  for (let i = 0; i < numGivens && i < candidates.length; i++) {
    const [c, r] = candidates[i];
    g[c][r].isGiven = true;
    g[c][r].revealed = true;
    if (i < numDistant) {
      g[c][r].isDistant = true;
      const within = withinRadius(orient, c, r, cols, rows, 2);
      g[c][r].distantMines = within
        .filter(([nc, nr]) => g[nc][nr].active && g[nc][nr].isMine).length;
    }
  }
}

function flood(orient, g, col, row, cols, rows) {
  const next = g.map(c => c.map(cell => ({ ...cell })));
  const queue = [[col, row]];
  const seen = new Set();
  while (queue.length) {
    const [c, r] = queue.shift();
    const k = `${c},${r}`;
    if (seen.has(k)) continue;
    seen.add(k);
    const cell = next[c][r];
    if (!cell.active || cell.revealed || cell.flagged || cell.questioned || cell.isMine) continue;
    cell.revealed = true;
    // Distant cells don't flood (their visible number means something different,
    // and the standard "0 = expand" rule doesn't apply to them).
    if (cell.adjacentMines === 0 && !cell.isDistant) {
      queue.push(...getNeighbors(orient, c, r, cols, rows));
    }
  }
  return next;
}

module.exports = {
  generateShape,
  applySymmetry,
  keepLargestComponent,
  buildEmptyGrid,
  decorateAdjacency,
  placeMinesRandom,
  pickGivens,
  flood,
};
