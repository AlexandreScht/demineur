'use strict';

const { createRng, randomSeed, shuffle } = require('../rng');
const MinesweeperGame = require('../gameLogic');
const { simulateMinesweeper } = require('../minesweeperSolver');
const { DEFAULT_SETTINGS, PRESETS } = require('../hexGameLogic');
const { getNeighbors, withinRadius, buildLineSegments } = require('../hex/geometry');
const { generateShape, buildEmptyGrid, placeMinesRandom, decorateAdjacency } = require('../hex/shape');
const { buildConstraints, solveFully } = require('../hexSolver');

const MIN_FLASH_RATIO = 0.30;
const MAX_FLASH_RATIO = 0.65;

const MINESWEEPER_PRESETS = {
  easy: { rows: 10, cols: 10, minesCount: 15 },
  medium: { rows: 16, cols: 16, minesCount: 50 },
  hard: { rows: 16, cols: 30, minesCount: 110 },
  hardcore: { rows: 20, cols: 35, minesCount: 150 },
};

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function flashRatio(target, rng) {
  if (Number.isFinite(target)) return clamp(target, MIN_FLASH_RATIO, MAX_FLASH_RATIO);
  const weighted = 0.46 * rng() + 0.34 * rng() + 0.20 * rng() ** 2;
  return MIN_FLASH_RATIO + (MAX_FLASH_RATIO - MIN_FLASH_RATIO) * weighted;
}

function generationBudget(options, defaultAttempts) {
  const attempts = Number.isSafeInteger(options.maxAttempts) && options.maxAttempts > 0
    ? options.maxAttempts : defaultAttempts;
  const duration = Number.isFinite(options.deadlineMs) ? Math.max(0, options.deadlineMs) : 4000;
  return { attempts, deadline: Date.now() + duration };
}

function checkDeadline(deadline) {
  if (Date.now() >= deadline) throw new Error('Délai de génération Flash dépassé.');
}

function validateSize(cols, rows) {
  if (!Number.isSafeInteger(cols) || cols < 1 || !Number.isSafeInteger(rows) || rows < 1) {
    throw new RangeError('Les dimensions Flash doivent être des entiers strictement positifs.');
  }
}

function tileCount(length) {
  return Math.max(length >= 4 ? 2 : 1, Math.ceil(length / 6));
}

class FlashLayout {
  constructor({ cells, neighbors, cols, rows, openField, numberField, target, headroom, attempt, rng }) {
    this.cells = cells;
    this.neighbors = neighbors;
    this.openField = openField;
    this.numberField = numberField;
    this.rng = rng;
    this.count = 0;
    this.safe = [];
    this.reserved = new Uint8Array(cells.length);

    const tileCols = tileCount(cols);
    const tileRows = tileCount(rows);
    const tiles = Array.from({ length: tileCols * tileRows }, () => ({ cells: [], opened: 0 }));
    this.tileFor = [];
    this.quadrants = [[], [], [], []];
    for (let index = 0; index < cells.length; index++) {
      const cell = cells[index];
      if (cell.active === false || cell.isMine) continue;
      const x = index % cols;
      const y = Math.floor(index / cols);
      const tile = tiles[Math.floor(y * tileRows / rows) * tileCols + Math.floor(x * tileCols / cols)];
      tile.cells.push(index);
      this.tileFor[index] = tile;
      this.safe.push(index);
      const left = x < cols / 2;
      const top = y < rows / 2;
      this.quadrants[(top ? 0 : 2) + (left ? 0 : 1)].push(index);
    }

    this.min = Math.ceil(this.safe.length * MIN_FLASH_RATIO);
    this.max = Math.floor(this.safe.length * MAX_FLASH_RATIO);
    const initialRatio = Math.max(MIN_FLASH_RATIO, target - headroom);
    this.initial = clamp(Math.round(this.safe.length * initialRatio), this.min, this.max);
    this.tiles = shuffle(tiles.filter(tile => tile.cells.length), rng);
    // On sparse boards a large zero closure can make the original tile quotas infeasible.
    const tileTolerance = 0.15 + Math.max(0, attempt - 2) * 0.05;
    for (const tile of this.tiles) {
      shuffle(tile.cells, rng);
      const size = tile.cells.length;
      tile.min = size < 2 ? 0 : Math.max(1, Math.round(size * Math.max(0.10, target - tileTolerance)));
      tile.max = size < 2 ? size : Math.min(size - 1, Math.round(size * Math.min(0.90, target + tileTolerance)));
      tile.goal = clamp(Math.round(size * (initialRatio + (rng() - 0.5) * 0.16)), tile.min, tile.max);
    }
  }

