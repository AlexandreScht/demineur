// GÉNÉRÉ depuis server/ — ne pas éditer
// Source : server/gameLogic.js — modifier la source puis lancer : node scripts/sync-engine.mjs
const { createRng, randomSeed, shuffle, randInt } = require('./rng');
const { simulateMinesweeper } = require('./minesweeperSolver');

const NEIGHBORS = [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]];

function sanitizeInfiniteOptions(opts = {}) {
  opts ??= {};
  const heartEvery = Number(opts.heartEvery);
  return {
    restoreTool: opts.restoreTool === undefined ? true : Boolean(opts.restoreTool),
    restoreHeart: Boolean(opts.restoreHeart),
    heartEvery: Number.isNaN(heartEvery) ? 3 : Math.min(5, Math.max(3, Math.round(heartEvery))),
  };
}

function lyingPair(trueNum, rng) {
  const alternatives = [];
  for (let n = Math.max(1, trueNum - 3); n <= Math.min(8, trueNum + 3); n++) {
    if (n !== trueNum) alternatives.push(n);
  }
  const fakeNum = alternatives[randInt(alternatives.length, rng)];
  return rng() < 0.5 ? [trueNum, fakeNum] : [fakeNum, trueNum];
}

class MinesweeperGame {
  constructor(rows, cols, minesCount, mode = 'classic', hp = 3, difficulty = 'medium', customScans = 0, allowLying = false, lyingChance = 12.5, options = {}) {
    this.rows = rows;
    this.cols = cols;
    this.minesCount = minesCount;
    this.initialMinesCount = minesCount;
    this.mode = mode === 'hardcore' || mode === 'infinite' ? 'infinite' : 'classic';
    this.hp = hp;
    this.initialHp = hp; // remembered so restart_game can restore the starting HP
    this.difficulty = difficulty;
    this.customScans = customScans;
    this.allowLying = allowLying;
    this.lyingChance = lyingChance;
    this.grid = []; // Initialement vide
    this.isGenerated = false;
    
    // Scanner Logic
    if (difficulty === 'custom') this.scansAvailable = customScans;
    else if (difficulty === 'easy') this.scansAvailable = 1;
    else if (difficulty === 'medium') this.scansAvailable = 2;
    else this.scansAvailable = 3;
    this.initialScans = this.scansAvailable;
    this.boardsCleared = 0;
    this.noGuess = options && options.noGuess !== undefined ? Boolean(options.noGuess) : true;
    this.infiniteOptions = sanitizeInfiniteOptions(options && options.infiniteOptions);
  }

  applyBoardRewards() {
    this.boardsCleared++;
    const { restoreTool, restoreHeart, heartEvery } = this.infiniteOptions;
    const toolRestored = restoreTool && this.scansAvailable < this.initialScans;
    const heartRestored = restoreHeart && this.boardsCleared % heartEvery === 0 && this.hp < this.initialHp;
    if (toolRestored) this.scansAvailable = Math.min(this.initialScans, this.scansAvailable + 1);
    if (heartRestored) this.hp = Math.min(this.initialHp, this.hp + 1);
    return { toolRestored, heartRestored, scansAvailable: this.scansAvailable, hp: this.hp };
  }

  // Initialise une grille vide
  initializeEmptyGrid() {
    this.grid = Array(this.rows).fill().map((_, y) => 
      Array(this.cols).fill().map((_, x) => ({
        x, y,
        isMine: false,
        isOpen: false,
        flag: 0, // 0: none, 1: flag, 2: question 
        scanned: null, // null | 'mine' | 'safe'
        neighborCount: 0,
        lyingNumbers: null // Pour la difficulté "hardcore"
      }))
    );
  }

  scanCell(x, y) {
      if (!this.isValid(x, y)) return null;
      if (this.scansAvailable <= 0) return null;
      
      const cell = this.grid[y][x];
      
      // Cannot scan if already open or already scanned
      if (cell.isOpen || cell.scanned) return null;

      // Perform scan
      cell.scanned = cell.isMine ? 'mine' : 'safe';
      this.scansAvailable--;

      return { 
          cell, 
          scansAvailable: this.scansAvailable 
      };
  }

