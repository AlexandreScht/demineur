'use strict';

const MinesweeperGame = require('../gameLogic');
const { HexcellsGame, DEFAULT_SETTINGS, PRESETS } = require('../hexGameLogic');
const { toGridView } = require('../views');
const { createRng, randomSeed, randInt } = require('../rng');
const { generateFlashMinesweeper, generateFlashHexcells } = require('../flash/flashGenerator');

const MINESWEEPER_PRESETS = {
  easy: { rows: 10, cols: 10, mines: 15, scansAvailable: 1 },
  medium: { rows: 16, cols: 16, mines: 50, scansAvailable: 2 },
  hard: { rows: 16, cols: 30, mines: 110, scansAvailable: 3 },
  hardcore: { rows: 20, cols: 35, mines: 150, scansAvailable: 3 },
};

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function numericValue(value, fallback) {
  const number = Number(value ?? fallback);
  return Number.isNaN(number) ? fallback : number;
}

function boundedInteger(value, fallback, min, max) {
  return clamp(Math.trunc(numericValue(value, fallback)), min, max);
}

function integerOverride(value, fallback, min, max = Number.MAX_SAFE_INTEGER) {
  return Number.isSafeInteger(value) && value >= min && value <= max ? value : fallback;
}

function sanitizeVersusConfig(raw = {}) {
  raw ??= {};
  const format = raw.format === 'infinite' ? 'infinite' : 'rounds';
  const style = raw.style === 'flash' ? 'flash' : 'full';
  const ms = raw.minesweeperConfig ?? {};
  const difficulty = ms.difficulty === 'custom' || Object.hasOwn(MINESWEEPER_PRESETS, ms.difficulty)
    ? ms.difficulty : 'medium';
  const custom = difficulty === 'custom';
  const preset = MINESWEEPER_PRESETS[difficulty];
  let rows = custom ? boundedInteger(ms.rows, 16, 5, 40) : integerOverride(ms.rows, preset.rows, 1);
  let cols = custom ? boundedInteger(ms.cols, 16, 5, 40) : integerOverride(ms.cols, preset.cols, 1);
  if (rows * cols < 6) {
    ({ rows, cols } = preset);
  }
  const maxMines = rows * cols - 5;
  const mines = custom ? boundedInteger(ms.mines, 40, 1, maxMines)
    : integerOverride(ms.mines, Math.min(preset.mines, maxMines), 1, maxMines);
  const scansAvailable = custom ? boundedInteger(ms.scansAvailable, 2, 0, 10)
    : integerOverride(ms.scansAvailable, preset.scansAvailable, 0);

  const rawHexSettings = raw.hexSettings ?? {};
  const hexPreset = rawHexSettings.preset || rawHexSettings.difficulty;
  const hexSettings = {
    ...DEFAULT_SETTINGS,
    ...(Object.hasOwn(PRESETS, hexPreset) ? PRESETS[hexPreset] : {}),
    ...rawHexSettings,
  };
  if (style === 'flash') hexSettings.noGuess = true;

  const opts = raw.infiniteOptions ?? {};
  return {
    gameType: raw.gameType === 'hexcells' ? 'hexcells' : 'minesweeper',
    format,
    rounds: format === 'rounds' ? boundedInteger(raw.rounds, 3, 1, 20) : null,
    overtimeSeconds: clamp(Math.round(numericValue(raw.overtimeSeconds, 60)), 30, 180),
    style,
    minesweeperConfig: {
      difficulty, rows, cols, mines, scansAvailable,
      hp: boundedInteger(ms.hp, 3, 1, 10),
      allowLying: ms.allowLying === undefined ? difficulty === 'hardcore' : Boolean(ms.allowLying),
      lyingChance: clamp(numericValue(ms.lyingChance, 12.5), 0, 50),
      noGuess: style === 'flash' || ms.noGuess === undefined || Boolean(ms.noGuess),
    },
    hexSettings,
    infiniteOptions: {
      restoreTool: opts.restoreTool === undefined ? true : Boolean(opts.restoreTool),
      restoreHeart: Boolean(opts.restoreHeart),
      heartEvery: clamp(Math.round(Number(opts.heartEvery) || 3), 3, 5),
    },
  };
}

