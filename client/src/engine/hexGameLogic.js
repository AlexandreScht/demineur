// GÉNÉRÉ depuis server/ — ne pas éditer
// Source : server/hexGameLogic.js — modifier la source puis lancer : node scripts/sync-engine.mjs
'use strict';
// Logique serveur Hexcells (classique + infini). CommonJS.
const { getNeighbors, buildLineSegments } = require('./hex/geometry');
const {
  generateShape, buildEmptyGrid, decorateAdjacency, placeMinesRandom, pickGivens, flood,
} = require('./hex/shape');
const { solveFully, findHint, isSolvableNoGuess, buildConstraints } = require('./hexSolver');

const DEFAULT_SETTINGS = {
  cols: 15, rows: 12, mineDensity: 0.22, holeDensity: 0.20, orientation: 'random', symmetry: 'none',
  showLineHints: true, showConsecutive: true, mistakesAllowed: 3, hintsCount: 3, noGuess: true,
  distantIndices: true, givenRatio: 0.08, distantRatio: 0.35,
};

const PRESETS = {
  easy: { cols: 11, rows: 9, mineDensity: 0.18, mistakesAllowed: 5, hintsCount: 5 },
  medium: { cols: 15, rows: 12, mineDensity: 0.22, mistakesAllowed: 3, hintsCount: 3 },
  hard: { cols: 19, rows: 16, mineDensity: 0.27, mistakesAllowed: 1, hintsCount: 2 },
};

const DEFAULT_INFINITE_OPTIONS = { restoreTool: true, restoreHeart: false, heartEvery: 3 };

const NO_GUESS_ATTEMPTS = 40;