  // Vérifie si le joueur a gagné
  checkWin() {
      for (let y = 0; y < this.rows; y++) {
          for (let x = 0; x < this.cols; x++) {
              const cell = this.grid[y][x];
              if (!cell.isMine && !cell.isOpen) {
                  return false;
              }
          }
      }
      return true;
  }

  initializeNextLevel(previousLastRow, { seed, noGuess, maxAttempts = 50, deadlineMs = 1500, maxRepairs = 24 } = {}) {
    const useNoGuess = noGuess === undefined ? this.noGuess : Boolean(noGuess);
    const usedSeed = seed ?? randomSeed();
    const rng = createRng(usedSeed);
    const startedAt = Date.now();
    const deadline = startedAt + deadlineMs;
    // Réserver une part des tentatives et du temps à la couture relâchée.
    const seamDeadline = startedAt + deadlineMs * 0.75;
    const seamAttempts = Math.max(1, Math.floor(maxAttempts * 0.75));
    const targetNumbers = previousLastRow.map(cell => cell.neighborCount);
    const mineRow0 = previousLastRow.map(cell => cell.isMine);
    const minesInRow0 = mineRow0.filter(Boolean).length;
    const row0Forbidden = new Set(mineRow0.map((_, x) => `${x},0`));
    const seamForbidden = new Set(row0Forbidden);
    for (let x = 0; x < this.cols && this.rows > 1; x++) seamForbidden.add(`${x},1`);

    const buildAttempt = (attempt = 0) => {
      const useSeam = !useNoGuess || (attempt < seamAttempts && Date.now() < seamDeadline);
      this.initializeEmptyGrid();
      for (const [x, cell] of this.grid[0].entries()) {
        const previous = previousLastRow[x];
        Object.assign(cell, {
          isMine: previous.isMine,
          // Révéler toute la ligne importée et effacer ses marquages, même depuis un snapshot pré-calculé.
          isOpen: true,
          flag: 0,
          neighborCount: previous.neighborCount,
          targetNumber: previous.neighborCount,
          lyingNumbers: Array.isArray(previous.lyingNumbers) ? [...previous.lyingNumbers] : null,
        });
      }

      let seamMines = 0;
      const seam = useSeam && this.rows > 1 ? this.solveSeamRow(targetNumbers, mineRow0, rng, {
        minMines: Math.max(0, this.initialMinesCount - (this.rows - 2) * this.cols),
        maxMines: this.initialMinesCount,
      }) : null;
      if (seam) {
        for (const [x, isMine] of seam.entries()) {
          this.grid[1][x].isMine = isMine;
          if (isMine) seamMines++;
        }
      }

      const forbiddenSet = seam ? seamForbidden : row0Forbidden;
      const startRow = seam ? 2 : 1;
      const placed = this.placeMines(this.initialMinesCount - seamMines, startRow, forbiddenSet, rng);
      this.minesCount = minesInRow0 + seamMines + placed;
      this.calculateNumbers(previousLastRow);
      if (this.rows > 3 || this.cols > 3) {
        this.roughenShapes(seamForbidden, rng);
        this.calculateNumbers(previousLastRow);
      }
      return { forbiddenSet, attemptDeadline: seam ? seamDeadline : deadline };
    };

    this.isGenerated = false;
    if (!useNoGuess) {
      buildAttempt();
      if (this.usesLyingNumbers()) this.applyLyingNumbers(rng, { skipRow0: true });
      this.isGenerated = true;
      return;
    }
    return this.generateSolvableBoard(buildAttempt, {
      usedSeed, rng, deadline, maxAttempts, maxRepairs, skipRow0: true,
      importedRow: previousLastRow, allowGivenFallback: false,
    });
  }