function cloneGrid(grid) {
  return structuredClone(grid);
}

function findHexStartCell(game) {
  const centerCol = (game.cols - 1) / 2;
  const centerRow = (game.rows - 1) / 2;
  let startCell = null;
  let bestDistance = Infinity;
  // Column-major traversal breaks ties by column, then row.
  for (const column of game.grid) {
    for (const { col, row, active } of column) {
      if (!active) continue;
      const distance = (col - centerCol) ** 2 + (row - centerRow) ** 2;
      if (distance < bestDistance) {
        bestDistance = distance;
        startCell = { col, row };
      }
    }
  }
  return startCell;
}

function pickMinesweeperStartCell(ms, seed) {
  const rng = createRng(`${seed}:start`);
  return { x: randInt(ms.cols, rng), y: randInt(ms.rows, rng) };
}

function pickHexStartCell(game, seed) {
  const rng = createRng(`${seed}:start`);
  const actives = game.grid.flat().filter(cell => cell.active);
  if (actives.length === 0) return findHexStartCell(game);
  const { col, row } = actives[randInt(actives.length, rng)];
  return { col, row };
}

function revealHexGivens(game, clicked) {
  for (const column of game.grid) {
    for (const cell of column) {
      if (cell !== clicked && cell.active && cell.isGiven && !cell.isMine) cell.revealed = true;
    }
  }
}

class VersusMatch {
  constructor({
    roomId, hostKey, config, masterSeed, disconnectGraceMs = 30000,
    overtimeMsOverride = null, onOvertimeExpire = null,
  }) {
    this.roomId = roomId;
    this.hostKey = hostKey;
    this.config = sanitizeVersusConfig(config);
    this.status = 'waiting';
    this.masterSeed = masterSeed ?? randomSeed();
    this.disconnectGraceMs = disconnectGraceMs;
    this.sharedBoards = new Map();
    this.players = new Map();
    this.startSyncDone = false;
    this.startedAt = null;
    this.finishedAt = null;
    this.winnerKey = null;
    this.loserKey = null;
    this.endReason = null;
    this.overtime = null;
    this.overtimeTimer = null;
    this.overtimeMsOverride = overtimeMsOverride;
    this.onOvertimeExpire = onOvertimeExpire;
  }

  get format() { return this.config.format; }
  get gameType() { return this.config.gameType; }

  addPlayer({ accountKey, pseudo, tag, socketId }) {
    if (this.players.has(accountKey)) {
      const player = this.handleReconnect(accountKey, socketId);
      return { ok: true, reconnected: true, player };
    }
    if (this.status !== 'waiting') return { ok: false, reason: 'STARTED' };
    if (this.players.size >= 2) return { ok: false, reason: 'FULL' };

    const player = {
      accountKey, pseudo, tag,
      role: this.players.size === 0 || accountKey === this.hostKey ? 'P1' : 'P2',
      socketIds: new Set(socketId ? [socketId] : []),
      connected: true,
      rematchWanted: false,
      boardIndex: 0,
      boardsCleared: 0,
      finalBoardsCleared: null,
      finalProgressPct: null,
      game: null,
      startCell: null,
      startReady: false,
      hasClickedCurrentBoard: false,
      alive: true,
      disconnectTimer: null,
    };
    this.players.set(accountKey, player);
    return { ok: true, reconnected: false, player };
  }

  removePlayerSocket(accountKey, socketId) {
    const player = this.players.get(accountKey);
    if (!player) return;
    player.socketIds.delete(socketId);
    if (player.socketIds.size === 0) player.connected = false;
  }

  removePlayerFromLobby(accountKey) {
    if (this.status === 'waiting') this.players.delete(accountKey);
  }

  getOpponent(accountKey) {
    for (const player of this.players.values()) {
      if (player.accountKey !== accountKey) return player;
    }
    return null;
  }

