const { v4: uuidv4 } = require('uuid');
const { HexcellsGame } = require('../hexGameLogic');
const { db } = require('../db');
const { users } = require('../db/schema');
const { eq, and } = require('drizzle-orm');
const {
  normalizeMode, createRoom, getLiveRoom, addMember, removeMember, emitRoomPresence, dropStaleSubscribers,
} = require('../rooms');
const { createIntervalGate } = require('../rateLimit');
const { socketSupportsDeltas, partitionRoomSockets, socketIdSupportsDeltas } = require('../deltaSupport');
const { buildHexDelta } = require('../hexDelta');
const { reply } = require('../ack');
const { sanitizeHexSettings } = require('../limits');

// Même seuil que cursor_move (handlers/minesweeper.js).
const CURSOR_MIN_INTERVAL_MS = 25;

// Une demande de resynchronisation renvoie la vue complète : pas plus d'une par seconde et par socket.
const RESYNC_MIN_INTERVAL_MS = 1000;

// No gameType/roomKind columns on purpose: stays valid if migration 0003 has not run.
const CLEARED_ROOM_FIELDS = { currentRoomId: null, gameMode: null, gameDifficulty: null, gameLevel: null };

// Charge non fiable : `null` ou un scalaire ne doit jamais être déstructuré.
const asObject = value => (value && typeof value === 'object' ? value : {});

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

// Révision de la partie vue par les clients « deltas » : +1 à chaque hex:delta, jamais remise à zéro
// (la salle survit aux restart). Les états complets l'embarquent pour que le client sache d'où repartir.
function currentRev(room) {
  return room.rev ?? 0;
}

// Diffuse un événement portant un état complet. Les sockets « deltas » reçoivent en plus `rev`, les
// autres le payload d'avant ; sans socket « deltas » dans la salle, rien ne change (diffusion simple).
function emitFullToRoom(io, room, event, payload) {
  const { capable, legacy } = partitionRoomSockets(io, room.id);
  if (capable.length === 0) {
    io.to(room.id).emit(event, payload);
    return;
  }
  io.to(capable).emit(event, { ...payload, rev: currentRev(room) });
  if (legacy.length > 0) io.to(legacy).emit(event, payload);
}

// Même chose pour une seule socket.
function emitFullToSocket(io, room, socket, event, payload) {
  socket.emit(event, socketSupportsDeltas(socket) ? { ...payload, rev: currentRev(room) } : payload);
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
      emitRoomPresence(io, r);
    }
  }
  socket.join(roomId);

  const database = ctx.db || db;
  const identity = resolveIdentity(socket, pseudo, tag);
  const accountKey = identity ? ctx.accKey(identity.pseudo, identity.tag) : 'anon:' + socket.id;
  const member = addMember(roomId, socket.id, { accountKey });
  const role = (member && member.role) || 'P2';
  dropStaleSubscribers(io, room);
  emitRoomPresence(io, roomId);
  // Init avant l'attente SQL : sinon un delta diffusé entre-temps arriverait avant la vue complète.
  emitFullToSocket(io, room, socket, 'hex:init_game', buildHexInitPayload(roomId, room.game, role));

  if (identity) {
    await persistUser(database, identity, ctx, {
      currentRoomId: roomId,
      gameMode: room.game.mode,
      gameDifficulty: room.difficulty || 'custom',
      gameLevel: room.game.level || 1,
      lastActive: new Date(),
    }, 'hex:join_room');
  }

  if (identity && ctx.notifyFriendsAboutMe) ctx.notifyFriendsAboutMe(identity.pseudo, identity.tag);
  return true;
}