  solveSeamRow(targetNumbers, mineRow0, rng = Math.random, { minMines = 0, maxMines = this.cols } = {}) {
    if (this.cols === 0) return [];
    const required = Array.from({ length: this.cols }, (_, x) => {
      if (mineRow0[x] || targetNumbers[x] == null) return null;
      return targetNumbers[x] - Number(Boolean(mineRow0[x - 1])) - Number(Boolean(mineRow0[x + 1]));
    });
    if (required.some(n => n !== null && (n < 0 || n > 3))) return null;

    // Un état encode les deux dernières cases. Son bit k indique qu'un chemin avec k mines existe.
    const layers = [[1n, 2n, 0n, 0n]];
    for (let x = 1; x < this.cols; x++) {
      const nextLayer = [0n, 0n, 0n, 0n];
      for (let state = 0; state < 4; state++) {
        const previous = state >> 1;
        const current = state & 1;
        for (let next = 0; next < 2; next++) {
          if (required[x - 1] !== null && required[x - 1] !== previous + current + next) continue;
          nextLayer[2 * current + next] |= layers[x - 1][state] << BigInt(next);
        }
      }
      layers.push(nextLayer);
    }

    const last = this.cols - 1;
    const finalStates = [0, 1, 2, 3].filter(state =>
      required[last] === null || required[last] === (state >> 1) + (state & 1)
    );
    const possibleCounts = finalStates.reduce((bits, state) => bits | layers[last][state], 0n);
    if (possibleCounts === 0n) return null;

    const counts = [];
    for (let n = 0; n <= this.cols; n++) {
      if ((possibleCounts >> BigInt(n)) & 1n) counts.push(n);
    }
    let preferred = counts.filter(n => n >= minMines && n <= maxMines);
    if (preferred.length === 0) preferred = [counts.findLast(n => n <= maxMines) ?? counts[0]];
    let count = preferred[randInt(preferred.length, rng)];
    const states = finalStates.filter(state => (layers[last][state] >> BigInt(count)) & 1n);
    let state = states[randInt(states.length, rng)];

    const seam = Array(this.cols);
    for (let x = last; x > 0; x--) {
      const previous = state >> 1;
      const current = state & 1;
      seam[x] = Boolean(current);
      count -= current;
      const predecessors = [previous, previous + 2].filter(candidate =>
        (required[x - 1] === null || required[x - 1] === (candidate >> 1) + previous + current) &&
        ((layers[x - 1][candidate] >> BigInt(count)) & 1n)
      );
      state = predecessors[randInt(predecessors.length, rng)];
    }
    seam[0] = Boolean(state & 1);
    return seam;
  }

  // Génère une zone complexe et irrégulière qui sera garantie sans mines
  generateOrganicSafeZone(startX, startY, rng = Math.random) {
      const zeroCells = new Set();
      const add = (x, y) => {
          if (this.isValid(x, y)) zeroCells.add(`${x},${y}`);
      };

      // 1. Base : Une croix plutôt qu'un carré pour casser la forme dès le début
      add(startX, startY);
      add(startX + 1, startY);
      add(startX - 1, startY);
      add(startX, startY + 1);
      add(startX, startY - 1);

      // 2. Extensions irrégulières ("Tentacules")
      // On choisit aléatoirement 2 à 3 directions pour étendre la zone
      // Cela garantit que au moins 2 côtés ne sont pas plats.
      const directions = shuffle([[1, 0], [-1, 0], [0, 1], [0, -1]], rng);
      const branches = randInt(2, rng) + 2; // 2 ou 3 branches

      for (let i = 0; i < branches; i++) {
          let [dx, dy] = directions[i];
          // Longueur aléatoire pour chaque branche (crée l'asymétrie)
          const length = randInt(3, rng) + 2;
          
          let cx = startX, cy = startY;
          for (let step = 0; step < length; step++) {
              cx += dx; cy += dy;
              add(cx, cy);
              
              // Ajout de "bruit" latéral pour faire des trous/irrégularités sur les côtés
              if (rng() > 0.4) {
                  // Ajoute une case perpendiculaire
                  if (this.isValid(cx + dy, cy + dx)) add(cx + dy, cy + dx);
              }
          }
      }

      // 3. Calcul de la zone interdite totale
      // Pour qu'une case soit un "0", elle ET ses voisins doivent être vides.
      // Donc Forbidden = (ZeroCells) + (Voisins de ZeroCells)
      const forbiddenMines = new Set(zeroCells);
      
      zeroCells.forEach(key => {
          const [kx, ky] = key.split(',').map(Number);
          // On ajoute tous les voisins de chaque case "0" à la liste interdite
          for(let dy = -1; dy <= 1; dy++) {
              for(let dx = -1; dx <= 1; dx++) {
                  const nx = kx + dx, ny = ky + dy;
                  if (this.isValid(nx, ny)) {
                      forbiddenMines.add(`${nx},${ny}`);
                  }
              }
          }
      });

      return forbiddenMines;
  }