  getStartSyncFor(accountKey) {
    const player = this.players.get(accountKey);
    if (!player || player.boardIndex !== 0) return null;
    const mode = this.config.style === 'flash' ? 'ready_button' : 'cell';
    const opp = this.getOpponent(accountKey);
    return {
      mode, myReady: Boolean(player.startReady), opponentReady: Boolean(opp?.startReady),
      done: Boolean(this.startSyncDone),
    };
  }

  getOpponentSummary(accountKey) {
    const opp = this.getOpponent(accountKey);
    return opp ? this.getPlayerProgress(opp.accountKey) : null;
  }

  getLobbyState() {
    return {
      roomId: this.roomId,
      status: this.status,
      config: this.config,
      hostKey: this.hostKey,
      players: [...this.players.values()].map(({ accountKey, pseudo, tag, role, connected, rematchWanted }) => ({
        accountKey, pseudo, tag, role, connected, rematchWanted,
      })),
    };
  }

  getOvertimePublic() {
    if (!this.overtime) return null;
    const {
      fallenKey, survivorKey, targetBoardsCleared, targetProgressPct, startedAt, endsAt, durationMs,
    } = this.overtime;
    return { fallenKey, survivorKey, targetBoardsCleared, targetProgressPct, startedAt, endsAt, durationMs };
  }

  // Vue du sursis pour un joueur : le survivant ne reçoit pas la progression à battre.
  getOvertimeFor(accountKey) {
    const overtime = this.getOvertimePublic();
    if (!overtime || overtime.survivorKey !== accountKey) return overtime;
    const { targetProgressPct, ...survivorView } = overtime;
    return survivorView;
  }

  _newMinesweeperGame(rows, cols) {
    const { minesweeperConfig: ms, infiniteOptions } = this.config;
    const game = new MinesweeperGame(
      rows, cols, ms.mines, this.format === 'infinite' ? 'infinite' : 'classic',
      ms.hp, ms.difficulty, ms.scansAvailable, ms.allowLying, ms.lyingChance,
      { noGuess: ms.noGuess, infiniteOptions },
    );
    game.scansAvailable = ms.scansAvailable;
    game.initialScans = ms.scansAvailable;
    return game;
  }

  _newHexGame(settings, seed) {
    return new HexcellsGame({
      mode: this.format === 'infinite' ? 'infinite' : 'classic',
      settings,
      infiniteOptions: this.config.infiniteOptions,
      seed,
    });
  }

  _generateMinesweeperBoard(boardIndex, seed) {
    const { style, minesweeperConfig: ms } = this.config;
    let game;
    let startCell = null;
    if (style === 'flash') {
      const { difficulty, rows, cols, mines, allowLying, lyingChance } = ms;
      game = generateFlashMinesweeper({ difficulty, rows, cols, mines, allowLying, lyingChance }, seed);
    } else {
      game = this._newMinesweeperGame(ms.rows, ms.cols);
      if (boardIndex > 0 && this.format === 'infinite') {
        const previous = this.getOrCreateBoard(boardIndex - 1);
        const previousLastRow = structuredClone(previous.grid[ms.rows - 1]);
        for (const cell of previousLastRow) cell.isOpen = !cell.isMine;
        game.initializeNextLevel(previousLastRow, { seed, noGuess: ms.noGuess });
      } else {
        game.initializeEmptyGrid();
        const safeStart = pickMinesweeperStartCell(ms, seed);
        const { x, y } = safeStart;
        if (ms.noGuess) game.generateNoGuess(x, y, { seed });
        else game.generateMines(x, y, null, null, createRng(seed));

        for (const row of game.grid) {
          for (const cell of row) if (!cell.given) cell.isOpen = false;
        }
        if (boardIndex === 0) {
          startCell = safeStart;
          game.grid[y][x].isOpen = false;
        } else {
          game.revealRecursive(x, y, []);
        }
      }
    }
    return {
      gameType: 'minesweeper', style, rows: game.rows, cols: game.cols,
      minesCount: game.minesCount, grid: cloneGrid(game.grid), startCell,
    };
  }