function hashString(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function createRng(seed) {
  if (typeof seed === 'function') return seed;
  let a;
  if (seed === undefined || seed === null) a = Math.floor(Math.random() * 0x100000000) >>> 0;
  else if (typeof seed === 'string') a = hashString(seed);
  else a = (Number(seed) >>> 0);
  return function rng() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function initialStatesFor(g, cols, rows) {
  const states = {};
  for (let c = 0; c < cols; c++) {
    for (let r = 0; r < rows; r++) {
      const cell = g[c][r];
      if (!cell.active) continue;
      let s = 'unknown';
      if (cell.isMine) {
        if (cell.revealed || cell.autoFlagged) s = 'mine';
      } else if (cell.revealed || cell.isGiven) s = 'safe';
      states[`${c},${r}`] = s;
    }
  }
  return states;
}

function solveStates(orient, g, cols, rows, settings, totalMines) {
  const constraints = buildConstraints(orient, g, cols, rows, settings, totalMines);
  return solveFully(initialStatesFor(g, cols, rows), constraints);
}

function countMines(g) {
  let n = 0;
  for (const col of g) for (const cell of col) if (cell.active && cell.isMine) n++;
  return n;
}

class HexcellsGame {
  constructor(options = {}) {
    const { settings, preset, mode = 'classic', infiniteOptions, infinite, seed, rng } = options;
    this.settings = {
      ...DEFAULT_SETTINGS,
      ...(preset && PRESETS[preset] ? PRESETS[preset] : {}),
      ...(settings || {}),
    };
    this.infiniteOptions = { ...DEFAULT_INFINITE_OPTIONS, ...(infiniteOptions || infinite || {}) };
    const he = Math.floor(Number(this.infiniteOptions.heartEvery));
    this.infiniteOptions.heartEvery = Number.isFinite(he) && he >= 1 ? he : 3;

    this.mode = mode === 'infinite' ? 'infinite' : 'classic';
    this.seed = seed;
    this.rng = typeof rng === 'function' ? rng : createRng(seed);
    this.cols = this.settings.cols;
    this.rows = this.settings.rows;
    this.orient = 'pointy';
    this.grid = null;
    this.isGenerated = false;
    this.state = 'idle';
    this.totalMines = 0;
    this.minesLeft = 0;
    this.mistakes = 0;
    this.mistakesAtLevelStart = 0;
    this.initialHints = this.settings.hintsCount;
    this.hintsLeft = this.settings.hintsCount;
    this.startedAt = null;
    this.level = 1;
    this.score = 0;
    this.streak = 0;
    this.boardsCleared = 0;
    this.noGuessFallback = false;
  }

  getLivesRemaining() {
    if (this.settings.mistakesAllowed < 0) return Infinity;
    return Math.max(0, this.settings.mistakesAllowed - this.mistakes + 1);
  }

  computeMinesLeft() {
    if (!this.grid) return 0;
    let mines = 0;
    let flags = 0;
    for (const col of this.grid) {
      for (const cell of col) {
        if (!cell.active) continue;
        if (cell.isMine) mines++;
        if (cell.flagged || cell.autoFlagged) flags++;
      }
    }
    return Math.max(0, mines - flags);
  }

  initializeEmptyBoard(seed, { preGenerate = false } = {}) {
    if (seed !== undefined) {
      this.seed = seed;
      this.rng = createRng(seed);
    } else if (!this.rng) {
      this.rng = createRng(this.seed);
    }
    this.orient = this.settings.orientation === 'random'
      ? (this.rng() < 0.5 ? 'pointy' : 'flat')
      : (this.settings.orientation === 'flat' ? 'flat' : 'pointy');
    const shape = generateShape(this.orient, this.cols, this.rows, this.settings.holeDensity,
      this.settings.symmetry, this.rng);
    this.grid = buildEmptyGrid(this.cols, this.rows, shape);
    let activeCount = 0;
    for (const col of this.grid) for (const cell of col) if (cell.active) activeCount++;
    this.totalMines = Math.max(1, Math.min(activeCount - 1,
      Math.round(activeCount * this.settings.mineDensity)));
    this.minesLeft = this.totalMines;
    this.isGenerated = false;
    this.state = 'idle';
    this.startedAt = null;
    this.noGuessFallback = false;

    if (preGenerate) {
      const active = [];
      for (const col of this.grid) for (const cell of col) if (cell.active) active.push(cell);
      const pick = active[Math.min(active.length - 1, Math.floor(this.rng() * active.length))];
      this.generateBoard({ col: pick.col, row: pick.row });
      if (!this.grid[pick.col][pick.row].revealed) {
        this.grid = flood(this.orient, this.grid, pick.col, pick.row, this.cols, this.rows);
      }
      this.state = this.checkWin() ? 'won' : 'playing';
      this.startedAt = Date.now();
    }
    return this;
  }

  _buildAttempt(base, forbid, firstClick, withGivens) {
    const { cols, rows, orient, settings, rng } = this;
    const g = placeMinesRandom(base, cols, rows, this.totalMines, forbid, rng);
    decorateAdjacency(orient, g, cols, rows);
    if (withGivens) {
      pickGivens(orient, g, cols, rows, settings, forbid, rng);
    }
    return withGivens && firstClick
      ? flood(orient, g, firstClick.col, firstClick.row, cols, rows)
      : g;
  }

  generateBoard(firstClick) {
    const { cols, rows, orient, settings } = this;
    const base = this.grid;
    const forbid = new Set();
    if (firstClick) {
      forbid.add(`${firstClick.col},${firstClick.row}`);
      for (const [nc, nr] of getNeighbors(orient, firstClick.col, firstClick.row, cols, rows)) {
        forbid.add(`${nc},${nr}`);
      }
    }

    let result = null;
    this.noGuessFallback = false;

    if (settings.noGuess) {
      let best = null;
      let bestScore = -1;
      for (let i = 0; i < NO_GUESS_ATTEMPTS; i++) {
        const g = this._buildAttempt(base, forbid, firstClick, true);
        if (isSolvableNoGuess(orient, g, cols, rows, settings, this.totalMines)) {
          result = g;
          break;
        }
        const { states } = solveStates(orient, g, cols, rows, settings, this.totalMines);
        let score = 0;
        for (let c = 0; c < cols; c++) {
          for (let r = 0; r < rows; r++) {
            const cell = g[c][r];
            if (cell.active && !cell.isMine && states[`${c},${r}`] === 'safe') score++;
          }
        }
        if (score > bestScore) { bestScore = score; best = g; }
      }
      if (!result) {
        result = best;
        const limit = cols * rows;
        for (let i = 0; i < limit; i++) {
          if (isSolvableNoGuess(orient, result, cols, rows, settings, this.totalMines)) break;
          const { states } = solveStates(orient, result, cols, rows, settings, this.totalMines);
          let target = null;
          for (let c = 0; c < cols && !target; c++) {
            for (let r = 0; r < rows; r++) {
              const cell = result[c][r];
              if (cell.active && !cell.isMine && states[`${c},${r}`] !== 'safe') {
                target = cell;
                break;
              }
            }
          }
          if (!target) break;
          target.isGiven = true;
          target.revealed = true;
        }
        this.noGuessFallback = true;
      }
    } else {
      result = this._buildAttempt(base, forbid, firstClick, false);
      if (firstClick) result = flood(orient, result, firstClick.col, firstClick.row, cols, rows);
    }

    this.grid = result;
    this.totalMines = countMines(result);
    this.minesLeft = this.computeMinesLeft();
    this.isGenerated = true;
  }

  checkWin() {
    if (!this.isGenerated || !this.grid) return false;
    for (const col of this.grid) {
      for (const cell of col) {
        if (cell.active && !cell.isMine && !cell.revealed) return false;
      }
    }
    return true;
  }

  _revealedKeys() {
    const set = new Set();
    for (const col of this.grid) for (const cell of col) if (cell.revealed) set.add(`${cell.col},${cell.row}`);
    return set;
  }

  _collectRevealed(before) {
    const changes = [];
    for (const col of this.grid) {
      for (const cell of col) {
        if (cell.revealed && !(before && before.has(`${cell.col},${cell.row}`))) changes.push(cell);
      }
    }
    return changes;
  }

  reveal(col, row) {
    const ignored = () => ({
      changes: [], ignored: true, hitMine: false, mistake: false, lost: false, won: false, state: this.state,
    });
    if (!this.grid || this.state === 'won' || this.state === 'lost') return ignored();
    if (!Number.isInteger(col) || !Number.isInteger(row)
      || col < 0 || col >= this.cols || row < 0 || row >= this.rows) return ignored();
    const cell = this.grid[col][row];
    if (!cell.active || cell.revealed || cell.flagged || cell.questioned) return ignored();

    if (!this.isGenerated) {
      this.generateBoard({ col, row });
      if (!this.grid[col][row].revealed) {
        this.grid = flood(this.orient, this.grid, col, row, this.cols, this.rows);
      }
      this.startedAt = Date.now();
      const changes = this._collectRevealed(null);
      const won = this.checkWin();
      this.state = won ? 'won' : 'playing';
      return {
        changes, generated: true, hitMine: false, mistake: false, lost: false, won,
        state: this.state, minesLeft: this.minesLeft, mistakes: this.mistakes,
      };
    }

    if (cell.isMine) {
      this.mistakes += 1;
      cell.revealed = true;
      cell.flagged = true;
      cell.autoFlagged = true;
      this.minesLeft = this.computeMinesLeft();
      const lost = this.settings.mistakesAllowed >= 0 && this.mistakes > this.settings.mistakesAllowed;
      if (lost) {
        this.state = 'lost';
        for (const c of this.grid) for (const x of c) if (x.active && x.isMine) x.revealed = true;
      }
      return {
        changes: [cell], generated: false, hitMine: true, mistake: true, lost, won: false,
        state: this.state, mistakes: this.mistakes, livesRemaining: this.getLivesRemaining(),
        minesLeft: this.minesLeft,
      };
    }

    const before = this._revealedKeys();
    this.grid = flood(this.orient, this.grid, col, row, this.cols, this.rows);
    const changes = this._collectRevealed(before);
    const won = this.checkWin();
    if (won) this.state = 'won';
    return {
      changes, generated: false, hitMine: false, mistake: false, lost: false, won,
      state: this.state, minesLeft: this.minesLeft,
    };
  }

  // Without `mark`: cycle none, flag, "?". With it: set that mark (0: none, 1: flag, 2: "?").
  // "?" is a mere note: it protects the cell like a flag but never counts as one.
  toggleFlag(col, row, mark) {
    if (!this.grid || this.state === 'won' || this.state === 'lost') return null;
    if (!Number.isInteger(col) || !Number.isInteger(row)
      || col < 0 || col >= this.cols || row < 0 || row >= this.rows) return null;
    if (mark !== undefined && ![0, 1, 2].includes(mark)) return null;
    const cell = this.grid[col][row];
    if (!cell.active || cell.revealed || cell.autoFlagged) return null;
    const next = mark ?? (cell.flagged ? 2 : cell.questioned ? 0 : 1);
    cell.flagged = next === 1;
    cell.questioned = next === 2;
    this.minesLeft = this.computeMinesLeft();
    return { col, row, flagged: cell.flagged, questioned: cell.questioned, minesLeft: this.minesLeft };
  }

  useHint() {
    if (!this.isGenerated || this.state !== 'playing' || this.hintsLeft <= 0) return null;
    const hint = findHint(this.orient, this.grid, this.cols, this.rows, this.settings, this.totalMines);
    if (!hint) return null;
    this.hintsLeft -= 1;
    return { col: hint.col, row: hint.row, action: hint.action, hintsLeft: this.hintsLeft };
  }

  applyBoardRewards() {
    this.boardsCleared += 1;
    this.score += 1;
    const rewards = { hint: 0, heart: 0 };
    if (this.infiniteOptions.restoreTool && this.hintsLeft < this.initialHints) {
      this.hintsLeft = Math.min(this.initialHints, this.hintsLeft + 1);
      rewards.hint = 1;
    }
    if (this.infiniteOptions.restoreHeart
      && this.boardsCleared % this.infiniteOptions.heartEvery === 0 && this.mistakes > 0) {
      this.mistakes = Math.max(0, this.mistakes - 1);
      rewards.heart = 1;
    }
    return {
      rewards, boardsCleared: this.boardsCleared, hintsLeft: this.hintsLeft,
      mistakes: this.mistakes, livesRemaining: this.getLivesRemaining(),
    };
  }

  initializeNextLevel(seed, { preGenerate = true } = {}) {
    if (this.mistakes === this.mistakesAtLevelStart) this.streak += 1;
    else this.streak = 0;
    const rewardResult = this.applyBoardRewards();
    this.level += 1;
    this.mistakesAtLevelStart = this.mistakes;
    this.initializeEmptyBoard(seed, { preGenerate });
    return {
      level: this.level, score: this.score, streak: this.streak, boardsCleared: this.boardsCleared,
      rewards: rewardResult.rewards, mistakes: this.mistakes, hintsLeft: this.hintsLeft,
    };
  }

  getLineHints() {
    if (!this.isGenerated || !this.settings.showLineHints || !this.grid) return null;
    if (this.orient === 'flat') {
      return Array.from({ length: this.cols }, (_, c) => ({
        axis: 'col', index: c, segments: buildLineSegments(this.grid[c]),
      }));
    }
    return Array.from({ length: this.rows }, (_, r) => ({
      axis: 'row', index: r,
      segments: buildLineSegments(Array.from({ length: this.cols }, (_, c) => this.grid[c][r])),
    }));
  }

  // Vue publique d'une cellule : ce qu'un client a le droit de savoir (aucune donnée cachée d'une case fermée).
  cellView(col, row, { revealAll = false } = {}) {
    const cell = this.grid[col][row];
    const shown = cell.revealed || revealAll;
    if (!cell.active) {
      return { col, row, active: false, revealed: false, flagged: false };
    }
    if (!shown) {
      return {
        col, row, active: true, revealed: false, flagged: cell.flagged,
        ...(cell.questioned ? { questioned: true } : {}),
      };
    }
    if (cell.isMine) {
      return {
        col, row, active: true, revealed: true, flagged: cell.flagged, isMine: true,
        ...(cell.autoFlagged ? { autoFlagged: true } : {}),
      };
    }
    return {
      col, row, active: true, revealed: true, flagged: cell.flagged,
      isGiven: cell.isGiven, isDistant: cell.isDistant,
      adjacentMines: cell.isDistant ? 0 : cell.adjacentMines,
      adjacentConsecutive: cell.isDistant ? true : cell.adjacentConsecutive,
      distantMines: cell.isDistant ? cell.distantMines : 0,
    };
  }

  toClientView({ revealAll = false } = {}) {
    const grid = [];
    if (this.grid) {
      for (let c = 0; c < this.cols; c++) {
        const column = [];
        for (let r = 0; r < this.rows; r++) column.push(this.cellView(c, r, { revealAll }));
        grid.push(column);
      }
    }
    return {
      orient: this.orient, cols: this.cols, rows: this.rows, grid, lineHints: this.getLineHints(),
      minesPlaced: this.isGenerated, gameState: this.state,
      totalMines: this.totalMines, minesLeft: this.minesLeft, mistakes: this.mistakes,
      livesRemaining: this.getLivesRemaining(), hintsLeft: this.hintsLeft, initialHints: this.initialHints,
      level: this.level, score: this.score, streak: this.streak, boardsCleared: this.boardsCleared,
      settings: { ...this.settings }, mode: this.mode, infiniteOptions: { ...this.infiniteOptions },
      startedAt: this.startedAt,
    };
  }
}

module.exports = { HexcellsGame, DEFAULT_SETTINGS, PRESETS, DEFAULT_INFINITE_OPTIONS, createRng };
