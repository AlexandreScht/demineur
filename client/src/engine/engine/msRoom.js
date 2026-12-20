// GÉNÉRÉ depuis server/ — ne pas éditer
// Source : server/engine/msRoom.js — modifier la source puis lancer : node scripts/sync-engine.mjs
const { toCellView, toGridView } = require('../views');

function extractGameConfig(game) {
  return {
    rows: game.rows,
    cols: game.cols,
    minesCount: game.initialMinesCount,
    mode: game.mode,
    hp: game.initialHp,
    difficulty: game.difficulty,
    customScans: game.customScans,
    allowLying: game.allowLying,
    lyingChance: game.lyingChance,
    infiniteOptions: game.infiniteOptions,
    noGuess: game.noGuess,
  };
}

function isInfiniteMode(mode) {
  return mode === 'infinite' || mode === 'hardcore';
}

async function applyClick(game, { x, y, by }, {
  generate, generateNextLevel, scheduleNextLevelPrecompute, rng, isCurrent = () => true,
}, emit) {
  if (game.pending) return;

  const precompute = () => {
    if (!isInfiniteMode(game.mode) || !game.isGenerated || !scheduleNextLevelPrecompute) return;
    const lastRow = game.grid[game.rows - 1].map(cell => ({ ...cell, isOpen: true, flag: 0 }));
    game._nextLevelPromise = scheduleNextLevelPrecompute({ config: extractGameConfig(game), lastRow });
  };

  if (!game.isGenerated && game.noGuess) {
    game.pending = true;
    emit('board_generating', { by });
    try {
      // Risque connu (revue #16), non corrigé car il changerait la règle des scans, mode serveur compris :
      // un scan fait avant la génération répond « sûre » et reste recopié même si une mine y est posée ;
      // une marque posée pendant le calcul sur une case non capturée ici disparaît sans correction diffusée.
      const marked = game.grid.flat().filter(c => c.flag || c.scanned);
      const generated = await generate({
        config: extractGameConfig(game), start: { x, y },
      });
      if (!isCurrent()) return;
      game.grid = generated.grid;
      game.minesCount = generated.minesCount;
      game.isGenerated = true;
      for (const { x: mx, y: my, flag, scanned } of marked) {
        const cell = game.grid[my][mx];
        if (!cell.isOpen) Object.assign(cell, { flag, scanned });
      }
      const given = (generated.meta && generated.meta.givenCells) || [];
      if (given.length) {
        emit('update_grid', given.map(g => toCellView(game.grid[g.y][g.x])));
      }
    } catch (err) {
      if (!isCurrent()) return;
      game.generateMines(x, y, null, null, rng);
      emit('board_fallback', { reason: err.message });
    } finally {
      game.pending = false;
    }
    emit('update_mines', { mines: game.minesCount });
    precompute();
  }

  const wasGenerated = game.isGenerated;
  const result = game.processClick(x, y, rng);

  if (wasGenerated !== game.isGenerated) {
    emit('update_mines', { mines: game.minesCount });
    precompute();
  }

  if (result.hitMine) {
    game.hp -= 1;
    emit('explosion', { x, y, hp: game.hp });
    if (game.hp <= 0) {
      const mines = game.grid.flat().filter(cell => cell.isMine)
        .map(cell => toCellView(cell, { reveal: true }));
      emit('game_over', { mines });
    }
    return;
  }

  emit('update_grid', result.changes.map(c => toCellView(c)));

  if (game.checkWin()) {
    if (isInfiniteMode(game.mode)) {
      game.score = (game.score || 0) + 1;
      game.level = (game.level || 1) + 1;

      const rewards = game.applyBoardRewards();

      const lastRow = game.grid[game.rows - 1];
      const pre = game._nextLevelPromise;
      game._nextLevelPromise = null;
      game.pending = true;
      let next = null;
      try {
        next = pre ? await pre : null;
      } finally {
        game.pending = false;
      }
      if (!isCurrent()) return;
      if (next && next.grid) {
        game.grid = next.grid;
        game.minesCount = next.minesCount;
      } else {
        generateNextLevel(game, lastRow);
      }
      game.isGenerated = true;
      precompute();

      emit('level_complete', {
        grid: toGridView(game),
        score: game.score,
        level: game.level,
        mines: game.minesCount,
        scansAvailable: game.scansAvailable,
        hp: game.hp,
        rewards,
        boardsCleared: game.boardsCleared,
      });
    } else {
      emit('game_win');
    }
  }
}

// Mutates the supplied game and returns the events for this action (a promise for clicks).
// onEvent observes each event immediately, including before a generation promise settles.
// rng drives classic generation; generate returns the first No-Guess board.
// generateNextLevel applies the synchronous fallback to the game,
// and scheduleNextLevelPrecompute can return a promise for the next board, or null.
// isCurrent invalidates an in-flight action if its game has been replaced.
function applyMsAction(game, action, deps = {}) {
  const events = [];
  if (!game || game.hp <= 0) return { events };

  const { type, x, y, to } = action;
  const emit = (name, payload) => {
    const event = { name, payload, to };
    events.push(event);
    deps.onEvent?.(event);
  };

  switch (type) {
    case 'flag_cell': {
      const cell = game.toggleFlag(x, y, action.mark);
      if (cell) emit('update_grid', [toCellView(cell)]);
      break;
    }
    case 'scan_cell': {
      const result = game.scanCell(x, y);
      if (result) {
        emit('update_grid', [toCellView(result.cell)]);
        emit('update_scans', { scansAvailable: result.scansAvailable });
      }
      break;
    }
    case 'click_cell':
      return applyClick(game, action, deps, emit).then(() => ({ events }));
  }

  return { events };
}

module.exports = { applyMsAction, extractGameConfig };