  placeMines(count, startRow, forbiddenSet, rng) {
    const candidates = [];
    for (let y = startRow; y < this.rows; y++) {
      for (const cell of this.grid[y]) {
        if (!cell.isMine && !forbiddenSet.has(`${cell.x},${y}`)) candidates.push(cell);
      }
    }
    shuffle(candidates, rng);
    const placed = Math.max(0, Math.min(Math.ceil(count) || 0, candidates.length));
    for (let i = 0; i < placed; i++) candidates[i].isMine = true;
    return placed;
  }

  generateMines(safeX, safeY, startRowOverride = null, extraForbidden = null, rng = Math.random) {
    const alreadyPlaced = this.grid.flat().filter(cell => cell.isMine).length;
    const startRow = startRowOverride ?? (this.grid[0].some(cell => cell.isOpen || cell.isMine) ? 1 : 0);
    const forbiddenSet = startRowOverride === null
      ? this.generateOrganicSafeZone(safeX, safeY, rng)
      : new Set(extraForbidden);
    for (let y = 0; y < startRow && y < this.rows; y++) {
      for (const cell of this.grid[y]) forbiddenSet.add(`${cell.x},${y}`);
    }

    this.minesCount = alreadyPlaced + this.placeMines(this.minesCount - alreadyPlaced, startRow, forbiddenSet, rng);
    this.calculateNumbers();
    this.roughenShapes(forbiddenSet, rng);
    this.calculateNumbers();

    if (this.usesLyingNumbers()) this.applyLyingNumbers(rng, { skipRow0: startRow > 0 });
    this.isGenerated = true;
  }

  generateNoGuess(safeX, safeY, { seed, maxAttempts = 40, deadlineMs = 3000, maxRepairs = 12 } = {}) {
    const usedSeed = seed ?? randomSeed();
    const rng = createRng(usedSeed);
    const deadline = Date.now() + deadlineMs;
    const buildAttempt = () => {
      this.initializeEmptyGrid();
      const forbiddenSet = this.generateOrganicSafeZone(safeX, safeY, rng);
      this.minesCount = this.placeMines(this.initialMinesCount, 0, forbiddenSet, rng);
      this.calculateNumbers();
      this.roughenShapes(forbiddenSet, rng);
      this.calculateNumbers();
      return { forbiddenSet };
    };

    return this.generateSolvableBoard(buildAttempt, {
      usedSeed, rng, deadline, maxAttempts, maxRepairs, initialOpen: [{ x: safeX, y: safeY }],
    });
  }