  _generateHexBoard(boardIndex, seed) {
    const { style, hexSettings } = this.config;
    let game;
    let startCell = null;
    if (style === 'flash') {
      game = generateFlashHexcells({ settings: hexSettings }, seed);
    } else {
      game = this._newHexGame(hexSettings, seed);
      game.initializeEmptyBoard(seed);
      const safeStart = pickHexStartCell(game, seed);
      game.generateBoard(safeStart);
      if (boardIndex === 0) {
        startCell = safeStart;
        for (const column of game.grid) {
          for (const cell of column) cell.revealed = false;
        }
      } else {
        game.state = 'playing';
        revealHexGivens(game);
        if (safeStart) {
          const { col, row } = safeStart;
          // generateBoard() can already have opened the starting cell.
          game.grid[col][row].revealed = false;
          game.reveal(col, row);
        }
      }
    }
    return {
      gameType: 'hexcells', style, orient: game.orient, cols: game.cols, rows: game.rows,
      totalMines: game.totalMines, settings: { ...game.settings }, grid: cloneGrid(game.grid), startCell,
    };
  }

  getOrCreateBoard(boardIndex) {
    if (!this.sharedBoards.has(boardIndex)) {
      const seed = `${this.masterSeed}:b:${boardIndex}`;
      const blueprint = this.gameType === 'minesweeper'
        ? this._generateMinesweeperBoard(boardIndex, seed)
        : this._generateHexBoard(boardIndex, seed);
      this.sharedBoards.set(boardIndex, blueprint);
    }
    return this.sharedBoards.get(boardIndex);
  }

  loadBoardForPlayer(player, boardIndex) {
    const bp = this.getOrCreateBoard(boardIndex);
    const previous = player.game;
    let game;
    if (bp.gameType === 'minesweeper') {
      game = this._newMinesweeperGame(bp.rows, bp.cols);
      if (previous) {
        const { hp, initialHp, scansAvailable, initialScans, boardsCleared } = previous;
        Object.assign(game, { hp, initialHp, scansAvailable, initialScans, boardsCleared });
      }
      game.minesCount = bp.minesCount;
    } else {
      game = this._newHexGame(bp.settings, `${this.masterSeed}:b:${boardIndex}`);
      if (previous) {
        const { mistakes, hintsLeft, initialHints, boardsCleared } = previous;
        Object.assign(game, { mistakes, hintsLeft, initialHints, boardsCleared });
      }
      Object.assign(game, {
        orient: bp.orient, cols: bp.cols, rows: bp.rows, totalMines: bp.totalMines, state: 'playing',
      });
    }
    game.grid = cloneGrid(bp.grid);
    game.isGenerated = true;
    if (bp.gameType === 'hexcells') game.minesLeft = game.computeMinesLeft();

    player.game = game;
    player.boardIndex = boardIndex;
    player.startCell = bp.startCell ? { ...bp.startCell } : null;
    player.hasClickedCurrentBoard = boardIndex > 0 || this.config.style === 'flash';
  }

  start(requesterKey) {
    if (this.status !== 'waiting') return { ok: false, reason: 'ALREADY_STARTED' };
    if (requesterKey !== undefined && requesterKey !== this.hostKey) {
      return { ok: false, reason: 'NOT_HOST' };
    }
    if (this.players.size !== 2) return { ok: false, reason: 'NOT_ENOUGH_PLAYERS' };

    this.getOrCreateBoard(0);
    this.status = 'playing';
    this.startSyncDone = false;
    this.startedAt = null;
    this.finishedAt = null;
    this.winnerKey = null;
    this.loserKey = null;
    this.endReason = null;
    this.overtime = null;
    this.cleanup();
    for (const player of this.players.values()) {
      Object.assign(player, {
        boardIndex: 0, boardsCleared: 0, finalBoardsCleared: null, finalProgressPct: null,
        alive: true, rematchWanted: false, game: null, startReady: false,
      });
      this.loadBoardForPlayer(player, 0);
    }
    return { ok: true };
  }

  _activePlayer(accountKey, gameType) {
    const player = this.players.get(accountKey);
    return this.status === 'playing' && this.gameType === gameType && player?.alive ? player : null;
  }

