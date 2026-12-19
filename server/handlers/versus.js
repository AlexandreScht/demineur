const { v4: uuidv4 } = require('uuid');
const { VersusMatch } = require('../versus/match');
const { db } = require('../db');
const { users } = require('../db/schema');
const { eq, and } = require('drizzle-orm');
const {
  createRoom, getLiveRoom, deleteRoom, addMember, removeMember,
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

function isAnonKey(accountKey) {
  return typeof accountKey === 'string' && accountKey.startsWith('anon:');
}

async function persistUser(database, identity, patch, label) {
  try {
    await database.update(users).set(patch).where(
      and(eq(users.pseudo, identity.pseudo), eq(users.tag, identity.tag)),
    );
  } catch (e) {
    console.error(`DB Error (${label}):`, e);
  }
}

function difficultyLabel(payload, match) {
  if (match.gameType === 'hexcells') {
    const hex = payload?.hexSettings;
    return hex?.preset || hex?.difficulty || 'custom';
  }
  return match.config.minesweeperConfig.difficulty;
}

// --- Emission helpers: every gameplay event is addressed to a single player ---

function emitToPlayer(io, player, event, payload) {
  if (!player) return;
  for (const sId of player.socketIds) io.to(sId).emit(event, payload);
}

function emitLobbyState(io, match) {
  const payload = match.getLobbyState();
  for (const player of match.players.values()) emitToPlayer(io, player, 'versus:lobby_state', payload);
}

function buildMatchStartPayload(match, player) {
  const opp = match.getOpponent(player.accountKey);
  return {
    roomId: match.roomId,
    config: match.config,
    myRole: player.role,
    boardIndex: player.boardIndex,
    totalRounds: match.config.rounds,
    state: match.getPlayerState(player.accountKey),
    opponent: opp ? match.getPlayerProgress(opp.accountKey) : null,
    ...(match.overtime ? { overtime: match.getOvertimeFor(player.accountKey) } : {}),
  };
}

function emitMatchStart(io, match) {
  for (const player of match.players.values()) {
    emitToPlayer(io, player, 'versus:match_start', buildMatchStartPayload(match, player));
  }
}

function emitMatchEnd(io, match) {
  for (const player of match.players.values()) {
    emitToPlayer(io, player, 'versus:match_end', match.getMatchEndPayloadFor(player.accountKey));
  }
  emitLobbyState(io, match);
}

function emitOpponentProgress(io, match, accountKey) {
  const opp = match.getOpponent(accountKey);
  if (!opp) return;
  emitToPlayer(io, opp, 'versus:opponent_progress', {
    roomId: match.roomId,
    opponent: match.getPlayerProgress(accountKey),
  });
}

function hasConnectedPlayer(match) {
  for (const player of match.players.values()) {
    if (player.socketIds.size > 0) return true;
  }
  return false;
}

function disposeRoom(match) {
  match.cleanup();
  deleteRoom(match.roomId);
}

// A player without any socket left cannot be waiting for a rematch.
function dropStaleRematch(player) {
  if (player && player.socketIds.size === 0) player.rematchWanted = false;
}

function getVersusRoom(roomId) {
  const room = getLiveRoom(roomId);
  if (!room || room.kind !== 'versus' || !room.versus) return null;
  return room;
}

// Resolves the room, the match and the player bound to this very socket.
function getMemberContext(socket, roomId) {
  const room = getVersusRoom(roomId);
  if (!room) return null;
  const member = room.members.get(socket.id);
  const player = member ? room.versus.players.get(member.accountKey) : null;
  if (!player) return null;
  return { room, match: room.versus, player, accountKey: player.accountKey };
}

// Match-side effects of a socket leaving (explicit leave or switching room).
function leaveVersusMatch(io, match, accountKey, socketId) {
  const player = match.players.get(accountKey);
  if (!player) return;

  if (match.status === 'playing') {
    const res = match.forfeit(accountKey);
    if (res.ok) emitMatchEnd(io, match);
    match.removePlayerSocket(accountKey, socketId);
    dropStaleRematch(player);
    if (!hasConnectedPlayer(match)) disposeRoom(match);
    return;
  }

  if (match.status === 'waiting') {
    match.removePlayerFromLobby(accountKey);
    const remaining = [...match.players.values()];
    if (remaining.length === 0) {
      disposeRoom(match);
      return;
    }
    if (match.hostKey === accountKey) {
      const [newHost] = remaining;
      match.hostKey = newHost.accountKey;
      newHost.role = 'P1'; // keeps addPlayer()'s P1/P2 assignment consistent for the next joiner
      const room = getLiveRoom(match.roomId);
      if (room) {
        room.hostKey = newHost.accountKey;
        for (const member of room.members.values()) {
          if (member.accountKey === newHost.accountKey) member.role = 'P1';
        }
      }
    }
    emitLobbyState(io, match);
    return;
  }

  // finished
  match.removePlayerSocket(accountKey, socketId);
  dropStaleRematch(player);
  if (!hasConnectedPlayer(match)) {
    disposeRoom(match);
    return;
  }
  emitLobbyState(io, match);
}

// --- Gameplay result fan-out ---

function dispatchActionResult(io, match, accountKey, res) {
  if (!res || !res.ok) return;
  const player = match.players.get(accountKey);
  const roomId = match.roomId;

  if (res.startReady) {
    for (const p of match.players.values()) {
      emitToPlayer(io, p, 'versus:start_ready', {
        roomId,
        readyKey: res.readyKey,
        startSync: match.getStartSyncFor(p.accountKey),
      });
    }
    return;
  }

  if (res.startGo) {
    for (const p of match.players.values()) {
      emitToPlayer(io, p, 'versus:start_sync_go', {
        roomId,
        boardIndex: 0,
        state: match.getPlayerState(p.accountKey),
        opponent: match.getOpponentSummary(p.accountKey),
      });
    }
    return;
  }

  if (res.matchEnd) {
    emitToPlayer(io, player, 'versus:state_update', {
      roomId,
      boardIndex: player.boardIndex,
      state: match.getPlayerState(accountKey),
      ...(res.exploded !== undefined ? { exploded: res.exploded } : {}),
    });
    emitMatchEnd(io, match);
    emitOpponentProgress(io, match, accountKey);
    return;
  }

  if (res.boardAdvanced) {
    emitToPlayer(io, player, 'versus:board_advance', {
      roomId,
      boardIndex: res.boardIndex,
      boardsCleared: res.boardsCleared,
      rewards: res.rewards || null,
      state: match.getPlayerState(accountKey),
    });
    emitOpponentProgress(io, match, accountKey);
    return;
  }

  emitToPlayer(io, player, 'versus:state_update', {
    roomId,
    boardIndex: player.boardIndex,
    state: match.getPlayerState(accountKey),
    ...(res.exploded !== undefined ? { exploded: res.exploded } : {}),
    ...(res.lastHint ? { lastHint: res.lastHint } : {}),
  });
  emitOpponentProgress(io, match, accountKey);
  if (res.overtimeStarted) {
    for (const participant of match.players.values()) {
      emitToPlayer(io, participant, 'versus:overtime_started', { roomId, ...match.getOvertimeFor(participant.accountKey) });
    }
  }
}

async function handleVersusJoin(io, socket, ctx, rawArgs) {
  const args = Array.isArray(rawArgs) ? rawArgs : [rawArgs];
  const { roomId, pseudo, tag } = parseRoomArgs(args[0], args[1], args[2]);
  const room = getVersusRoom(roomId);
  if (!room) {
    socket.emit('versus:error', { reason: 'NOT_FOUND' });
    return false;
  }
  const match = room.versus;
  const database = ctx.db || db;

  const identity = resolveIdentity(socket, pseudo, tag);
  const accountKey = identity ? ctx.accKey(identity.pseudo, identity.tag) : 'anon:' + socket.id;

  const res = match.addPlayer({
    accountKey,
    pseudo: (identity && identity.pseudo) || pseudo || 'Joueur',
    tag: (identity && identity.tag) || tag || '0000',
    socketId: socket.id,
  });
  if (!res.ok) {
    socket.emit('versus:error', { reason: res.reason });
    return false;
  }

  for (const r of [...(socket.rooms || [])]) {
    if (r === socket.id || r === roomId) continue;
    const old = getLiveRoom(r);
    if (old && old.kind === 'versus' && old.versus) {
      const oldMember = old.members.get(socket.id);
      if (oldMember) leaveVersusMatch(io, old.versus, oldMember.accountKey, socket.id);
    }
    removeMember(r, socket.id);
    socket.leave(r);
  }
  socket.join(roomId);
  addMember(roomId, socket.id, { accountKey, role: res.player.role });
  room.lastActivity = Date.now();

  if (identity) {
    await persistUser(database, identity, {
      currentRoomId: roomId,
      gameMode: match.format,
      gameDifficulty: room.difficulty || 'custom',
      gameLevel: 1,
      lastActive: new Date(),
    }, 'versus:join_room');
    if (ctx.notifyFriendsAboutMe) ctx.notifyFriendsAboutMe(identity.pseudo, identity.tag);
  }

  emitLobbyState(io, match);

  if (res.reconnected && match.status === 'playing') {
    emitToPlayer(io, res.player, 'versus:match_start', buildMatchStartPayload(match, res.player));
    emitOpponentProgress(io, match, accountKey);
  } else if (res.reconnected && match.status === 'finished') {
    emitToPlayer(io, res.player, 'versus:match_end', match.getMatchEndPayloadFor(accountKey));
  }
  return true;
}

function handleVersusDisconnect(io, socket, ctx, affectedRoomIds) {
  const acc = socket.userAccount;
  const identityKey = acc && acc.pseudo && acc.tag && ctx && ctx.accKey
    ? ctx.accKey(acc.pseudo, acc.tag) : null;

  for (const roomId of affectedRoomIds || []) {
    try {
      const room = getVersusRoom(roomId);
      if (!room) continue;
      const match = room.versus;

      let player = null;
      for (const p of match.players.values()) {
        if (p.socketIds.has(socket.id)) { player = p; break; }
      }
      if (!player && identityKey) player = match.players.get(identityKey) || null;
      if (!player) continue;

      match.removePlayerSocket(player.accountKey, socket.id);
      if (player.socketIds.size > 0) continue;

      if (match.status === 'playing') {
        match.handleDisconnect(player.accountKey, () => {
          emitMatchEnd(io, match);
          if (!hasConnectedPlayer(match)) disposeRoom(match);
        });
        emitOpponentProgress(io, match, player.accountKey);
      } else {
        dropStaleRematch(player);
      }
      emitLobbyState(io, match);
    } catch (e) {
      console.error('Versus error (disconnect):', e);
    }
  }
}

function registerVersusHandlers(io, socket, ctx) {
  const database = () => ctx.db || db;

  // A throwing handler must never take the whole server down.
  const guard = (label, fn) => (...args) => {
    const fail = (e) => {
      console.error(`Versus error (${label}):`, e);
      socket.emit('versus:error', { reason: 'INTERNAL' });
    };
    try {
      const out = fn(...args);
      return out && typeof out.then === 'function' ? out.catch(fail) : out;
    } catch (e) {
      fail(e);
    }
  };

  const onAction = (event, run) => {
    socket.on(event, guard(event, (payload) => {
      const { roomId, ...rest } = payload || {};
      const mctx = getMemberContext(socket, roomId);
      if (!mctx) return;
      mctx.room.lastActivity = Date.now();
      dispatchActionResult(io, mctx.match, mctx.accountKey, run(mctx.match, mctx.accountKey, rest));
    }));
  };

  socket.on('versus:create_room', guard('versus:create_room', async (payload) => {
    const input = payload && typeof payload === 'object' ? payload : {};
    const identity = resolveIdentity(socket, input.pseudo, input.tag);
    const hostKey = identity ? ctx.accKey(identity.pseudo, identity.tag) : 'anon:' + socket.id;
    const roomId = uuidv4().substring(0, 6).toUpperCase();

    const match = new VersusMatch({
      roomId,
      hostKey,
      config: input,
      masterSeed: ctx.masterSeed,
      disconnectGraceMs: ctx.disconnectGraceMs,
      overtimeMsOverride: ctx.overtimeMsOverride,
      onOvertimeExpire: () => {
        emitMatchEnd(io, match);
        if (!hasConnectedPlayer(match)) disposeRoom(match);
      },
    });
    match.addPlayer({
      accountKey: hostKey,
      pseudo: (identity && identity.pseudo) || input.pseudo || 'Joueur',
      tag: (identity && identity.tag) || input.tag || '0000',
      socketId: socket.id,
    });

    const room = createRoom({ id: roomId, gameType: match.gameType, kind: 'versus', hostKey, versus: match });
    room.difficulty = difficultyLabel(input, match);
    addMember(roomId, socket.id, { accountKey: hostKey, role: 'P1' });
    socket.join(roomId);

    if (identity) {
      await persistUser(database(), identity, {
        currentRoomId: roomId,
        gameMode: match.format,
        gameDifficulty: room.difficulty,
        gameLevel: 1,
        lastActive: new Date(),
      }, 'versus:create_room');
      if (ctx.notifyFriendsAboutMe) ctx.notifyFriendsAboutMe(identity.pseudo, identity.tag);
    }

    emitLobbyState(io, match);
  }));

  socket.on('versus:join_room', guard('versus:join_room', async (a, b, c) => {
    await handleVersusJoin(io, socket, ctx, [a, b, c]);
  }));

  socket.on('versus:start', guard('versus:start', ({ roomId } = {}) => {
    const mctx = getMemberContext(socket, roomId);
    if (!mctx) {
      socket.emit('versus:error', { reason: 'NOT_FOUND' });
      return;
    }
    const res = mctx.match.start(mctx.accountKey);
    if (!res.ok) {
      socket.emit('versus:error', { reason: res.reason });
      return;
    }
    mctx.room.lastActivity = Date.now();
    emitLobbyState(io, mctx.match);
    emitMatchStart(io, mctx.match);
  }));

  onAction('versus:start_ready', (match, key) => match.markFlashReady(key));
  onAction('versus:ms_click', (match, key, { x, y }) => match.msClick(key, x, y));
  onAction('versus:ms_flag', (match, key, { x, y, mark }) => match.msFlag(key, x, y, mark));
  onAction('versus:ms_scan', (match, key, { x, y }) => match.msScan(key, x, y));
  onAction('versus:hex_reveal', (match, key, { col, row }) => match.hexReveal(key, col, row));
  onAction('versus:hex_flag', (match, key, { col, row, mark }) => match.hexFlag(key, col, row, mark));
  onAction('versus:hex_hint', (match, key) => match.hexHint(key));

  socket.on('versus:forfeit', guard('versus:forfeit', ({ roomId } = {}) => {
    const mctx = getMemberContext(socket, roomId);
    if (!mctx) return;
    const res = mctx.match.forfeit(mctx.accountKey);
    if (res.ok) emitMatchEnd(io, mctx.match);
  }));

  socket.on('versus:rematch', guard('versus:rematch', ({ roomId } = {}) => {
    const mctx = getMemberContext(socket, roomId);
    if (!mctx) return;
    const res = mctx.match.requestRematch(mctx.accountKey);
    if (!res.ok) return;
    mctx.room.lastActivity = Date.now();
    emitLobbyState(io, mctx.match);
    if (res.restarted) emitMatchStart(io, mctx.match);
  }));

  socket.on('versus:leave_room', guard('versus:leave_room', async (a, b, c) => {
    const { roomId, pseudo, tag } = parseRoomArgs(a, b, c);
    const room = getVersusRoom(roomId);
    if (!room) return;

    const member = room.members.get(socket.id);
    const accountKey = member ? member.accountKey : null;
    const player = accountKey ? room.versus.players.get(accountKey) : null;

    socket.leave(roomId);
    removeMember(roomId, socket.id);
    if (player) leaveVersusMatch(io, room.versus, accountKey, socket.id);

    let identity = resolveIdentity(socket, pseudo, tag);
    if (!identity && player && !isAnonKey(accountKey)) identity = { pseudo: player.pseudo, tag: player.tag };
    if (identity) {
      await persistUser(database(), identity, CLEARED_ROOM_FIELDS, 'versus:leave_room');
      if (ctx.notifyFriendsAboutMe) ctx.notifyFriendsAboutMe(identity.pseudo, identity.tag);
    }
  }));
}

module.exports = { registerVersusHandlers, handleVersusJoin, handleVersusDisconnect };