  isOpen(index) {
    return this.cells[index][this.openField];
  }

  floods(index) {
    const cell = this.cells[index];
    return cell[this.numberField] === 0 && !cell.isDistant && !cell.lyingNumbers;
  }

  open(index) {
    this.cells[index][this.openField] = true;
    this.tileFor[index].opened++;
    this.count++;
  }

  reveal(start, limit) {
    const tile = this.tileFor[start];
    if (this.isOpen(start) || this.reserved[start] || this.count >= limit || tile.opened >= tile.max) return false;
    if (!this.floods(start)) {
      this.open(start);
      return true;
    }

    // Collect the entire zero closure before changing the board or the quotas.
    const pending = new Set([start]);
    const additions = new Map([[tile, 1]]);
    for (const index of pending) {
      if (!this.floods(index)) continue;
      for (const next of this.neighbors[index]) {
        const nextTile = this.tileFor[next];
        if (!nextTile || this.isOpen(next) || pending.has(next)) continue;
        const added = (additions.get(nextTile) ?? 0) + 1;
        if (this.reserved[next] || this.count + pending.size >= limit || nextTile.opened + added > nextTile.max) {
          return false;
        }
        pending.add(next);
        additions.set(nextTile, added);
      }
    }
    for (const index of pending) this.open(index);
    return true;
  }

  startIsolatedPocket() {
    // Keep a ring of closed safe cells around one clue so pockets cannot all merge.
    const candidates = this.safe.filter(index => !this.floods(index)).map(index => ({
      index,
      ring: this.neighbors[index].filter(next => this.tileFor[next]),
      tie: this.rng(),
    }));
    candidates.sort((a, b) => a.ring.length - b.ring.length || a.tie - b.tie);
    for (const { index, ring } of candidates) {
      if (this.safe.length - ring.length < this.min) continue;
      const blockedByTile = new Map();
      for (const next of ring) {
        const tile = this.tileFor[next];
        blockedByTile.set(tile, (blockedByTile.get(tile) ?? 0) + 1);
      }
      if ([...blockedByTile].some(([tile, count]) => tile.cells.length - count < tile.min)) continue;
      this.open(index);
      for (const next of ring) this.reserved[next] = 1;
      return true;
    }
    return false;
  }

  growPocket(tile, quota, limit) {
    const candidates = [[], [], []];
    for (const index of tile.cells) {
      if (this.isOpen(index) || this.reserved[index]) continue;
      const priority = this.floods(index) ? 2 : Number(this.neighbors[index].some(next => this.isOpen(next)));
      candidates[priority].push(index);
    }
    const seed = candidates.flat().find(index => this.reveal(index, limit));
    if (seed === undefined) return false;

    const queue = [seed];
    const visited = new Set(queue);
    const pocketLimit = Math.min(quota, tile.opened + 2 + Math.floor(this.rng() * 4));
    for (let i = 0; i < queue.length && tile.opened < pocketLimit && this.count < limit; i++) {
      for (const next of this.neighbors[queue[i]]) {
        if (tile.opened >= pocketLimit || this.count >= limit) break;
        if (this.tileFor[next] !== tile || visited.has(next) || this.isOpen(next)) continue;
        visited.add(next);
        const acceptance = 0.35 + 0.5 * this.rng();
        if (!this.floods(next) && this.rng() < acceptance && this.reveal(next, limit)) queue.push(next);
      }
    }
    return true;
  }