  _markStartReady(player) {
    player.startReady = true;
    if (![...this.players.values()].every(p => p.startReady === true)) {
      return { ok: true, startReady: true, readyKey: player.accountKey };
    }
    this.startSyncDone = true;
    this.startedAt = Date.now();
    return { ok: true, startGo: true };
  }

  markFlashReady(accountKey) {
    if (this.status !== 'playing' || this.config.style !== 'flash' || this.startSyncDone) {
      return { ok: false };
    }
    const player = this.players.get(accountKey);
    if (!player?.alive || player.startReady) return { ok: false };
    return this._markStartReady(player);
  }

  _handleBoardCleared(player) {
    const boardsCleared = player.boardsCleared + 1;
    if (this.format === 'rounds' && boardsCleared >= this.config.rounds) {
      player.boardsCleared = boardsCleared;
      player.game.boardsCleared = boardsCleared;
      const matchEnd = this.finishMatch(player.accountKey, this.getOpponent(player.accountKey)?.accountKey,
        'rounds_completed');
      return { ok: true, exploded: false, boardAdvanced: false, matchEnd };
    }

    if (this.format === 'infinite' && player.accountKey === this.overtime?.survivorKey
      && boardsCleared > this.overtime.targetBoardsCleared) {
      player.boardsCleared = boardsCleared;
      player.game.boardsCleared = boardsCleared;
      const matchEnd = this.finishMatch(player.accountKey, this.overtime.fallenKey, 'surpassed_opponent');
      return { ok: true, exploded: false, boardAdvanced: false, matchEnd };
    }

    const nextIndex = player.boardIndex + 1;
    this.getOrCreateBoard(nextIndex);
    let rewards;
    if (this.format === 'infinite') {
      const result = player.game.applyBoardRewards();
      rewards = this.gameType === 'hexcells' ? result.rewards : result;
    }
    player.boardsCleared = boardsCleared;
    player.game.boardsCleared = boardsCleared;
    this.loadBoardForPlayer(player, nextIndex);
    return { ok: true, exploded: false, boardAdvanced: true, rewards, boardIndex: nextIndex, boardsCleared };
  }

  _handleDeath(player) {
    player.alive = false;
    player.finalBoardsCleared = player.boardsCleared;
    player.finalProgressPct = this.getProgressPct(player);
    const opponent = this.getOpponent(player.accountKey);

    if (this.format !== 'infinite') {
      const matchEnd = this.finishMatch(opponent?.accountKey, player.accountKey, 'opponent_died');
      return { ok: true, exploded: true, matchEnd };
    }

    if (this.overtime) {
      const { winnerKey, loserKey } = this._compareInfiniteStandings(player, opponent);
      const matchEnd = this.finishMatch(winnerKey, loserKey, 'opponent_died');
      return { ok: true, exploded: true, matchEnd };
    }

    // Le sursis ne s'ignore que si le joueur éliminé est strictement derrière (plateaux, puis %) :
    // l'autre gagne aussitôt. À égalité parfaite le sursis démarre ; le nul n'est prononcé qu'à son issue.
    if (!opponent) {
      const matchEnd = this.finishMatch(undefined, player.accountKey, 'surpassed_opponent');
      return { ok: true, exploded: true, matchEnd };
    }
    const { winnerKey, loserKey } = this._compareInfiniteStandings(player, opponent);
    if (winnerKey === opponent.accountKey) {
      const matchEnd = this.finishMatch(winnerKey, loserKey, 'surpassed_opponent');
      return { ok: true, exploded: true, matchEnd };
    }

    const now = Date.now();
    const durationMs = this.overtimeMsOverride ?? (this.config.overtimeSeconds * 1000);
    this.overtime = {
      fallenKey: player.accountKey,
      survivorKey: opponent.accountKey,
      targetBoardsCleared: player.boardsCleared,
      targetProgressPct: player.finalProgressPct,
      startedAt: now,
      endsAt: now + durationMs,
      durationMs,
    };
    this.overtimeTimer = setTimeout(() => this._handleOvertimeExpired(), durationMs);
    this.overtimeTimer.unref?.();
    return { ok: true, exploded: true, boardAdvanced: false, overtimeStarted: this.getOvertimePublic() };
  }

