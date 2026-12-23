// GÉNÉRÉ depuis server/ — ne pas éditer
// Source : server/engine/versusPlayer.js — modifier la source puis lancer : node scripts/sync-engine.mjs
'use strict';
// Règles d'UN joueur de Versus, sans notion d'adversaire : partagées entre le serveur (versus/match.js, arbitre)
// et le client (réplique affichée tout de suite). Un « joueur » porte au moins { game, boardIndex, boardsCleared,
// startCell, hasClickedCurrentBoard, alive }. `config` est la configuration assainie du match.
const MinesweeperGame = require('../gameLogic');
const { HexcellsGame } = require('../hexGameLogic');
const { toGridView } = require('../views');
const { packMs, unpackMs, packHex, unpackHex, packCounters, applyCounters } = require('./boardWire');

const isHex = game => 'orient' in game;

function cloneGrid(grid) {
  return structuredClone(grid);
}

// Partie vierge aux dimensions d'un plateau. Le client n'a jamais de graine (elle révélerait les plateaux à venir).
function newGame(config, { rows, cols, settings, seed } = {}) {
  const { format, infiniteOptions } = config;
  const mode = format === 'infinite' ? 'infinite' : 'classic';
  if (config.gameType === 'hexcells') {
    return new HexcellsGame({ mode, settings, infiniteOptions, seed });
  }
  const ms = config.minesweeperConfig;
  const game = new MinesweeperGame(
    rows, cols, ms.mines, mode, ms.hp, ms.difficulty, ms.scansAvailable, ms.allowLying, ms.lyingChance,
    { noGuess: ms.noGuess, infiniteOptions },
  );
  game.scansAvailable = ms.scansAvailable;
  game.initialScans = ms.scansAvailable;
  return game;
}

// Installe le plateau `index` : les compteurs (vies, outils, plateaux finis) passent d'un plateau à l'autre.
function loadBoard(player, board, config, index, seed) {
  const previous = player.game;
  let game;
  if (config.gameType === 'minesweeper') {
    game = newGame(config, board);
    if (previous) {
      const { hp, initialHp, scansAvailable, initialScans, boardsCleared } = previous;
      Object.assign(game, { hp, initialHp, scansAvailable, initialScans, boardsCleared });
    }
    game.minesCount = board.minesCount;
  } else {
    game = newGame(config, { settings: board.settings ?? config.hexSettings, seed });
    if (previous) {
      const { mistakes, hintsLeft, initialHints, boardsCleared } = previous;
      Object.assign(game, { mistakes, hintsLeft, initialHints, boardsCleared });
    }
    Object.assign(game, {
      orient: board.orient, cols: board.cols, rows: board.rows, totalMines: board.totalMines, state: 'playing',
    });
  }
  game.grid = cloneGrid(board.grid);
  game.isGenerated = true;
  if (config.gameType === 'hexcells') game.minesLeft = game.computeMinesLeft();

  player.game = game;
  player.boardIndex = index;
  player.startCell = board.startCell ? { ...board.startCell } : null;
  player.hasClickedCurrentBoard = index > 0 || config.style === 'flash';
}

function revealHexGivens(game, clicked) {
  for (const column of game.grid) {
    for (const cell of column) {
      if (cell !== clicked && cell.active && cell.isGiven && !cell.isMine) cell.revealed = true;
    }
  }
}

// Go du départ synchronisé (style Full) : la case de départ s'ouvre.
function openStart(player) {
  const { game, startCell } = player;
  player.hasClickedCurrentBoard = true;
  if (!isHex(game)) return game.processClick(startCell.x, startCell.y);
  revealHexGivens(game, game.grid[startCell.col][startCell.row]);
  return game.reveal(startCell.col, startCell.row);
}

const IGNORED = Object.freeze({ ok: false, ignored: true });

// Une action { k, x, y, mark } : 'o' ouvrir, 'f' marquer, 's' scanner (Démineur), 'h' aide (Hexcells) ; en
// Hexcells x est la colonne, y la ligne. Rend { ok, changes, exploded, died, cleared, lastHint, scan } ou
// { ok: false, ignored: true }. `cleared` ne charge PAS le plateau suivant (le client peut ne pas l'avoir).
// En Versus Démineur une mine s'ouvre et coûte une vie (en solo et en coop, la case reste fermée).
function act(player, { k, x, y, mark } = {}) {
  const { game } = player;
  if (!player.alive) return { ok: false };
  const hex = isHex(game);

  if (k === 'f') {
    let cell;
    if (hex) cell = game.toggleFlag(x, y, mark) ? game.grid[x][y] : null;
    else cell = Number.isInteger(x) && Number.isInteger(y) ? game.toggleFlag(x, y, mark) : null;
    return cell ? { ok: true, changes: [cell] } : IGNORED;
  }

  if (hex) {
    if (k === 'h') {
      const hint = game.useHint();
      return hint ? { ok: true, changes: [], lastHint: hint } : IGNORED;
    }
    if (k !== 'o') return IGNORED;
    const result = game.reveal(x, y);
    if (result.ignored) return IGNORED;
    if (result.lost) player.alive = false;
    return {
      ok: true, changes: result.changes, exploded: Boolean(result.hitMine), died: result.lost,
      cleared: !result.lost && result.won,
    };
  }

  if (!Number.isInteger(x) || !Number.isInteger(y)) return IGNORED;
  if (k === 's') {
    const scan = game.scanCell(x, y);
    return scan ? { ok: true, changes: [scan.cell], scan } : IGNORED;
  }
  if (k !== 'o') return IGNORED;
  const { hitMine, changes } = game.processClick(x, y);
  if (hitMine) {
    game.hp -= 1;
    game.grid[y][x].isOpen = true;
    if (game.hp <= 0) {
      player.alive = false;
      return { ok: true, changes: [game.grid[y][x]], exploded: true, died: true };
    }
    return { ok: true, changes: [game.grid[y][x]], exploded: true };
  }
  if (changes.length === 0) return IGNORED;
  return { ok: true, changes, exploded: false, cleared: game.checkWin() };
}