  fill(quota, stopAt, limit) {
    while (this.count < stopAt) {
      const before = this.count;
      for (const tile of this.tiles) {
        if (this.count >= stopAt) break;
        if (tile.opened < tile[quota]) this.growPocket(tile, tile[quota], limit);
      }
      if (this.count === before) break;
    }
  }

  initialize() {
    if (this.max < 2 || this.min > this.max || !this.startIsolatedPocket()) return false;
    this.fill('min', this.initial, this.initial);
    this.fill('goal', this.initial, this.initial);
    this.fill('max', this.initial, this.initial);
    // A closure that could not fit the target may still fit the allowed band.
    this.fill('min', this.max, this.max);
    this.fill('max', this.min, this.max);
    return this.hasValidDistribution();
  }

  hasValidDistribution() {
    if (this.count < this.min || this.count > this.max || this.tiles.some(tile => tile.opened < tile.min)) {
      return false;
    }
    const mixed = this.quadrants.filter(indices => {
      const opened = indices.filter(index => this.isOpen(index)).length;
      return opened > 0 && opened < indices.length;
    });
    return mixed.length >= 2;
  }

  repair(isUnknown) {
    // Prefer a clue on the frontier of a small region that the solver left unresolved.
    const regionSizes = new Uint32Array(this.cells.length);
    for (const start of this.safe) {
      if (regionSizes[start] || !isUnknown(start)) continue;
      const region = [start];
      regionSizes[start] = 1;
      for (let i = 0; i < region.length; i++) {
        for (const next of this.neighbors[region[i]]) {
          if (regionSizes[next] || !isUnknown(next)) continue;
          regionSizes[next] = 1;
          region.push(next);
        }
      }
      for (const index of region) regionSizes[index] = region.length;
    }
    const candidates = this.safe.filter(index => regionSizes[index] && !this.reserved[index]).map(index => ({
      index,
      zero: Number(this.floods(index)),
      size: regionSizes[index],
      frontier: Number(this.neighbors[index].some(next => !isUnknown(next))),
      fill: this.tileFor[index].opened / this.tileFor[index].cells.length,
      tie: this.rng(),
    }));
    candidates.sort((a, b) => a.zero - b.zero || a.size - b.size || b.frontier - a.frontier ||
      a.fill - b.fill || a.tie - b.tie);
    return candidates.some(({ index }) => this.reveal(index, this.max));
  }

  markSurroundedMines(flagField, flag) {
    for (let index = 0; index < this.cells.length; index++) {
      const cell = this.cells[index];
      if (cell.isMine && this.neighbors[index].every(next => this.isOpen(next))) cell[flagField] = flag;
    }
  }
}

function squareNeighbors({ x, y }, cols, rows) {
  const neighbors = [];
  for (let ny = Math.max(0, y - 1); ny <= Math.min(rows - 1, y + 1); ny++) {
    for (let nx = Math.max(0, x - 1); nx <= Math.min(cols - 1, x + 1); nx++) {
      if (nx !== x || ny !== y) neighbors.push(ny * cols + nx);
    }
  }
  return neighbors;
}

function verifyMinesweeper(game, cells, useLies, rng, deadline) {
  const { grid, minesCount } = game;
  if (useLies) game.applyLyingNumbers(rng);
  const lies = useLies ? shuffle(cells.filter(cell => cell.lyingNumbers), rng) : [];
  let retained = lies.length;
  for (;;) {
    if (useLies && retained === 0) game.applyLyingNumbersVerified(rng, [], { deadline, maxChecks: 8 });
    checkDeadline(deadline);
    const { solved } = simulateMinesweeper(grid, { totalMines: minesCount });
    checkDeadline(deadline);
    if (solved || retained === 0) return solved;
    // Verify batches, rolling back a subset whenever its clues make the board ambiguous.
    const nextCount = Math.floor(retained / 2);
    while (retained > nextCount) lies[--retained].lyingNumbers = null;
  }
}