  _compareInfiniteStandings(playerA, playerB) {
    const boardDifference = this._getFinalBoards(playerA) - this._getFinalBoards(playerB);
    const difference = boardDifference || this._getFinalProgressPct(playerA) - this._getFinalProgressPct(playerB);
    if (difference === 0) return { winnerKey: null, loserKey: null };
    const [winner, loser] = difference > 0 ? [playerA, playerB] : [playerB, playerA];
    return { winnerKey: winner.accountKey, loserKey: loser.accountKey };
  }

  _handleOvertimeExpired() {
    if (this.status !== 'playing' || !this.overtime) return;
    this.overtimeTimer = null;
    const survivor = this.players.get(this.overtime.survivorKey);
    const fallen = this.players.get(this.overtime.fallenKey);
    const { winnerKey, loserKey } = this._compareInfiniteStandings(survivor, fallen);
    const matchEnd = this.finishMatch(winnerKey, loserKey, 'overtime_expired');
    this.onOvertimeExpire?.(matchEnd);
  }

  msClick(accountKey, x, y) {
    if (!this.startSyncDone && this.config.style === 'flash') return { ok: false, reason: 'START_LOCKED' };
    const player = this._activePlayer(accountKey, 'minesweeper');
    if (!player) return { ok: false };
    if (!this.startSyncDone) {
      if (!Number.isInteger(x) || !Number.isInteger(y) || !player.startCell || player.startReady
        || x !== player.startCell.x || y !== player.startCell.y) {
        return { ok: false, reason: 'START_LOCKED' };
      }
      const result = this._markStartReady(player);
      if (result.startGo) {
        for (const p of this.players.values()) {
          p.hasClickedCurrentBoard = true;
          p.game.processClick(p.startCell.x, p.startCell.y);
        }
      }
      return result;
    }
    if (!Number.isInteger(x) || !Number.isInteger(y)) return { ok: false, ignored: true };

    const { game } = player;
    const { hitMine, changes } = game.processClick(x, y);
    if (hitMine) {
      game.hp -= 1;
      game.grid[y][x].isOpen = true;
      if (game.hp <= 0) return this._handleDeath(player);
      return { ok: true, exploded: true, boardAdvanced: false };
    }
    if (changes.length === 0) return { ok: false, ignored: true };
    if (game.checkWin()) return this._handleBoardCleared(player);
    return { ok: true, exploded: false, boardAdvanced: false };
  }

  msFlag(accountKey, x, y, mark) {
    if (!this.startSyncDone) return { ok: false, reason: 'START_LOCKED' };
    const player = this._activePlayer(accountKey, 'minesweeper');
    if (!player) return { ok: false };
    if (!Number.isInteger(x) || !Number.isInteger(y) || !player.game.toggleFlag(x, y, mark)) {
      return { ok: false, ignored: true };
    }
    return { ok: true };
  }

  msScan(accountKey, x, y) {
    if (!this.startSyncDone) return { ok: false, reason: 'START_LOCKED' };
    const player = this._activePlayer(accountKey, 'minesweeper');
    if (!player) return { ok: false };
    if (!Number.isInteger(x) || !Number.isInteger(y)) return { ok: false, ignored: true };
    const scan = player.game.scanCell(x, y);
    return scan ? { ok: true, scan } : { ok: false, ignored: true };
  }

  hexReveal(accountKey, col, row) {
    if (!this.startSyncDone && this.config.style === 'flash') return { ok: false, reason: 'START_LOCKED' };
    const player = this._activePlayer(accountKey, 'hexcells');
    if (!player) return { ok: false };
    if (!this.startSyncDone) {
      if (!Number.isInteger(col) || !Number.isInteger(row) || !player.startCell || player.startReady
        || col !== player.startCell.col || row !== player.startCell.row) {
        return { ok: false, reason: 'START_LOCKED' };
      }
      const result = this._markStartReady(player);
      if (result.startGo) {
        for (const p of this.players.values()) {
          const { game, startCell } = p;
          p.hasClickedCurrentBoard = true;
          revealHexGivens(game, game.grid[startCell.col][startCell.row]);
          game.reveal(startCell.col, startCell.row);
        }
      }
      return result;
    }

    const result = player.game.reveal(col, row);
    if (result.ignored) return { ok: false, ignored: true };
    if (result.lost) return this._handleDeath(player);
    if (result.won) return this._handleBoardCleared(player);
    return { ok: true, exploded: Boolean(result.hitMine), boardAdvanced: false };
  }

