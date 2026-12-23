// GÉNÉRÉ depuis server/ — ne pas éditer
// Source : server/engine/hexRoom.js — modifier la source puis lancer : node scripts/sync-engine.mjs
'use strict';
// Déroulé d'une partie Hexcells, partagé entre le serveur (salles, rejeu d'un journal local) et le client
// (partie locale). Une partie créée avec une graine est entièrement reproductible : journal = config +
// graine + actions effectives ({ k: 'c' | 'f' | 'h' | 'r' }).
const { HexcellsGame, DEFAULT_SETTINGS } = require('../hexGameLogic');
const { sanitizeHexSettings } = require('../limits');
const { hashSeed } = require('../rng');

const MAX_SEED = 64;
const BOARD_FIELDS = ['grid', 'orient', 'totalMines', 'minesLeft', 'isGenerated', 'state', 'startedAt', 'noGuessFallback'];

const invalid = () => new Error('Action invalide');
const validSeed = (seed) => typeof seed === 'string' && seed.length > 0 && seed.length <= MAX_SEED;

// Seuls les réglages connus et dans les bornes sont retenus, le preset ou le défaut s'appliquent au reste.
function knownSettings(settings) {
  const safe = sanitizeHexSettings(settings);
  return safe && Object.fromEntries(Object.keys(DEFAULT_SETTINGS).filter((k) => k in safe).map((k) => [k, safe[k]]));
}

// `seed` absent (partie tenue par le serveur) : plateau tiré au hasard, comme avant.
function createHexGame({ mode, settings, preset, infiniteOptions, seed } = {}) {
  const game = new HexcellsGame({ mode, preset, settings: knownSettings(settings), infiniteOptions });
  game.initializeEmptyBoard(seed);
  if (seed !== undefined) game.baseSeed = seed;
  return game;
}

// Ce qui suffit à recréer la même partie (restart, rejeu, worker).
const configOf = (game) => ({ mode: game.mode, settings: game.settings, infiniteOptions: game.infiniteOptions });

const restartGame = (game, seed) => createHexGame({ ...configOf(game), seed });

const levelSeed = (game) => (game.baseSeed === undefined ? undefined : `${game.baseSeed}:${game.level + 1}`);

// Null si l'action est sans effet. `touched` : cases modifiées (toutes les mines sur une défaite).
function revealCell(game, col, row) {
  const result = game.reveal(col, row);
  if (!result || result.ignored) return null;
  const touched = result.lost
    ? [...result.changes, ...game.grid.flat().filter((cell) => cell.active && cell.isMine)]
    : result.changes;
  return {
    touched,
    hitMine: Boolean(result.hitMine),
    generated: Boolean(result.generated),
    won: Boolean(result.won),
    lost: Boolean(result.lost),
  };
}

// Plateau du niveau suivant calculé d'avance : identique à celui que tirerait initializeNextLevel.
function buildNextBoard(config, seed) {
  const game = createHexGame({ ...config, seed: undefined });
  game.initializeEmptyBoard(seed, { preGenerate: true });
  return Object.fromEntries(BOARD_FIELDS.map((key) => [key, game[key]]));
}

// Passage au niveau suivant (Infini) ; `prepared` : résultat de buildNextBoard pour ce niveau.
function nextLevel(game, prepared) {
  const next = game.initializeNextLevel(levelSeed(game), { preGenerate: !prepared });
  if (prepared) Object.assign(game, prepared);
  const { level, score, streak, boardsCleared, rewards } = next;
  return { level, score, streak, boardsCleared, rewards, view: game.toClientView() };
}

function hintResult(game) {
  const hint = game.useHint();
  return hint
    ? { col: hint.col, row: hint.row, action: hint.action, hintsLeft: hint.hintsLeft }
    : { none: true, hintsLeft: game.hintsLeft };
}

const viewOf = (game) => game.toClientView({ revealAll: game.state === 'lost' || game.state === 'won' });

// Corps de `hex:update` (vue complète).
const updatePayload = (game, exploded) => ({
  view: game.toClientView(),
  exploded,
  mistakes: game.mistakes,
  hintsLeft: game.hintsLeft,
  gameState: game.state,
});

const endPayload = (game) => ({ view: game.toClientView({ revealAll: true }), mistakes: game.mistakes });

function buildHexInitPayload(roomId, game, role) {
  const payload = {
    roomId,
    mode: game.mode,
    settings: { ...game.settings },
    infiniteOptions: { ...game.infiniteOptions },
    level: game.level,
    score: game.score,
    view: viewOf(game),
  };
  if (role) payload.role = role;
  return payload;
}

// Rejoue une action du journal et renvoie la partie (nouvelle après un restart). Refuse toute action sans
// effet : le client ne journalise que les actions effectives, un écart signale une divergence.
function replayHex(game, action) {
  const { k, col, row, m, s } = action || {};
  if (k === 'r') {
    if (!validSeed(s)) throw invalid();
    return restartGame(game, s);
  }
  if (k === 'c') {
    const result = revealCell(game, col, row);
    if (!result) throw invalid();
    if (result.won && game.mode === 'infinite') nextLevel(game);
  } else if (k === 'f') {
    if (![0, 1, 2].includes(m) || !game.toggleFlag(col, row, m)) throw invalid();
  } else if (k !== 'h' || hintResult(game).none) {
    throw invalid();
  }
  return game;
}

// Lot d'un journal rejoué d'un coup (worker du serveur) : la partie passée en entrée reste intacte.
function replayBatch({ config, state, actions }) {
  let game = restoreHex(config, structuredClone(state));
  try {
    for (const action of actions) game = replayHex(game, action);
  } catch (error) {
    return { invalid: error.message };
  }
  return { state: serializeHex(game) };
}

// Données seules (le générateur aléatoire est une fonction, non transmissible à un worker).
function serializeHex(game) {
  const { rng, ...state } = game;
  return state;
}

// `config` doit porter la graine de départ : le générateur est replacé dans le même état que l'original.
function restoreHex(config, state) {
  const game = createHexGame({ ...config, seed: state.seed });
  return Object.assign(game, state);
}

const cellKeyed = (c) => [
  c.active, c.revealed, c.flagged, c.questioned, c.autoFlagged, c.isMine, c.isGiven, c.isDistant,
  c.adjacentMines, c.adjacentConsecutive, c.distantMines,
];

// Empreinte comparée au passage en coop (l'heure de début n'en fait pas partie).
const hexHash = (game) => hashSeed(JSON.stringify([
  game.grid.map((column) => column.map(cellKeyed)),
  game.orient, game.totalMines, game.mistakes, game.hintsLeft, game.level, game.score, game.state,
]));

module.exports = {
  createHexGame,
  restartGame,
  revealCell,
  buildNextBoard,
  nextLevel,
  hintResult,
  viewOf,
  updatePayload,
  endPayload,
  buildHexInitPayload,
  replayHex,
  replayBatch,
  levelSeed,
  serializeHex,
  restoreHex,
  hexHash,
  validSeed,
};