function generateFlashMinesweeper(options = {}, seed) {
  const difficulty = options.difficulty ?? 'medium';
  const preset = Object.hasOwn(MINESWEEPER_PRESETS, difficulty)
    ? MINESWEEPER_PRESETS[difficulty] : MINESWEEPER_PRESETS.medium;
  const rows = options.rows ?? preset.rows;
  const cols = options.cols ?? preset.cols;
  validateSize(cols, rows);
  const requestedMines = options.minesCount ?? options.mines ?? preset.minesCount;
  if (!Number.isFinite(requestedMines)) throw new RangeError('Le nombre de mines doit être fini.');
  const minesCount = clamp(Math.trunc(requestedMines), 0, rows * cols - 1);
  if (minesCount === 0 || rows * cols - minesCount < 4) {
    throw new RangeError('Un plateau Flash Démineur exige une mine et au moins quatre cases sûres.');
  }
  const usedSeed = seed ?? options.seed ?? randomSeed();
  const rng = createRng(usedSeed);
  const target = flashRatio(options.targetRatio, rng);
  const { attempts, deadline } = generationBudget(options, 24);
  const game = new MinesweeperGame(rows, cols, minesCount, 'classic', 3, difficulty, 0,
    options.allowLying, options.lyingChance);
  const useLies = options.allowLying || difficulty === 'hardcore';

  for (let attempt = 0; attempt < attempts; attempt++) {
    checkDeadline(deadline);
    game.initializeEmptyGrid();
    const grid = game.grid;
    const cells = grid.flat();
    for (const cell of shuffle(cells.slice(), rng).slice(0, minesCount)) cell.isMine = true;
    game.calculateNumbers();
    const neighbors = cells.map(cell => squareNeighbors(cell, cols, rows));
    const layout = new FlashLayout({
      cells, neighbors, cols, rows, openField: 'isOpen', numberField: 'neighborCount',
      target, headroom: cells.length >= 400 ? 0.05 : 0.02, attempt, rng,
    });
    if (!layout.initialize()) continue;

    const solve = () => simulateMinesweeper(grid, {
      totalMines: minesCount, maxCspNodes: 50000, maxComponentSize: 32, deadline,
    });
    let sim = solve();
    while (sim.ok && !sim.solved && layout.count < layout.max) {
      checkDeadline(deadline);
      if (!layout.repair(index => sim.states[index] < 0)) break;
      sim = solve();
    }
    checkDeadline(deadline);
    if (!sim.solved || !layout.hasValidDistribution()) continue;

    layout.markSurroundedMines('flag', 1);
    if (verifyMinesweeper(game, cells, useLies, rng, deadline)) {
      return { grid, rows, cols, minesCount, revealedRatio: layout.count / layout.safe.length, solvable: true, seed: usedSeed };
    }
  }
  throw new Error('Aucun plateau Flash Démineur valide dans le budget de génération.');
}

function addDistantClues(layout, orient, grid, cols, rows, settings, rng) {
  if (!settings.distantIndices || !Number.isFinite(settings.distantRatio)) return;
  const candidates = shuffle(layout.safe.filter(index => layout.isOpen(index)), rng);
  const count = Math.floor(candidates.length * clamp(settings.distantRatio, 0, 0.5));
  for (const index of candidates.slice(0, count)) {
    const cell = layout.cells[index];
    cell.isDistant = true;
    cell.distantMines = withinRadius(orient, cell.col, cell.row, cols, rows, 2)
      .filter(([c, r]) => grid[c][r].active && grid[c][r].isMine).length;
  }
}