  hexFlag(accountKey, col, row, mark) {
    if (!this.startSyncDone) return { ok: false, reason: 'START_LOCKED' };
    const player = this._activePlayer(accountKey, 'hexcells');
    if (!player) return { ok: false };
    return player.game.toggleFlag(col, row, mark) ? { ok: true } : { ok: false, ignored: true };
  }

  hexHint(accountKey) {
    if (!this.startSyncDone) return { ok: false, reason: 'START_LOCKED' };
    const player = this._activePlayer(accountKey, 'hexcells');
    if (!player) return { ok: false };
    const hint = player.game.useHint();
    return hint ? { ok: true, lastHint: hint } : { ok: false, ignored: true };
  }

  finishMatch(winnerKey, loserKey, reason) {
    this.status = 'finished';
    this.finishedAt = Date.now();
    this.winnerKey = winnerKey ?? null;
    this.loserKey = loserKey ?? null;
    this.endReason = reason;
    this.cleanup();
    return { winnerKey: this.winnerKey, loserKey: this.loserKey, reason };
  }

  forfeit(accountKey) {
    if (this.status !== 'playing' || !this.players.has(accountKey)) return { ok: false };
    const matchEnd = this.finishMatch(this.getOpponent(accountKey)?.accountKey, accountKey, 'forfeit');
    return { ok: true, matchEnd };
  }

  handleDisconnect(accountKey, onTimeout) {
    const player = this.players.get(accountKey);
    if (!player) return;
    player.connected = false;
    if (this.status !== 'playing') return;

    clearTimeout(player.disconnectTimer);
    player.disconnectTimer = null;
    if (this.overtime) {
      const remainingOvertime = Math.max(0, this.overtime.endsAt - Date.now());
      if (!player.alive || remainingOvertime <= this.disconnectGraceMs) return;
    }
    player.disconnectTimer = setTimeout(() => {
      player.disconnectTimer = null;
      if (this.status !== 'playing' || player.connected) return;
      const matchEnd = this.finishMatch(this.getOpponent(accountKey)?.accountKey, accountKey, 'disconnect_timeout');
      onTimeout?.(matchEnd);
    }, this.disconnectGraceMs);
    player.disconnectTimer.unref?.();
  }

  handleReconnect(accountKey, socketId) {
    const player = this.players.get(accountKey);
    if (!player) return;
    if (socketId) player.socketIds.add(socketId);
    player.connected = true;
    clearTimeout(player.disconnectTimer);
    player.disconnectTimer = null;
    return player;
  }

  requestRematch(accountKey) {
    const player = this.players.get(accountKey);
    if (this.status !== 'finished' || !player) return { ok: false };
    player.rematchWanted = true;
    if (this.players.size !== 2 || !this.getOpponent(accountKey).rematchWanted) {
      return { ok: true, restarted: false };
    }
    this.masterSeed = randomSeed();
    this.sharedBoards.clear();
    this.status = 'waiting';
    this.start();
    return { ok: true, restarted: true };
  }

  cleanup() {
    clearTimeout(this.overtimeTimer);
    this.overtimeTimer = null;
    for (const player of this.players.values()) {
      clearTimeout(player.disconnectTimer);
      player.disconnectTimer = null;
    }
  }