  generateSolvableBoard(buildAttempt, {
    usedSeed, rng, deadline, maxAttempts, maxRepairs, initialOpen = [], skipRow0 = false, importedRow,
    allowGivenFallback = true,
  }) {
    let bestSnapshot;
    let bestStuckCount = Infinity;
    let attempted = false;
    const simulate = (limit = deadline) => simulateMinesweeper(this.grid, {
      initialOpen, totalMines: this.minesCount, deadline: limit,
    });

    for (let attempt = 0; attempt < maxAttempts && Date.now() < deadline; attempt++) {
      const { forbiddenSet, attemptDeadline = deadline } = buildAttempt(attempt);
      attempted = true;
      for (let repair = 0; repair <= maxRepairs && Date.now() < attemptDeadline; repair++) {
        const sim = simulate(attemptDeadline);
        if (sim.solved) {
          if (this.usesLyingNumbers()) this.applyLyingNumbersVerified(rng, initialOpen, { deadline, skipRow0 });
          this.isGenerated = true;
          return { solved: true, fallback: false, givenCells: [], seed: usedSeed };
        }
        if (sim.ok && sim.stuckCount < bestStuckCount) {
          bestStuckCount = sim.stuckCount;
          bestSnapshot = {
            grid: this.grid.map(row => row.map(cell => ({ ...cell }))),
            minesCount: this.minesCount,
          };
        }
        if (!sim.ok || sim.budgetExceeded || repair === maxRepairs || !this.repairBoard(sim, forbiddenSet, rng)) break;
        this.calculateNumbers(importedRow);
      }
    }

    if (bestSnapshot) {
      this.grid = bestSnapshot.grid;
      this.minesCount = bestSnapshot.minesCount;
      this.calculateNumbers(importedRow);
    } else if (!attempted) {
      buildAttempt();
    }

    if (!allowGivenFallback) {
      this.isGenerated = true;
      return { solved: false, fallback: true, givenCells: [], seed: usedSeed };
    }

    const givenCells = [];
    const safeCells = this.grid.flat().filter(cell => !cell.isMine && (!skipRow0 || cell.y > 0));
    let sim = simulate();
    for (let given = 0; !sim.solved && given < safeCells.length; given++) {
      const unopened = safeCells.filter(cell => !sim.opened[cell.y * this.cols + cell.x]);
      if (unopened.length === 0) break;
      const frontier = unopened.filter(cell => this.touchesOpenedCell(cell, sim.opened));
      const numberedFrontier = frontier.filter(cell => cell.neighborCount > 0);
      const candidates = numberedFrontier.length ? numberedFrontier : (frontier.length ? frontier : unopened);
      const cell = candidates[randInt(candidates.length, rng)];
      cell.given = true;
      cell.isOpen = true;
      givenCells.push({ x: cell.x, y: cell.y });
      sim = simulate();
    }

    if (sim.solved && this.usesLyingNumbers()) {
      this.applyLyingNumbersVerified(rng, [...initialOpen, ...givenCells], { deadline: Date.now() + 500, skipRow0 });
    }
    this.isGenerated = true;
    return { solved: sim.solved, fallback: true, givenCells, seed: usedSeed };
  }

  touchesOpenedCell(cell, opened) {
    return NEIGHBORS.some(([dx, dy]) => {
      const x = cell.x + dx;
      const y = cell.y + dy;
      return this.isValid(x, y) && opened[y * this.cols + x];
    });
  }

  repairBoard(sim, forbiddenSet, rng) {
    const boundaryMines = [];
    const interiorSafe = [];
    for (const [index, cell] of this.grid.flat().entries()) {
      if (sim.opened[index] || forbiddenSet.has(`${cell.x},${cell.y}`)) continue;
      const touchesOpened = this.touchesOpenedCell(cell, sim.opened);
      if (cell.isMine && sim.states[index] === -1 && touchesOpened) boundaryMines.push(cell);
      if (!cell.isMine && !touchesOpened) interiorSafe.push(cell);
    }
    if (boundaryMines.length === 0 || interiorSafe.length === 0) return false;

    const mine = boundaryMines[randInt(boundaryMines.length, rng)];
    const safe = interiorSafe[randInt(interiorSafe.length, rng)];
    mine.isMine = false;
    safe.isMine = true;
    safe.neighborCount = 0;
    return true;
  }

  roughenShapes(forbiddenSet, rng = Math.random) {
    const probability = this.difficulty === 'easy' ? 0.2 : 0.3;
    for (const row of this.grid) {
      for (const cell of row) {
        if (cell.isMine || cell.neighborCount !== 0 || forbiddenSet.has(`${cell.x},${cell.y}`)) continue;
        if (rng() < probability) {
          cell.isMine = true;
          this.minesCount++;
        }
      }
    }
  }

