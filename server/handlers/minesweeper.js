const { v4: uuidv4 } = require('uuid');
const MinesweeperGame = require('../gameLogic');
const { db } = require('../db');
const { users } = require('../db/schema');
const { eq, and } = require('drizzle-orm');
const {
  normalizeMode, isInfiniteMode, createRoom, getLiveRoom, addMember, removeMember,
} = require('../rooms');
const { toCellView, toGridView } = require('../views');
const { runTask } = require('../workers/pool');
const { randomSeed } = require('../rng');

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

// Precompute the next infinite level in a worker; never rejects.
function scheduleNextLevelPrecompute(game) {
  if (!isInfiniteMode(game.mode) || !game.isGenerated) return;
  const lastRow = game.grid[game.rows - 1].map(cell => ({ ...cell, isOpen: true, flag: 0 }));
  game._nextLevelPromise = runTask('ms:nextLevel', {
    config: extractGameConfig(game), lastRow, seed: randomSeed(),
  }).catch(() => null);
}

const CLEARED_ROOM_FIELDS = { currentRoomId: null, gameMode: null, gameDifficulty: null, gameLevel: null };

function registerMinesweeperHandlers(io, socket, ctx) {
  const { accKey, notifyFriendsAboutMe, getDifficultyPreset } = ctx;

  // L11: socket.userAccount first, payload (pseudo, tag) as fallback
  const resolveIdentity = (pseudo, tag) => {
    const acc = socket.userAccount;
    if (acc && acc.pseudo && acc.tag) return { pseudo: acc.pseudo, tag: acc.tag };
    if (pseudo && tag) return { pseudo, tag };
    return null;
  };

  // Accepts either ({ roomId, pseudo, tag }) or positional (roomId, pseudo, tag)
  const parseRoomArgs = (a, b, c) => {
    if (a && typeof a === 'object') return { roomId: a.roomId, pseudo: a.pseudo, tag: a.tag };
    return { roomId: a, pseudo: b, tag: c };
  };

  const buildInitPayload = (game, role) => {
    const payload = {
      grid: toGridView(game),
      hp: game.hp,
      rows: game.rows,
      cols: game.cols,
      mines: game.minesCount,
      scansAvailable: game.scansAvailable,
      mode: game.mode,
      difficulty: game.difficulty,
      level: game.level,
      initialHp: game.initialHp,
      initialScans: game.initialScans,
      infiniteOptions: game.infiniteOptions,
      noGuess: game.noGuess,
      boardsCleared: game.boardsCleared,
    };
    if (role) payload.role = role;
    return payload;
  };

  const clearRoomAccounts = async (roomId, label, patch = CLEARED_ROOM_FIELDS) => {
    try {
      const affected = await db.select().from(users).where(eq(users.currentRoomId, roomId));
      await db.update(users).set(patch).where(eq(users.currentRoomId, roomId));
      for (const u of affected) notifyFriendsAboutMe(u.pseudo, u.tag);
    } catch (e) {
      console.error(`DB Error (${label}):`, e);
    }
  };

  socket.on('create_room', async (data = {}) => {
    const { mode, difficulty, hp, pseudo, tag, infiniteOptions, infinite } = data;
    const noGuess = data.noGuess === undefined ? true : !!data.noGuess;
    const custom = data.custom || {};
    const pick = (flat, nested) => (flat !== undefined ? flat : nested);
    const rows = pick(data.rows, custom.rows);
    const cols = pick(data.cols, custom.cols);
    const mines = pick(data.mines, custom.mines);
    const scansAvailable = pick(data.scansAvailable, custom.scans);
    const allowLying = pick(data.allowLying, custom.allowLying);
    const lyingChance = pick(data.lyingChance, custom.lyingChance);
    const roomId = uuidv4().substring(0, 6).toUpperCase();
    const safeMode = normalizeMode(mode);
    const identity = resolveIdentity(pseudo, tag);

    let dRows, dCols, dMines;
    let dScans = 0;
    let dAllowLying = false;
    let dLyingChance = 12.5;

    if (difficulty === 'custom') {
      dRows = rows || 16;
      dCols = cols || 16;
      dMines = mines || 50;
      dScans = scansAvailable || 0;
      dAllowLying = !!allowLying;
      dLyingChance = lyingChance || 12.5;
    } else {
      const preset = getDifficultyPreset(difficulty);
      dRows = preset.rows;
      dCols = preset.cols;
      dMines = preset.mines;
    }

    const game = new MinesweeperGame(dRows, dCols, dMines, safeMode, hp || 3, difficulty, dScans, dAllowLying, dLyingChance, {
      infiniteOptions: infiniteOptions || infinite, noGuess,
    });
    game.initializeEmptyGrid();
    game.level = 1;

    const hostKey = identity ? accKey(identity.pseudo, identity.tag) : `anon:${socket.id}`;
    createRoom({ id: roomId, gameType: 'minesweeper', kind: 'coop', hostKey, game });
    addMember(roomId, socket.id, { accountKey: hostKey, role: 'P1' });

    if (identity) {
      try {
        await db.update(users)
          .set({
            currentRoomId: roomId,
            gameMode: safeMode,
            gameDifficulty: difficulty || 'medium',
            gameLevel: 1,
            lastActive: new Date(),
          })
          .where(and(eq(users.pseudo, identity.pseudo), eq(users.tag, identity.tag)));
      } catch (e) {
        console.error('DB Error (create_room):', e);
      }
    }

    socket.join(roomId);
    socket.emit('room_created', roomId);
    socket.emit('init_game', buildInitPayload(game, 'P1'));

    if (identity) notifyFriendsAboutMe(identity.pseudo, identity.tag);
  });

  socket.on('join_room', async (a, b, c) => {
    const { roomId, pseudo, tag } = parseRoomArgs(a, b, c);
    const room = getLiveRoom(roomId);
    if (!room || !room.game) {
      return socket.emit('error', 'Room not found');
    }
    const game = room.game;
    const identity = resolveIdentity(pseudo, tag);

    // Leave any other game rooms this socket might still be subscribed to
    for (const r of socket.rooms) {
      if (r !== socket.id && r !== roomId) {
        removeMember(r, socket.id);
        socket.leave(r);
      }
    }
    socket.join(roomId);

    const accountKey = identity ? accKey(identity.pseudo, identity.tag) : `anon:${socket.id}`;
    const member = addMember(roomId, socket.id, { accountKey });
    const role = (member && member.role) || 'P2';

    if (identity) {
      try {
        await db.update(users)
          .set({
            currentRoomId: roomId,
            gameMode: game.mode,
            gameDifficulty: game.difficulty,
            gameLevel: game.level || 1,
            lastActive: new Date(),
          })
          .where(and(eq(users.pseudo, identity.pseudo), eq(users.tag, identity.tag)));
      } catch (e) {
        console.error('DB Error (join_room):', e);
      }
    }

    socket.emit('init_game', buildInitPayload(game, role));

    if (identity) notifyFriendsAboutMe(identity.pseudo, identity.tag);
  });

  socket.on('leave_room', async (a, b, c) => {
    const { roomId, pseudo, tag } = parseRoomArgs(a, b, c);
    if (roomId) {
      removeMember(roomId, socket.id);
      socket.leave(roomId);
    }
    const identity = resolveIdentity(pseudo, tag);
    if (identity) {
      try {
        await db.update(users)
          .set(CLEARED_ROOM_FIELDS)
          .where(and(eq(users.pseudo, identity.pseudo), eq(users.tag, identity.tag)));
        notifyFriendsAboutMe(identity.pseudo, identity.tag);
      } catch (e) {
        console.error('DB Error (leave_room):', e);
      }
    }
  });

  socket.on('cursor_move', ({ x, y, roomId, role } = {}) => {
    const room = getLiveRoom(roomId);
    socket.to(roomId).emit('partner_cursor', {
      id: socket.id,
      x, y,
      role: role || room?.members.get(socket.id)?.role || 'P1',
    });
  });

  socket.on('cursor_leave', ({ roomId } = {}) => {
    socket.to(roomId).emit('partner_leave', { id: socket.id });
  });

  socket.on('flag_cell', ({ x, y, roomId, mark } = {}) => {
    const room = getLiveRoom(roomId);
    const game = room && room.game;
    if (!game || game.hp <= 0) return;

    const cell = game.toggleFlag(x, y, mark);
    if (cell) {
      io.to(roomId).emit('update_grid', [toCellView(cell)]);
    }
  });

  socket.on('scan_cell', ({ x, y, roomId } = {}) => {
    const room = getLiveRoom(roomId);
    const game = room && room.game;
    if (!game || game.hp <= 0) return;

    const result = game.scanCell(x, y);
    if (result) {
      io.to(roomId).emit('update_grid', [toCellView(result.cell)]);
      io.to(roomId).emit('update_scans', { scansAvailable: result.scansAvailable });
    }
  });

  socket.on('click_cell', async ({ x, y, roomId } = {}) => {
    const room = getLiveRoom(roomId);
    const game = room && room.game;
    if (!game || game.hp <= 0) return;
    if (game.pending) return;

    if (!game.isGenerated && game.noGuess) {
      game.pending = true;
      io.to(roomId).emit('board_generating', { by: socket.id });
      try {
        const marked = game.grid.flat().filter(c => c.flag || c.scanned);
        const generated = await runTask('ms:generate', {
          config: extractGameConfig(game), start: { x, y }, seed: randomSeed(),
        });
        if (room.game !== game) return;
        game.grid = generated.grid;
        game.minesCount = generated.minesCount;
        game.isGenerated = true;
        for (const { x: mx, y: my, flag, scanned } of marked) {
          const cell = game.grid[my][mx];
          if (!cell.isOpen) Object.assign(cell, { flag, scanned });
        }
        const given = (generated.meta && generated.meta.givenCells) || [];
        if (given.length) {
          io.to(roomId).emit('update_grid', given.map(g => toCellView(game.grid[g.y][g.x])));
        }
      } catch (err) {
        if (room.game !== game) return;
        game.generateMines(x, y);
        io.to(roomId).emit('board_fallback', { reason: err.message });
      } finally {
        game.pending = false;
      }
      io.to(roomId).emit('update_mines', { mines: game.minesCount });
      if (isInfiniteMode(game.mode)) scheduleNextLevelPrecompute(game);
    }

    const wasGenerated = game.isGenerated;
    const result = game.processClick(x, y);

    if (wasGenerated !== game.isGenerated) {
      io.to(roomId).emit('update_mines', { mines: game.minesCount });
      if (isInfiniteMode(game.mode)) scheduleNextLevelPrecompute(game);
    }

    if (result.hitMine) {
      game.hp -= 1;
      io.to(roomId).emit('explosion', { x, y, hp: game.hp });
      if (game.hp <= 0) {
        const allMines = [];
        for (let r = 0; r < game.rows; r++) {
          for (let c = 0; c < game.cols; c++) {
            if (game.grid[r][c].isMine) {
              allMines.push({ ...game.grid[r][c], isOpen: true });
            }
          }
        }
        io.to(roomId).emit('game_over', {
          mines: allMines.map(c => toCellView(c, { reveal: true })),
        });
        await clearRoomAccounts(roomId, 'game_over');
      }
      return;
    }

    io.to(roomId).emit('update_grid', result.changes.map(c => toCellView(c)));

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
        if (room.game !== game) return;
        if (next && next.grid) {
          game.grid = next.grid;
          game.minesCount = next.minesCount;
        } else {
          game.initializeNextLevel(lastRow);
        }
        game.isGenerated = true;
        scheduleNextLevelPrecompute(game);

        io.to(roomId).emit('level_complete', {
          grid: toGridView(game),
          score: game.score,
          level: game.level,
          mines: game.minesCount,
          scansAvailable: game.scansAvailable,
          hp: game.hp,
          rewards,
          boardsCleared: game.boardsCleared,
        });

        await clearRoomAccounts(roomId, 'level_complete', { gameLevel: game.level, lastActive: new Date() });
      } else {
        io.to(roomId).emit('game_win');
        await clearRoomAccounts(roomId, 'game_win');
      }
    }
  });

  socket.on('restart_game', async ({ roomId } = {}) => {
    const room = getLiveRoom(roomId);
    const oldGame = room && room.game;
    if (!oldGame) return;

    // Restart uses the previous game's config as source of truth; client-sent
    // params are ignored (a reloaded client has default setup state).
    const safeMode = normalizeMode(oldGame.mode);
    const safeDiff = oldGame.difficulty || 'medium';
    const safeHp = oldGame.initialHp || 3;

    let dRows, dCols, dMines;
    let dScans = 0;
    let dAllowLying = false;
    let dLyingChance = 12.5;

    if (safeDiff === 'custom') {
      dRows = oldGame.rows;
      dCols = oldGame.cols;
      dMines = oldGame.initialMinesCount || oldGame.minesCount;
      dScans = oldGame.customScans || 0;
      dAllowLying = oldGame.allowLying || false;
      dLyingChance = oldGame.lyingChance || 12.5;
    } else {
      const preset = getDifficultyPreset(safeDiff);
      dRows = preset.rows;
      dCols = preset.cols;
      dMines = preset.mines;
    }

    oldGame.pending = false;
    oldGame._nextLevelPromise = null;

    const newGame = new MinesweeperGame(dRows, dCols, dMines, safeMode, safeHp, safeDiff, dScans, dAllowLying, dLyingChance, {
      infiniteOptions: oldGame.infiniteOptions, noGuess: oldGame.noGuess,
    });
    newGame.initializeEmptyGrid();
    newGame.level = 1;
    room.game = newGame;
    room.lastActivity = Date.now();

    await clearRoomAccounts(roomId, 'restart_game', {
      gameMode: safeMode, gameDifficulty: safeDiff, gameLevel: 1, lastActive: new Date(),
    });

    // A11: send each member their own role
    if (room.members.size > 0) {
      for (const [socketId, member] of room.members) {
        io.to(socketId).emit('init_game', buildInitPayload(newGame, member.role));
      }
    } else {
      io.to(roomId).emit('init_game', buildInitPayload(newGame));
    }
  });
}

module.exports = { registerMinesweeperHandlers };