function registerHexcellsHandlers(io, socket, ctx) {
  const database = () => ctx.db || db;

  // `touched` : cases que l'action vient de modifier. Les sockets « deltas » reçoivent alors hex:delta
  // (seulement ces cases) ; elles reçoivent la vue complète pour la génération (lineHints, envoyés une
  // seule fois) et quand il n'y a pas de `touched`. Les autres reçoivent hex:update comme avant.
  const emitUpdate = (room, game, exploded, touched = null, { generated = false } = {}) => {
    const roomId = room.id;
    const legacyPayload = () => ({
      roomId,
      view: game.toClientView(),
      exploded,
      mistakes: game.mistakes,
      hintsLeft: game.hintsLeft,
      gameState: game.state,
    });
    const { capable, legacy } = partitionRoomSockets(io, roomId);
    if (capable.length === 0) {
      io.to(roomId).emit('hex:update', legacyPayload());
      return;
    }
    if (touched && !generated) {
      room.rev = currentRev(room) + 1;
      io.to(capable).emit('hex:delta', buildHexDelta(game, touched, { roomId, rev: room.rev, exploded }));
      if (legacy.length > 0) io.to(legacy).emit('hex:update', legacyPayload());
      return;
    }
    const payload = legacyPayload();
    io.to(capable).emit('hex:update', { ...payload, rev: currentRev(room) });
    if (legacy.length > 0) io.to(legacy).emit('hex:update', payload);
  };

  socket.on('hex:create_room', async (raw) => {
    const {
      mode, settings, preset, difficulty, infiniteOptions, infinite, pseudo, tag,
    } = asObject(raw);
    const safeMode = normalizeMode(mode);
    const game = new HexcellsGame({
      mode: safeMode,
      preset: preset || difficulty,
      settings: sanitizeHexSettings(settings),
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
    emitRoomPresence(io, roomId);
    socket.emit('hex:room_created', { roomId });
    emitFullToSocket(io, room, socket, 'hex:init_game', buildHexInitPayload(roomId, game, 'P1'));

    if (identity && ctx.notifyFriendsAboutMe) ctx.notifyFriendsAboutMe(identity.pseudo, identity.tag);
  });

  socket.on('hex:join_room', async (a, b, c) => {
    await handleHexJoin(io, socket, ctx, [a, b, c]);
  });

  // `ack` (optionnel) : { ok } une fois l'état à jour émis ; refusé ou sans effet : { ok: false, reason }.
  socket.on('hex:reveal', async (payload, ack) => {
    const { roomId, col, row } = payload || {};
    const room = getHexRoom(roomId);
    if (!room) return reply(ack, false, 'NOT_FOUND');
    const game = room.game;

    const result = game.reveal(col, row);
    if (!result || result.ignored) return reply(ack, false, 'IGNORED');
    room.lastActivity = Date.now();

    // Une défaite révèle toutes les mines : elles font partie de ce qui a changé.
    const touched = result.lost
      ? [...result.changes, ...game.grid.flat().filter(cell => cell.active && cell.isMine)]
      : result.changes;
    emitUpdate(room, game, !!result.hitMine, touched, { generated: Boolean(result.generated) });
    reply(ack, true);

    if (result.won) {
      if (game.mode === 'infinite') {
        // initializeNextLevel() already applies rewards and bumps level/score.
        const next = game.initializeNextLevel();
        emitFullToRoom(io, room, 'hex:level_complete', {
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
        emitFullToRoom(io, room, 'hex:game_win', {
          roomId, view: game.toClientView({ revealAll: true }), mistakes: game.mistakes,
        });
        await clearRoomAccounts(roomId, 'hex:game_win', CLEARED_ROOM_FIELDS, ctx.notifyFriendsAboutMe, database());
      }
    } else if (result.lost) {
      emitFullToRoom(io, room, 'hex:game_over', {
        roomId, view: game.toClientView({ revealAll: true }), mistakes: game.mistakes,
      });
      await clearRoomAccounts(roomId, 'hex:game_over', CLEARED_ROOM_FIELDS, ctx.notifyFriendsAboutMe, database());
    }
  });

  socket.on('hex:flag', (payload, ack) => {
    const { roomId, col, row, mark } = payload || {};
    const room = getHexRoom(roomId);
    if (!room) return reply(ack, false, 'NOT_FOUND');
    const res = room.game.toggleFlag(col, row, mark);
    if (!res) return reply(ack, false, 'IGNORED');
    room.lastActivity = Date.now();
    emitUpdate(room, room.game, false, [room.game.grid[col][row]]);
    reply(ack, true);
  });

  socket.on('hex:hint', (raw) => {
    const { roomId } = asObject(raw);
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

  // Les clients émettent au plus toutes les 35 ms : on n'écarte que les rafales plus rapprochées.
  const allowCursorMove = createIntervalGate(CURSOR_MIN_INTERVAL_MS, ctx.now || Date.now);

  socket.on('hex:cursor_move', (raw) => {
    const { roomId, x, y, col, row, role } = asObject(raw);
    if (typeof roomId !== 'string' || !allowCursorMove()) return;
    const room = getLiveRoom(roomId);
    const payload = { id: socket.id, role: role || room?.members.get(socket.id)?.role || 'P1' };
    if (x !== undefined) payload.x = x;
    if (y !== undefined) payload.y = y;
    if (col !== undefined) payload.col = col;
    if (row !== undefined) payload.row = row;
    socket.to(roomId).emit('hex:partner_cursor', payload);
  });

  socket.on('hex:cursor_leave', (raw) => {
    const { roomId } = asObject(raw);
    if (typeof roomId !== 'string') return;
    socket.to(roomId).emit('hex:partner_leave', { id: socket.id });
  });

  socket.on('hex:restart', async (raw) => {
    const { roomId } = asObject(raw);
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

    // Init avant l'attente SQL : un coup joué entre-temps sur la nouvelle grille ne doit pas la précéder.
    if (room.members.size > 0) {
      for (const [socketId, member] of room.members) {
        const payload = buildHexInitPayload(roomId, newGame, member.role);
        io.to(socketId).emit('hex:init_game', socketIdSupportsDeltas(io, socketId)
          ? { ...payload, rev: currentRev(room) } : payload);
      }
    } else {
      emitFullToRoom(io, room, 'hex:init_game', buildHexInitPayload(roomId, newGame));
    }

    await clearRoomAccounts(roomId, 'hex:restart', {
      gameMode: newGame.mode,
      gameDifficulty: room.difficulty || 'custom',
      gameLevel: 1,
      lastActive: new Date(),
    }, ctx.notifyFriendsAboutMe, database());
  });

  // Un client « deltas » qui détecte un trou de révision redemande la vue complète.
  const allowResync = createIntervalGate(RESYNC_MIN_INTERVAL_MS, ctx.now || Date.now);
  // Payload non fiable : un `null` ferait planter le process (handler hors try, exception dans un nextTick).
  socket.on('hex:resync', (payload) => {
    const roomId = payload && typeof payload === 'object' ? payload.roomId : undefined;
    const room = getHexRoom(roomId);
    if (!room || !room.members.has(socket.id) || !allowResync()) return;
    const { game } = room;
    socket.emit('hex:update', {
      roomId,
      view: game.toClientView({ revealAll: game.state === 'lost' || game.state === 'won' }),
      exploded: false,
      mistakes: game.mistakes,
      hintsLeft: game.hintsLeft,
      gameState: game.state,
      rev: currentRev(room),
    });
  });

  socket.on('hex:leave_room', async (a, b, c) => {
    const { roomId, pseudo, tag } = parseRoomArgs(a, b, c);
    if (roomId) {
      removeMember(roomId, socket.id);
      socket.leave(roomId);
      emitRoomPresence(io, roomId);
    }
    const identity = resolveIdentity(socket, pseudo, tag);
    if (identity) {
      await persistUser(database(), identity, ctx, CLEARED_ROOM_FIELDS, 'hex:leave_room');
      if (ctx.notifyFriendsAboutMe) ctx.notifyFriendsAboutMe(identity.pseudo, identity.tag);
    }
  });
}

module.exports = { registerHexcellsHandlers, handleHexJoin };