// Plateau terminé et un suivant existe : récompenses (Infini), puis chargement de `board`.
function advance(player, board, config, seed) {
  let rewards;
  if (config.format === 'infinite') {
    const result = player.game.applyBoardRewards();
    rewards = config.gameType === 'hexcells' ? result.rewards : result;
  }
  const boardsCleared = player.boardsCleared + 1;
  player.boardsCleared = boardsCleared;
  player.game.boardsCleared = boardsCleared;
  loadBoard(player, board, config, player.boardIndex + 1, seed);
  return { rewards, boardIndex: player.boardIndex, boardsCleared };
}

function progressPct(player) {
  if (!player?.game) return 0;
  const hex = isHex(player.game);
  let safe = 0;
  let opened = 0;
  for (const group of player.game.grid) {
    for (const cell of group) {
      if (cell.isMine || (hex && !cell.active)) continue;
      safe += 1;
      if (hex ? cell.revealed : cell.isOpen) opened += 1;
    }
  }
  return safe === 0 ? 0 : Math.round(100 * opened / safe);
}

// État d'un plateau tel que le joueur a le droit de le voir (`versus:state_update`). `hidden` : grille Flash
// masquée avant le go ; `reveal` : fin de partie.
function view(player, config, { reveal = false, hidden = false, startSync = null, progress } = {}) {
  const { game, startCell, boardIndex, boardsCleared } = player;
  const shown = { startCell, boardIndex, boardsCleared, progressPct: progress ?? progressPct(player), startSync };
  if (!isHex(game)) {
    const grid = hidden
      ? game.grid.map(row => row.map(({ x, y }) => ({ x, y, isOpen: false, flag: 0, scanned: null })))
      : toGridView(game.grid, { reveal });
    return {
      gameType: 'minesweeper', grid,
      hp: game.hp, maxHp: game.initialHp, mines: game.minesCount,
      scansAvailable: game.scansAvailable, maxScans: game.initialScans, ...shown,
    };
  }

  const board = game.toClientView({ revealAll: reveal });
  if (hidden) {
    board.grid = board.grid.map(column => column.map(({ col, row, active }) => ({
      col, row, active, revealed: false, flagged: false,
    })));
    board.lineHints = null;
    board.minesPlaced = false;
  }
  if (config.style === 'full' && !player.hasClickedCurrentBoard && !reveal) board.lineHints = null;
  return {
    gameType: 'hexcells', view: board, mistakes: game.mistakes, mistakesAllowed: game.settings.mistakesAllowed,
    hintsLeft: game.hintsLeft, maxHints: game.initialHints, ...shown,
  };
}

// Résumé comparé entre serveur et réplique après une action (divergence = bug de moteur) :
// [plateau, plateaux finis, en vie, vies ou erreurs, scans ou aides, cases ouvertes].
function summary(player) {
  const { game } = player;
  const hex = isHex(game);
  let opened = 0;
  for (const group of game.grid) for (const cell of group) if (hex ? cell.revealed : cell.isOpen) opened += 1;
  return [
    player.boardIndex, player.boardsCleared, player.alive,
    hex ? game.mistakes : game.hp, hex ? game.hintsLeft : game.scansAvailable, opened,
  ];
}

// Plateau au format du fil (engine/boardWire.js) : `wire` ne porte ni graine ni réglages.
function packBoard(board, config) {
  return config.gameType === 'hexcells' ? packHex(board) : packMs(board);
}

function unpackBoard(data, config) {
  return config.gameType === 'hexcells' ? unpackHex(data) : unpackMs(data);
}

// Tout ce qu'il faut pour reprendre ce joueur ailleurs (chargement ou reconnexion d'un client).
function snapshot(player) {
  const { game } = player;
  return {
    b: player.boardIndex,
    cleared: player.boardsCleared,
    alive: player.alive,
    opened: player.hasClickedCurrentBoard,
    startCell: player.startCell,
    wire: isHex(game) ? packHex(game) : packMs(game),
    counters: packCounters(game),
  };
}

function restore(player, data, config) {
  player.game = null;
  loadBoard(player, { ...unpackBoard(data.wire, config), startCell: data.startCell }, config, data.b);
  applyCounters(player.game, data.counters);
  player.boardsCleared = data.cleared;
  player.alive = data.alive;
  player.hasClickedCurrentBoard = data.opened;
  return player;
}

module.exports = {
  cloneGrid, newGame, loadBoard, openStart, revealHexGivens, act, advance, progressPct, view, summary,
  packBoard, unpackBoard, snapshot, restore,
};