function hexLineHints(orient, grid, cols, rows) {
  const flat = orient === 'flat';
  return Array.from({ length: flat ? cols : rows }, (_, index) => ({
    axis: flat ? 'col' : 'row', index,
    segments: buildLineSegments(flat ? grid[index] : grid.map(col => col[index])),
  }));
}

function generateFlashHexcells(options = {}, seed) {
  const usedSeed = seed ?? options.seed ?? randomSeed();
  const rng = createRng(usedSeed);
  const target = flashRatio(options.targetRatio, rng);
  const name = options.preset ?? options.difficulty;
  const preset = Object.hasOwn(PRESETS, name) ? PRESETS[name] : {};
  const settings = { ...DEFAULT_SETTINGS, ...preset, ...options.settings };
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (options[key] !== undefined) settings[key] = options[key];
  }
  settings.noGuess = true;
  const { cols, rows, mineDensity, holeDensity, symmetry, orientation } = settings;
  validateSize(cols, rows);
  if (!Number.isFinite(mineDensity) || !Number.isFinite(holeDensity)) {
    throw new RangeError('Les densités Hexcells doivent être finies.');
  }
  const orient = orientation === 'random' ? (rng() < 0.5 ? 'pointy' : 'flat')
    : (orientation === 'flat' ? 'flat' : 'pointy');
  const { attempts, deadline } = generationBudget(options, 30);

  for (let attempt = 0; attempt < attempts; attempt++) {
    checkDeadline(deadline);
    const shape = generateShape(orient, cols, rows, holeDensity, symmetry, rng);
    const activeCount = shape.flat().filter(Boolean).length;
    if (activeCount < 2) continue;
    const totalMines = clamp(Math.round(activeCount * mineDensity), 1, activeCount - 1);
    const base = buildEmptyGrid(cols, rows, shape);
    const grid = placeMinesRandom(base, cols, rows, totalMines, new Set(), rng);
    decorateAdjacency(orient, grid, cols, rows);
    const cells = Array.from({ length: rows * cols }, (_, index) => grid[index % cols][Math.floor(index / cols)]);
    const neighbors = cells.map(({ col, row, active }) => active
      ? getNeighbors(orient, col, row, cols, rows).filter(([c, r]) => grid[c][r].active).map(([c, r]) => r * cols + c)
      : []);
    const layout = new FlashLayout({
      cells, neighbors, cols, rows, openField: 'revealed', numberField: 'adjacentMines',
      target, headroom: 0.02, attempt, rng,
    });
    if (!layout.initialize()) continue;
    addDistantClues(layout, orient, grid, cols, rows, settings, rng);

    // Only the initial states change during repairs, so the clues can be built once.
    const constraints = buildConstraints(orient, grid, cols, rows, settings, totalMines);
    const keys = cells.map(cell => `${cell.col},${cell.row}`);
    while (true) {
      checkDeadline(deadline);
      const initialStates = {};
      for (const index of layout.safe) if (layout.isOpen(index)) initialStates[keys[index]] = 'safe';
      const { states, ok } = solveFully(initialStates, constraints);
      checkDeadline(deadline);
      if (!ok) break;
      if (layout.safe.every(index => states[keys[index]] === 'safe')) {
        if (!layout.hasValidDistribution()) break;
        layout.markSurroundedMines('flagged', true);
        const lineHints = settings.showLineHints ? hexLineHints(orient, grid, cols, rows) : null;
        return { orient, cols, rows, grid, totalMines, settings, revealedRatio: layout.count / layout.safe.length,
          solvable: true, seed: usedSeed, lineHints };
      }
      if (layout.count >= layout.max || !layout.repair(index => states[keys[index]] === undefined)) break;
    }
  }
  throw new Error('Aucun plateau Flash Hexcells valide dans le budget de génération.');
}

module.exports = {
  MIN_FLASH_RATIO,
  MAX_FLASH_RATIO,
  generateFlashMinesweeper,
  generateFlashHexcells,
};
