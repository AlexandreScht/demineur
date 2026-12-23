const { v4: uuidv4 } = require('uuid');
const { VersusMatch } = require('../versus/match');
const { db } = require('../db');
const { users } = require('../db/schema');
const { eq, and } = require('drizzle-orm');
const {
  createRoom, getLiveRoom, deleteRoom, addMember, removeMember, emitRoomPresence,
} = require('../rooms');
const { socketIdSupportsDeltas, socketSupportsBoard, socketIdSupportsBoard } = require('../deltaSupport');
const { createIntervalGate } = require('../rateLimit');
const { ProgressThrottle } = require('../versus/progressThrottle');
const { reply } = require('../ack');
const { playBatch, localState, pendingBoards } = require('../versus/localPlay');

// versus:opponent_progress : au plus un envoi par joueur et par fenêtre (les changements de plateau, de
// manche, de vies, de vie/mort et de connexion partent toujours immédiatement).
const PROGRESS_MIN_INTERVAL_MS = 150;
// Une demande de resynchronisation renvoie l'état complet : pas plus d'une par seconde et par socket.
const RESYNC_MIN_INTERVAL_MS = 1000;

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

// Événement portant un état complet : les sockets « deltas » reçoivent en plus la révision de base
// (`rev`) à partir de laquelle appliquer les versus:delta suivants ; les autres, le payload d'avant.
// `skip` : la socket locale qui est à l'origine de l'action (elle l'a déjà appliquée).
function emitStateToPlayer(io, player, event, payload, skip = null) {
  if (!player) return;
  let withRev = null;
  for (const sId of player.socketIds) {
    if (sId === skip) continue;
    if (socketIdSupportsDeltas(io, sId)) {
      withRev ??= { ...payload, rev: player.rev };
      io.to(sId).emit(event, withRev);
    } else {
      io.to(sId).emit(event, payload);
    }
  }
}

// --- Mode local (auth.board) : le client joue sur une réplique de SON plateau ---

// Le dernier onglet capable qui rejoint devient le pilote du joueur ; l'ancien est prévenu.
function takePilot(io, match, player, socket) {
  if (!socketSupportsBoard(socket)) return;
  const previous = player.pilot;
  player.pilot = socket.id;
  player.sentBoard = -1;
  if (previous && previous !== socket.id) io.to(previous).emit('versus:superseded', { roomId: match.roomId });
}

const isPilotPresent = player => Boolean(player?.pilot) && player.socketIds.has(player.pilot);

// Début (ou reprise) de partie : le pilote reçoit en plus `local` une fois le départ donné. Les autres onglets
// capables, écartés, ne reçoivent rien ; les anciens clients, le message d'avant.
function emitBoardState(io, match, player, event, payload) {
  for (const sId of player.socketIds) {
    const capable = socketIdSupportsBoard(io, sId);
    if (capable && sId !== player.pilot) continue;
    let message = payload;
    if (capable && match.startSyncDone && match.status === 'playing') {
      message = { ...payload, local: localState(match, player.accountKey) };
    }
    io.to(sId).emit(event, socketIdSupportsDeltas(io, sId) ? { ...message, rev: player.rev } : message);
  }
}

// Envoie au pilote les plateaux qu'il n'a pas encore.
function emitLocalBoards(io, match, player) {
  if (!isPilotPresent(player)) return;
  for (const board of pendingBoards(match, player)) io.to(player.pilot).emit('versus:board', board);
}

// Calcule le plateau `boardIndex` à l'avance. Un joueur en mode local le reçoit dès qu'il est prêt, et le
// serveur prépare aussi le d'après (pour lui seul) afin que l'envoi suivant soit immédiat.
function prepareBoards(io, match, player, boardIndex) {
  const ready = match.prefetchBoard(boardIndex);
  if (!isPilotPresent(player)) return;
  const { matchNo } = match;
  ready.then(() => {
    if (match.matchNo !== matchNo || match.status !== 'playing') return;
    emitLocalBoards(io, match, player);
    match.prefetchBoard(boardIndex + 1);
  }).catch(e => console.error('Versus error (prepareBoards):', e));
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
    emitBoardState(io, match, player, 'versus:match_start', buildMatchStartPayload(match, player));
  }
}

function emitMatchEnd(io, match) {
  for (const player of match.players.values()) {
    emitToPlayer(io, player, 'versus:match_end', match.getMatchEndPayloadFor(player.accountKey));
  }
  emitLobbyState(io, match);
}

const progressThrottles = new WeakMap(); // match -> ProgressThrottle (une porte par joueur observé)

function progressThrottleOf(match) {
  let throttle = progressThrottles.get(match);
  if (!throttle) {
    throttle = new ProgressThrottle({ minIntervalMs: PROGRESS_MIN_INTERVAL_MS });
    progressThrottles.set(match, throttle);
  }
  return throttle;
}

// Tout sauf le pourcentage : un changement ici n'est jamais retardé.
function progressSignature({ progressPct, ...structural }) {
  return JSON.stringify(structural);
}