  calculateNumbers(importedRow) {
    for (const row of this.grid) {
      for (const cell of row) {
        if (cell.isMine) continue;

        let count = 0;
        for (const [dx, dy] of NEIGHBORS) {
          const x = cell.x + dx;
          const y = cell.y + dy;
          if (this.isValid(x, y) && this.grid[y][x].isMine) count++;
        }
        cell.neighborCount = count;
        if (cell.y === 0 && importedRow) {
          // Une couture relâchée peut rendre la paire importée incohérente.
          const { neighborCount: previousCount, lyingNumbers: pair } = importedRow[cell.x];
          cell.lyingNumbers = Array.isArray(pair) && (count === previousCount || pair.includes(count)) ? [...pair] : null;
        }
      }
    }
  }

  usesLyingNumbers() {
    return this.difficulty === 'hardcore' || (this.difficulty === 'custom' && this.allowLying);
  }

  applyLyingNumbers(rng = Math.random, { skipRow0 = false } = {}) {
    const probability = this.difficulty === 'hardcore' ? 0.125 : this.lyingChance / 100;
    for (const cell of this.grid.slice(skipRow0 ? 1 : 0).flat()) {
      if (!cell.isMine && cell.neighborCount > 0 && rng() < probability) {
        cell.lyingNumbers = lyingPair(cell.neighborCount, rng);
      }
    }
  }

  applyLyingNumbersVerified(rng, initialOpen, { deadline = null, maxChecks = 30, skipRow0 = false } = {}) {
    const probability = this.difficulty === 'hardcore' ? 0.125 : this.lyingChance / 100;
    const candidates = this.grid.slice(skipRow0 ? 1 : 0).flat().filter(cell => !cell.isMine && cell.neighborCount > 0);
    shuffle(candidates, rng);
    const target = Math.round(candidates.length * probability);
    let placed = 0;
    let checks = 0;

    for (const cell of candidates) {
      if (placed >= target || checks >= maxChecks || (deadline && Date.now() >= deadline)) break;
      cell.lyingNumbers = lyingPair(cell.neighborCount, rng);
      checks++;
      const sim = simulateMinesweeper(this.grid, { initialOpen, totalMines: this.minesCount, deadline });
      if (sim.solved) placed++;
      else cell.lyingNumbers = null;
    }
    return candidates.length ? placed / candidates.length : 0;
  }

  processClick(x, y, rng) {
    if (!this.isValid(x, y)) return { hitMine: false, changes: [] };
    const cell = this.grid[y][x];
    if (cell.isOpen || cell.flag === 1) return { hitMine: false, changes: [] };

    const changes = [];
    if (!this.isGenerated) {
      if (this.noGuess) {
        const markedCells = this.grid.flat().filter(cell => cell.flag || cell.scanned);
        const { givenCells } = this.generateNoGuess(x, y);
        for (const { x, y, flag, scanned } of markedCells) {
          const generatedCell = this.grid[y][x];
          if (!generatedCell.isOpen) Object.assign(generatedCell, { flag, scanned });
        }
        for (const given of givenCells) changes.push(this.grid[given.y][given.x]);
      } else {
        this.generateMines(x, y, null, null, rng);
      }
    }

    if (this.grid[y][x].isMine) return { hitMine: true, changes: [] };
    this.revealRecursive(x, y, changes);
    return { hitMine: false, changes };
  }

  revealRecursive(x, y, changes) {
      if (!this.isValid(x, y)) return;
      const cell = this.grid[y][x];
      
      if (cell.isOpen || cell.flag === 1) return;
      
      cell.isOpen = true;
      changes.push(cell);

      if (cell.neighborCount === 0 && !cell.isMine) {
          for (const [dx, dy] of NEIGHBORS) {
              this.revealRecursive(x + dx, y + dy, changes);
          }
      }
  }

  // Without `mark`: cycle none, flag, question. With it: set that mark (0, 1 or 2).
  toggleFlag(x, y, mark) {
      if (!this.isValid(x, y)) return null;
      if (mark !== undefined && ![0, 1, 2].includes(mark)) return null;
      const cell = this.grid[y][x];
      
      if (cell.isOpen) return null; 

      cell.flag = mark ?? (cell.flag + 1) % 3;
      
      return cell;
  }

  isValid(x, y) {
    return x >= 0 && x < this.cols && y >= 0 && y < this.rows;
  }
}

module.exports = MinesweeperGame;
