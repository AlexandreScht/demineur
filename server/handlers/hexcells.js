const { v4: uuidv4 } = require('uuid');
const { HexcellsGame } = require('../hexGameLogic');
const { db } = require('../db');
const { users } = require('../db/schema');
const { eq, and } = require('drizzle-orm');
const {
  normalizeMode, createRoom, getLiveRoom, addMember, removeMember,
} = require('../rooms');

// No gameType/roomKind columns on purpose: stays valid if migration 0003 has not run.
const CLEARED_ROOM_FIELDS = { currentRoomId: null, gameMode: null, gameDifficulty: null, gameLevel: null };

function resolveIdentity(socket, pseudo, tag) {
  const acc = socket.userAccount;
  if (acc && acc.pseudo && acc.tag) return { pseudo: acc.pseudo, tag: acc.tag };
  if (pseudo && tag) return { pseudo, tag };
  return null;
}

// Accepts ({ roomId, pseudo, tag }) or positional (roomId, pseudo, tag)
function parseRoomArgs(a, b, c) {
  if (a && typeof a === 'object') return { roomId: a.roomId, pseudo: a.pseudo, tag: a.tag };
  return { roomId: a, pseudo: b, tag: c };
}

function buildHexInitPayload(roomId, game, role) {
  const payload = {
    roomId,
    mode: game.mode,
    settings: { ...game.settings },
    infiniteOptions: { ...game.infiniteOptions },
    level: game.level,
    score: game.score,
    view: game.toClientView({ revealAll: game.state === 'lost' || game.state === 'won' }),
  };
  if (role) payload.role = role;
  return payload;
}

async function clearRoomAccounts(roomId, label, patch, notifyFriendsAboutMe, database = db) {
  try {
    const affected = await database.select().from(users).where(eq(users.currentRoomId, roomId));
    await database.update(users).set(patch).where(eq(users.currentRoomId, roomId));
    if (typeof notifyFriendsAboutMe === 'function') {
      for (const u of affected) notifyFriendsAboutMe(u.pseudo, u.tag);
    }
  } catch (e) {
    console.error(`DB Error (${label}):`, e);
  }
}

async function persistUser(database, identity, ctx, patch, label) {
  try {
    await database.update(users).set(patch).where(
      and(eq(users.pseudo, identity.pseudo), eq(users.tag, identity.tag)),
    );
  } catch (e) {
    console.error(`DB Error (${label}):`, e);
  }
}

function getHexRoom(roomId) {
  const room = getLiveRoom(roomId);
  if (!room || room.gameType !== 'hexcells' || !room.game) return null;
  return room;
}

async function handleHexJoin(io, socket, ctx, rawArgs) {
  const args = Array.isArray(rawArgs) ? rawArgs : [rawArgs];
  const { roomId, pseudo, tag } = parseRoomArgs(args[0], args[1], args[2]);
  const room = getHexRoom(roomId);
  if (!room) {
    socket.emit('hex:error', { reason: 'Room not found' });
    return false;
  }

  for (const r of socket.rooms) {
    if (r !== socket.id && r !== roomId) {
      removeMember(r, socket.id);
      socket.leave(r);
    }
  }
  socket.join(roomId);

  const database = ctx.db || db;
  const identity = resolveIdentity(socket, pseudo, tag);
  const accountKey = identity ? ctx.accKey(identity.pseudo, identity.tag) : 'anon:' + socket.id;
  const member = addMember(roomId, socket.id, { accountKey });
  const role = (member && member.role) || 'P2';

  if (identity) {
    await persistUser(database, identity, ctx, {
      currentRoomId: roomId,
      gameMode: room.game.mode,
      gameDifficulty: room.difficulty || 'custom',
      gameLevel: room.game.level || 1,
      lastActive: new Date(),
    }, 'hex:join_room');
  }

  socket.emit('hex:init_game', buildHexInitPayload(roomId, room.game, role));

  if (identity && ctx.notifyFriendsAboutMe) ctx.notifyFriendsAboutMe(identity.pseudo, identity.tag);
  return true;
}