// L'adversaire voit en permanence où en est `accountKey` (plateau, manches, vies, %). Les simples
// avancements du % sont regroupés (émission finale garantie) ; `immediate` force l'envoi.
function emitOpponentProgress(io, match, accountKey, { immediate = false } = {}) {
  const opp = match.getOpponent(accountKey);
  if (!opp) return;
  const send = () => {
    const opponent = match.getPlayerProgress(accountKey);
    // Envoi différé : le joueur a pu quitter le salon entre-temps (une exception ici tuerait le process).
    if (!opponent) return null;
    emitToPlayer(io, opp, 'versus:opponent_progress', { roomId: match.roomId, opponent });
    return progressSignature(opponent);
  };
  const current = match.getPlayerProgress(accountKey);
  if (!current) return;
  progressThrottleOf(match).push(accountKey, progressSignature(current), send, { force: immediate });
}

function hasConnectedPlayer(match) {
  for (const player of match.players.values()) {
    if (player.socketIds.size > 0) return true;
  }
  return false;
}

function disposeRoom(match) {
  progressThrottles.get(match)?.cancel();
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
    // Onglet écarté qu'on ferme : le joueur continue dans celui qui pilote.
    if (player.pilot !== socketId && isPilotPresent(player)) {
      match.removePlayerSocket(accountKey, socketId);
      return;
    }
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

// Résultat d'une action ordinaire (clic, marque, scan, indice) : les sockets « deltas » reçoivent
// seulement ce qui change (versus:delta), les autres l'état complet comme avant. Les cas qui touchent
// plus que les cases listées (mort avec sursis, plateau suivant, fin de partie) passent par l'état complet.
function emitActionState(io, match, player, res, touched, skip = null) {
  const { roomId } = match;
  const accountKey = player.accountKey;
  const deltaIds = [];
  const legacyIds = [];
  for (const sId of player.socketIds) {
    if (sId === skip) continue;
    (touched && !res.overtimeStarted && socketIdSupportsDeltas(io, sId) ? deltaIds : legacyIds).push(sId);
  }
  if (deltaIds.length > 0) {
    const delta = { roomId, ...match.buildDelta(accountKey, touched, res) };
    for (const sId of deltaIds) io.to(sId).emit('versus:delta', delta);
  }
  if (legacyIds.length > 0) {
    const payload = {
      roomId,
      boardIndex: player.boardIndex,
      state: match.getPlayerState(accountKey),
      ...(res.exploded !== undefined ? { exploded: res.exploded } : {}),
      ...(res.lastHint ? { lastHint: res.lastHint } : {}),
    };
    // Une socket « deltas » qui reçoit ici l'état complet (sursis) repart de la bonne révision.
    for (const sId of legacyIds) {
      io.to(sId).emit('versus:state_update', socketIdSupportsDeltas(io, sId) ? { ...payload, rev: player.rev } : payload);
    }
  }
}

function dispatchActionResult(io, match, accountKey, res, touched = null, skip = null) {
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
      emitBoardState(io, match, p, 'versus:start_sync_go', {
        roomId,
        boardIndex: 0,
        state: match.getPlayerState(p.accountKey),
        opponent: match.getOpponentSummary(p.accountKey),
      });
      prepareBoards(io, match, p, p.boardIndex + 1);
    }
    return;
  }

  if (res.matchEnd) {
    emitStateToPlayer(io, player, 'versus:state_update', {
      roomId,
      boardIndex: player.boardIndex,
      state: match.getPlayerState(accountKey),
      ...(res.exploded !== undefined ? { exploded: res.exploded } : {}),
    }, skip);
    emitMatchEnd(io, match);
    emitOpponentProgress(io, match, accountKey, { immediate: true });
    return;
  }

  if (res.boardAdvanced) {
    emitStateToPlayer(io, player, 'versus:board_advance', {
      roomId,
      boardIndex: res.boardIndex,
      boardsCleared: res.boardsCleared,
      rewards: res.rewards || null,
      state: match.getPlayerState(accountKey),
    }, skip);
    emitOpponentProgress(io, match, accountKey, { immediate: true });
    // The player now plays N: compute N+1 in a worker. Its view is sent when (and only when) a player
    // completes N, except to a local pilot, which holds its own next board in advance.
    prepareBoards(io, match, player, res.boardIndex + 1);
    return;
  }

  emitActionState(io, match, player, res, touched, skip);
  // Une mort qui ouvre le sursis est un changement d'état (alive, vies) : envoi immédiat.
  emitOpponentProgress(io, match, accountKey, { immediate: Boolean(res.overtimeStarted) });
  if (res.overtimeStarted) {
    for (const participant of match.players.values()) {
      const overtime = { roomId, ...match.getOvertimeFor(participant.accountKey) };
      // Aux clients locaux, `now` (heure du serveur) : leur décompte ne dépend pas de l'horloge de l'appareil.
      for (const sId of participant.socketIds) {
        io.to(sId).emit('versus:overtime_started',
          socketIdSupportsBoard(io, sId) ? { ...overtime, now: Date.now() } : overtime);
      }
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
    emitRoomPresence(io, r); // une salle coop quittée : le partenaire cesse d'émettre ses curseurs
  }
  socket.join(roomId);
  addMember(roomId, socket.id, { accountKey, role: res.player.role });
  room.lastActivity = Date.now();
  takePilot(io, match, res.player, socket);

  emitLobbyState(io, match);
  // Lobby full: the match can start at any moment, compute its first board in a worker meanwhile.
  if (!res.reconnected && match.status === 'waiting' && match.players.size === 2) match.prefetchBoard(0);

  if (res.reconnected && match.status === 'playing') {
    emitBoardState(io, match, res.player, 'versus:match_start', buildMatchStartPayload(match, res.player));
    if (match.startSyncDone) prepareBoards(io, match, res.player, res.player.boardIndex + 1);
    emitOpponentProgress(io, match, accountKey, { immediate: true });
  } else if (res.reconnected && match.status === 'finished') {
    emitToPlayer(io, res.player, 'versus:match_end', match.getMatchEndPayloadFor(accountKey));
  }

  // La salle est annoncée avant l'écriture ; la requête est émise dans le même tour (ordre gardé).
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
        emitOpponentProgress(io, match, player.accountKey, { immediate: true });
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

  // `ack` (optionnel) : { ok } une fois l'état à jour émis ; refusé (départ non synchronisé, case ouverte…) ou
  // sans effet : { ok: false, reason }, et le client annule alors sa marque optimiste.
  const onAction = (event, run) => {
    socket.on(event, guard(event, (payload, ack) => {
      const { roomId, ...rest } = payload || {};
      const mctx = getMemberContext(socket, roomId);
      if (!mctx) return reply(ack, false, 'NOT_FOUND');
      mctx.room.lastActivity = Date.now();
      const touched = []; // cases modifiées par l'action, pour le versus:delta
      const res = run(mctx.match, mctx.accountKey, rest, touched);
      dispatchActionResult(io, mctx.match, mctx.accountKey, res, touched);
      reply(ack, Boolean(res && res.ok), res && (res.reason || (res.ignored ? 'IGNORED' : undefined)));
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
      runTask: ctx.runTask,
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
    takePilot(io, match, match.players.get(hostKey), socket);

    // Le salon est annoncé avant l'écriture ; la requête est émise dans le même tour (ordre gardé).
    emitLobbyState(io, match);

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
    mctx.match.prefetchBoard(1);
  }));

  onAction('versus:start_ready', (match, key) => match.markFlashReady(key));
  onAction('versus:ms_click', (match, key, { x, y }, touched) => match.msClick(key, x, y, touched));
  onAction('versus:ms_flag', (match, key, { x, y, mark }, touched) => match.msFlag(key, x, y, mark, touched));
  onAction('versus:ms_scan', (match, key, { x, y }, touched) => match.msScan(key, x, y, touched));
  onAction('versus:hex_reveal', (match, key, { col, row }, touched) => match.hexReveal(key, col, row, touched));
  onAction('versus:hex_flag', (match, key, { col, row, mark }, touched) => match.hexFlag(key, col, row, mark, touched));
  onAction('versus:hex_hint', (match, key) => match.hexHint(key));

  // Mode local : lot d'actions numérotées du pilote (voir versus/localPlay.js).
  socket.on('versus:play', guard('versus:play', (payload, ack) => {
    const answer = (body) => { if (typeof ack === 'function') ack(body); };
    const { roomId } = payload || {};
    const mctx = getMemberContext(socket, roomId);
    if (!mctx) return answer({ error: 'NOT_FOUND' });
    const { match, player, accountKey } = mctx;
    mctx.room.lastActivity = Date.now();
    const result = playBatch(match, accountKey, socket.id, payload,
      (res, touched) => dispatchActionResult(io, match, accountKey, res, touched, socket.id));
    if (result.ok) emitLocalBoards(io, match, player);
    answer(result);
  }));

  // Un client « deltas » qui détecte un trou de révision (ou ne reconnaît plus l'état) redemande l'état complet.
  const allowResync = createIntervalGate(RESYNC_MIN_INTERVAL_MS, ctx.now || Date.now);
  socket.on('versus:resync', guard('versus:resync', ({ roomId } = {}) => {
    const mctx = getMemberContext(socket, roomId);
    if (!mctx || !allowResync()) return;
    const { match, player, accountKey } = mctx;
    if (match.status === 'playing') {
      const local = player.pilot === socket.id && match.startSyncDone ? localState(match, accountKey) : null;
      socket.emit('versus:state_update', {
        roomId,
        boardIndex: player.boardIndex,
        state: match.getPlayerState(accountKey),
        rev: player.rev,
        ...(local ? { local } : {}),
      });
    } else if (match.status === 'finished') {
      socket.emit('versus:match_end', match.getMatchEndPayloadFor(accountKey));
    }
  }));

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
    if (res.restarted) {
      emitMatchStart(io, mctx.match);
      mctx.match.prefetchBoard(1);
    } else {
      mctx.match.prefetchRematch();
    }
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