  getPlayerState(accountKey, { reveal = false } = {}) {
    const player = this.players.get(accountKey);
    if (!player?.game) return null;
    const { game, startCell, boardIndex, boardsCleared } = player;
    const progressPct = this.getProgressPct(player);
    const startSync = this.getStartSyncFor(accountKey);
    const maskFlash = this.config.style === 'flash' && !this.startSyncDone && !reveal;
    if (this.gameType === 'minesweeper') {
      const grid = maskFlash
        ? game.grid.map(row => row.map(({ x, y }) => ({ x, y, isOpen: false, flag: 0, scanned: null })))
        : toGridView(game.grid, { reveal });
      return {
        gameType: 'minesweeper', grid,
        hp: game.hp, maxHp: game.initialHp, mines: game.minesCount,
        scansAvailable: game.scansAvailable, maxScans: game.initialScans, startCell, boardIndex, boardsCleared,
        progressPct, startSync,
      };
    }

    const view = game.toClientView({ revealAll: reveal });
    if (maskFlash) {
      view.grid = view.grid.map(column => column.map(({ col, row, active }) => ({
        col, row, active, revealed: false, flagged: false,
      })));
      view.lineHints = null;
      view.minesPlaced = false;
    }
    if (this.config.style === 'full' && !player.hasClickedCurrentBoard && !reveal) view.lineHints = null;
    return {
      gameType: 'hexcells', view, mistakes: game.mistakes, mistakesAllowed: game.settings.mistakesAllowed,
      hintsLeft: game.hintsLeft, maxHints: game.initialHints, startCell, boardIndex, boardsCleared,
      progressPct, startSync,
    };
  }

  getProgressPct(player) {
    if (this.config.style === 'flash' && !this.startSyncDone) return 0;
    if (!player?.game) return 0;
    const isHex = this.gameType === 'hexcells';
    let safe = 0;
    let opened = 0;
    for (const group of player.game.grid) {
      for (const cell of group) {
        if (cell.isMine || (isHex && !cell.active)) continue;
        safe += 1;
        if (isHex ? cell.revealed : cell.isOpen) opened += 1;
      }
    }
    return safe === 0 ? 0 : Math.round(100 * opened / safe);
  }

  computeProgressPct(player) {
    return this.getProgressPct(player);
  }

  _getFinalBoards(player) {
    if (!player) return 0;
    return player.alive ? player.boardsCleared : (player.finalBoardsCleared ?? player.boardsCleared);
  }

  _getFinalProgressPct(player) {
    return player?.alive ? this.getProgressPct(player) : (player?.finalProgressPct ?? this.getProgressPct(player));
  }

  getPlayerProgress(accountKey) {
    const player = this.players.get(accountKey);
    if (!player) return null;
    const { pseudo, tag, boardIndex, boardsCleared, game, alive, connected } = player;
    let hp = null;
    let maxHp = null;
    if (game && this.gameType === 'minesweeper') {
      hp = game.hp;
      maxHp = game.initialHp;
    } else if (game && game.settings.mistakesAllowed >= 0) {
      hp = game.getLivesRemaining();
      maxHp = game.settings.mistakesAllowed + 1;
    }
    // Pendant le sursis, la progression figée du joueur tombé est la valeur à battre : elle reste secrète.
    const hidden = this.overtime?.fallenKey === accountKey;
    return {
      pseudo, tag, boardIndex, boardsCleared, totalRounds: this.config.rounds,
      hp, maxHp, alive, connected, progressPct: hidden ? 0 : this.getProgressPct(player),
    };
  }

  getMatchEndPayloadFor(accountKey) {
    const me = this.players.get(accountKey);
    if (!me) return null;
    const opponent = this.getOpponent(accountKey);
    const now = Date.now();
    return {
      roomId: this.roomId,
      winnerKey: this.winnerKey,
      loserKey: this.loserKey,
      reason: this.endReason,
      myResult: this.winnerKey === null ? 'draw' : (accountKey === this.winnerKey ? 'win' : 'loss'),
      myRevealState: this.getPlayerState(accountKey, { reveal: true }),
      stats: {
        myBoards: this._getFinalBoards(me),
        opponentBoards: this._getFinalBoards(opponent),
        myProgressPct: this._getFinalProgressPct(me),
        opponentProgressPct: this._getFinalProgressPct(opponent),
        durationMs: Math.max(0, (this.finishedAt || now) - (this.startedAt || now)),
      },
    };
  }
}

module.exports = {
  VersusMatch, sanitizeVersusConfig, cloneMsGrid: cloneGrid, cloneHexGrid: cloneGrid,
};