function registerHexcellsHandlers(io, socket, ctx) {
  const database = () => ctx.db || db;

  const emitUpdate = (roomId, game, exploded) => {
    io.to(roomId).emit('hex:update', {
      roomId,
      view: game.toClientView(),
      exploded,
      mistakes: game.mistakes,
      hintsLeft: game.hintsLeft,
      gameState: game.state,
    });
  };

  socket.on('hex:create_room', async ({
    mode, settings, preset, difficulty, infiniteOptions, infinite, pseudo, tag,
  } = {}) => {
    const safeMode = normalizeMode(mode);
    const game = new HexcellsGame({
      mode: safeMode,
      preset: preset || difficulty,
      settings,
      infiniteOptions: infiniteOptions || infinite,
    });
    game.initializeEmptyBoard();

    const roomId = uuidv4().substring(0, 6).toUpperCase();
    const identity = resolveIdentity(socket, pseudo, tag);
    const hostKey = identity ? ctx.accKey(identity.pseudo, identity.tag) : 'anon:' + socket.id;
    const room = createRoom({ id: roomId, gameType: 'hexcells', kind: 'coop', hostKey, game });
    room.difficulty = difficulty || preset || 'custom';
    addMember(roomId, socket.id, { accountKey: hostKey, role: 'P1' });

    if (identity) {
      await persistUser(database(), identity, ctx, {
        currentRoomId: roomId,
        gameMode: safeMode,
        gameDifficulty: room.difficulty,
        gameLevel: 1,
        lastActive: new Date(),
      }, 'hex:create_room');
    }

    socket.join(roomId);
    socket.emit('hex:room_created', { roomId });
    socket.emit('hex:init_game', buildHexInitPayload(roomId, game, 'P1'));

    if (identity && ctx.notifyFriendsAboutMe) ctx.notifyFriendsAboutMe(identity.pseudo, identity.tag);
  });

  socket.on('hex:join_room', async (a, b, c) => {
    await handleHexJoin(io, socket, ctx, [a, b, c]);
  });

  socket.on('hex:reveal', async ({ roomId, col, row } = {}) => {
    const room = getHexRoom(roomId);
    if (!room) return;
    const game = room.game;

    const result = game.reveal(col, row);
    if (!result || result.ignored) return;
    room.lastActivity = Date.now();

    emitUpdate(roomId, game, !!result.hitMine);

    if (result.won) {
      if (game.mode === 'infinite') {
        // initializeNextLevel() already applies rewards and bumps level/score.
        const next = game.initializeNextLevel();
        io.to(roomId).emit('hex:level_complete', {
          roomId,
          level: next.level,
          score: next.score,
          streak: next.streak,
          boardsCleared: next.boardsCleared,
          rewards: next.rewards,
          view: game.toClientView(),
        });
        await clearRoomAccounts(roomId, 'hex:level_complete',
          { gameLevel: game.level, lastActive: new Date() }, ctx.notifyFriendsAboutMe, database());
      } else {
        io.to(roomId).emit('hex:game_win', {
          roomId, view: game.toClientView({ revealAll: true }), mistakes: game.mistakes,
        });
        await clearRoomAccounts(roomId, 'hex:game_win', CLEARED_ROOM_FIELDS, ctx.notifyFriendsAboutMe, database());
      }
    } else if (result.lost) {
      io.to(roomId).emit('hex:game_over', {
        roomId, view: game.toClientView({ revealAll: true }), mistakes: game.mistakes,
      });
      await clearRoomAccounts(roomId, 'hex:game_over', CLEARED_ROOM_FIELDS, ctx.notifyFriendsAboutMe, database());
    }
  });

  socket.on('hex:flag', ({ roomId, col, row, mark } = {}) => {
    const room = getHexRoom(roomId);
    if (!room) return;
    const res = room.game.toggleFlag(col, row, mark);
    if (!res) return;
    room.lastActivity = Date.now();
    emitUpdate(roomId, room.game, false);
  });

  socket.on('hex:hint', ({ roomId } = {}) => {
    const room = getHexRoom(roomId);
    if (!room) return;
    const game = room.game;
    const hint = game.useHint();
    if (hint) {
      io.to(roomId).emit('hex:hint_result', {
        roomId, col: hint.col, row: hint.row, action: hint.action, hintsLeft: hint.hintsLeft,
      });
    } else {
      io.to(roomId).emit('hex:hint_result', { roomId, none: true, hintsLeft: game.hintsLeft });
    }
  });

  socket.on('hex:cursor_move', ({ roomId, x, y, col, row, role } = {}) => {
    const room = getLiveRoom(roomId);
    const payload = { id: socket.id, role: role || room?.members.get(socket.id)?.role || 'P1' };
    if (x !== undefined) payload.x = x;
    if (y !== undefined) payload.y = y;
    if (col !== undefined) payload.col = col;
    if (row !== undefined) payload.row = row;
    socket.to(roomId).emit('hex:partner_cursor', payload);
  });

  socket.on('hex:cursor_leave', ({ roomId } = {}) => {
    socket.to(roomId).emit('hex:partner_leave', { id: socket.id });
  });

  socket.on('hex:restart', async ({ roomId } = {}) => {
    const room = getHexRoom(roomId);
    if (!room) return;
    const oldGame = room.game;
    const newGame = new HexcellsGame({
      mode: oldGame.mode,
      settings: { ...oldGame.settings },
      infiniteOptions: { ...oldGame.infiniteOptions },
    });
    newGame.initializeEmptyBoard();
    room.game = newGame;
    room.lastActivity = Date.now();

    await clearRoomAccounts(roomId, 'hex:restart', {
      gameMode: newGame.mode,
      gameDifficulty: room.difficulty || 'custom',
      gameLevel: 1,
      lastActive: new Date(),
    }, ctx.notifyFriendsAboutMe, database());

    if (room.members.size > 0) {
      for (const [socketId, member] of room.members) {
        io.to(socketId).emit('hex:init_game', buildHexInitPayload(roomId, newGame, member.role));
      }
    } else {
      io.to(roomId).emit('hex:init_game', buildHexInitPayload(roomId, newGame));
    }
  });

  socket.on('hex:leave_room', async (a, b, c) => {
    const { roomId, pseudo, tag } = parseRoomArgs(a, b, c);
    if (roomId) {
      removeMember(roomId, socket.id);
      socket.leave(roomId);
    }
    const identity = resolveIdentity(socket, pseudo, tag);
    if (identity) {
      await persistUser(database(), identity, ctx, CLEARED_ROOM_FIELDS, 'hex:leave_room');
      if (ctx.notifyFriendsAboutMe) ctx.notifyFriendsAboutMe(identity.pseudo, identity.tag);
    }
  });
}

module.exports = { registerHexcellsHandlers, handleHexJoin };
