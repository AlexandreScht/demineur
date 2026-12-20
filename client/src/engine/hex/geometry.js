// GÉNÉRÉ depuis server/ — ne pas éditer
// Source : server/hex/geometry.js — modifier la source puis lancer : node scripts/sync-engine.mjs
// Pointy-top: odd-r offset (odd rows shifted right). Rows are straight horizontal lines.
// Flat-top: odd-q offset (odd cols shifted down). Cols are straight vertical lines.
function getNeighbors(orient, col, row, cols, rows) {
  let offsets;
  if (orient === "pointy") {
    const isOdd = row % 2 === 1;
    offsets = isOdd
      ? [[-1, 0], [1, 0], [0, -1], [1, -1], [0, 1], [1, 1]]
      : [[-1, 0], [1, 0], [-1, -1], [0, -1], [-1, 1], [0, 1]];
  } else {
    const isOdd = col % 2 === 1;
    offsets = isOdd
      ? [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, 1], [1, 1]]
      : [[-1, -1], [1, -1], [0, -1], [0, 1], [-1, 0], [1, 0]];
  }
  return offsets
    .map(([dc, dr]) => [col + dc, row + dr])
    .filter(([c, r]) => c >= 0 && c < cols && r >= 0 && r < rows);
}

function getNeighborsCyclic(orient, col, row, cols, rows) {
  let offsets;
  if (orient === "pointy") {
    const isOdd = row % 2 === 1;
    offsets = isOdd
      ? [[1, -1], [1, 0], [1, 1], [0, 1], [-1, 0], [0, -1]]
      : [[0, -1], [1, 0], [0, 1], [-1, 1], [-1, 0], [-1, -1]];
  } else {
    const isOdd = col % 2 === 1;
    offsets = isOdd
      ? [[0, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]]
      : [[0, -1], [1, -1], [1, 0], [0, 1], [-1, 0], [-1, -1]];
  }
  return offsets.map(([dc, dr]) => {
    const c = col + dc, r = row + dr;
    if (c < 0 || c >= cols || r < 0 || r >= rows) return null;
    return [c, r];
  });
}

function checkAdjacentConsecutive(orient, col, row, cols, rows, grid) {
  const cyclic = getNeighborsCyclic(orient, col, row, cols, rows);
  const states = [];
  for (const pos of cyclic) {
    if (pos === null) continue;
    const [c, r] = pos;
    if (!grid[c][r].active) continue;
    states.push(grid[c][r].isMine ? "mine" : "safe");
  }
  const mineCount = states.filter(s => s === "mine").length;
  if (mineCount <= 1 || mineCount === states.length) return true;
  let runs = 0;
  for (let i = 0; i < states.length; i++) {
    const prev = states[(i - 1 + states.length) % states.length];
    if (states[i] === "mine" && prev !== "mine") runs++;
  }
  return runs <= 1;
}

// BFS to depth R, excluding the source cell. Hex distance = number of edge steps.
function withinRadius(orient, col, row, cols, rows, R) {
  const visited = new Set([`${col},${row}`]);
  const queue = [[col, row, 0]];
  const out = [];
  while (queue.length) {
    const [c, r, d] = queue.shift();
    if (d > 0) out.push([c, r]);
    if (d < R) {
      for (const [nc, nr] of getNeighbors(orient, c, r, cols, rows)) {
        const k = `${nc},${nr}`;
        if (!visited.has(k)) { visited.add(k); queue.push([nc, nr, d + 1]); }
      }
    }
  }
  return out;
}

function buildLineSegments(cells) {
  const segs = [];
  let cur = [];
  let startIdx = -1;
  const flush = () => {
    if (cur.length === 0) return;
    let firstM = -1, lastM = -1, mc = 0;
    for (let i = 0; i < cur.length; i++) {
      if (cur[i].isMine) {
        if (firstM < 0) firstM = i;
        lastM = i;
        mc++;
      }
    }
    const consecutive = mc <= 1 || (lastM - firstM + 1) === mc;
    segs.push({ startIdx, length: cur.length, mineCount: mc, consecutive });
    cur = [];
  };
  for (let i = 0; i < cells.length; i++) {
    const cell = cells[i];
    if (cell?.active) {
      if (cur.length === 0) startIdx = i;
      cur.push(cell);
    } else {
      flush();
    }
  }
  flush();
  return segs;
}

function formatLineHint(count, consecutive, showConsec) {
  if (count <= 1 || !showConsec) return String(count);
  return consecutive ? `{${count}}` : `-${count}-`;
}

module.exports = {
  getNeighbors,
  getNeighborsCyclic,
  checkAdjacentConsecutive,
  withinRadius,
  buildLineSegments,
  formatLineHint,
};
