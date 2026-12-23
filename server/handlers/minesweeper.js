const { v4: uuidv4 } = require('uuid');
const MinesweeperGame = require('../gameLogic');
const { db } = require('../db');
const { users } = require('../db/schema');
const { eq, and } = require('drizzle-orm');
const {
  normalizeMode, createRoom, getLiveRoom, addMember, removeMember, emitRoomPresence, dropStaleSubscribers,
} = require('../rooms');
const { toCellView, toGridView } = require('../views');
const { applyMsAction, completeLevel, precomputeNextLevel } = require('../engine/msRoom');
const { applyOp } = require('../engine/coopOps');
const { ended } = require('../engine/msJournal');
const { runTask } = require('../workers/pool');
const { randomSeed } = require('../rng');
const {
  requestHandoff, confirmAction, canPlay, releaseIfAlone,
} = require('./handoff');
const { createIntervalGate } = require('../rateLimit');
const { reply } = require('../ack');
const { socketSupportsBoard, socketIdSupportsBoard } = require('../deltaSupport');
const coop = require('./coop');

const CURSOR_MIN_INTERVAL_MS = 25;
// Même plafond que createGame (engine/msJournal.js) : une grille custom plus grande n'est jamais allouée.
const MAX_CUSTOM_DIM = 50;

// Charge non fiable : `null` ou un scalaire ne doit jamais être déstructuré.
const asObject = value => (value && typeof value === 'object' ? value : {});

// Salle Démineur coop (ou solo local-first) : une salle Hexcells ou Versus n'accepte pas ces actions.
function getMsRoom(roomId) {
  const room = getLiveRoom(roomId);
  return room && room.game && room.gameType === 'minesweeper' && room.kind !== 'versus' ? room : null;
}

const validCell = (game, x, y) => Number.isInteger(x) && Number.isInteger(y) && game.isValid(x, y);

// Identité de la partie jointe à init_game : le client remet à zéro son état de fin et son chrono quand elle
// change (restart par le partenaire, autre salle) et retrouve une victoire manquée pendant une coupure.
function initIdentity(room) {
  const game = room.game;
  return { roomId: room.id, gameId: room.gameNo ?? 0, won: game.hp > 0 && ended(game) };
}


function generateBoard(payload) {
  return runTask('ms:generate', { ...payload, seed: randomSeed() });
}

function generateNextLevel(game, lastRow) {
  game.initializeNextLevel(lastRow);
}

// Precompute the next infinite level in a worker; never rejects.
function scheduleNextLevelPrecompute(payload) {
  return runTask('ms:nextLevel', { ...payload, seed: randomSeed() }).catch(() => null);
}

const CLEARED_ROOM_FIELDS = { currentRoomId: null, gameMode: null, gameDifficulty: null, gameLevel: null };

const buildInitPayload = (room, role) => {
  const game = room.game;
  const payload = {
    ...initIdentity(room),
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

// Init d'une socket : état complet de la coop pour un client récent, grille d'avant pour les autres.
function sendInit(room, socket, role) {
  if (socketSupportsBoard(socket)) coop.sendState(room, socket, 'join');
  else socket.emit('init_game', buildInitPayload(room, role));
}

async function clearRoomAccounts(ctx, roomId, label, patch = CLEARED_ROOM_FIELDS) {
  try {
    const affected = await db.select().from(users).where(eq(users.currentRoomId, roomId));
    await db.update(users).set(patch).where(eq(users.currentRoomId, roomId));
    for (const u of affected) ctx.notifyFriendsAboutMe(u.pseudo, u.tag);
  } catch (e) {
    console.error(`DB Error (${label}):`, e);
  }
}

// « Rejouer », d'un ancien (restart_game) comme d'un récent (coop:play `r`). Rend la mise à jour SQL.
function restartRoom(io, room, socket, ctx) {
  const roomId = room.id;
  const oldGame = room.game;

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
    const preset = ctx.getDifficultyPreset(safeDiff);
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
  room.gameNo = (room.gameNo ?? 0) + 1;
  room.lastActivity = Date.now();

  // Remplacement du jeu, retour éventuel au solo et init sans attente intermédiaire : un clic arrivé pendant
  // l'écriture SQL ne peut ni précéder l'init ni générer un plateau que le transfert ne saurait recharger.
  coop.newBoard(room);
  coop.broadcastState(io, room, 'restart'); // avant le retour en solo : la réplique connaît la nouvelle partie
  confirmAction(io, room, socket, {}, true);
  // A11: send each member their own role
  if (room.members.size > 0) {
    for (const [socketId, member] of room.members) {
      if (!socketIdSupportsBoard(io, socketId)) io.to(socketId).emit('init_game', buildInitPayload(room, member.role));
    }
  } else {
    io.to(roomId).emit('init_game', buildInitPayload(room));
  }

  return clearRoomAccounts(ctx, roomId, 'restart_game', {
    gameMode: safeMode, gameDifficulty: safeDiff, gameLevel: 1, lastActive: new Date(),
  });
}

// Action d'un client récent : même règle que dans sa réplique (engine/coopOps.js), puis annonce aux deux
// protocoles. Tout se joue avant le premier `await` (niveau suivant, base).
async function actRoom(io, room, socket, op, ctx) {
  const game = room.game;
  const result = applyOp(game, op);
  if (!result.effect) return;
  const roomId = room.id;
  const infinite = game.mode !== 'classic';
  const cells = () => result.cells.map((cell) => toCellView(cell));

  if (op.k === 'g') {
    room.coop.l = `${op.by}:${op.n}`;
    game.pending = false; // la génération demandée par un ancien est périmée
    precomputeNextLevel(game, scheduleNextLevelPrecompute);
    coop.count(room);
    coop.broadcastState(io, room, 'generated');
    coop.emitLegacy(io, roomId, 'update_mines', { mines: game.minesCount });
    coop.emitLegacy(io, roomId, 'update_grid', cells());
  } else {
    coop.broadcastOp(io, room, op, op.by);
    if (result.hitMine) {
      coop.emitLegacy(io, roomId, 'explosion', { x: op.x, y: op.y, hp: game.hp });
      if (result.over) {
        const mines = game.grid.flat().filter((cell) => cell.isMine).map((cell) => toCellView(cell, { reveal: true }));
        coop.emitLegacy(io, roomId, 'game_over', { mines });
      }
    } else {
      coop.emitLegacy(io, roomId, 'update_grid', cells());
      if (op.k === 's') coop.emitLegacy(io, roomId, 'update_scans', { scansAvailable: game.scansAvailable });
    }
  }

  if (result.cleared && !infinite) coop.emitLegacy(io, roomId, 'game_win');
  if (!result.cleared || !infinite) {
    confirmAction(io, room, socket, {});
    if (result.cleared) await clearRoomAccounts(ctx, roomId, 'game_win');
    else if (result.over) await clearRoomAccounts(ctx, roomId, 'game_over');
    return;
  }
  let accounts;
  await completeLevel(game, { generateNextLevel, isCurrent: () => room.game === game },
    () => precomputeNextLevel(game, scheduleNextLevelPrecompute),
    (payload) => {
      coop.emitLegacy(io, roomId, 'level_complete', payload);
      coop.newBoard(room);
      coop.broadcastState(io, room, 'level', { rewards: payload.rewards });
      confirmAction(io, room, socket, {}, true);
      accounts = clearRoomAccounts(ctx, roomId, 'level_complete', { gameLevel: payload.level, lastActive: new Date() });
    });
  releaseIfAlone(io, room); // partenaire parti pendant la préparation du niveau
  await accounts;
}

coop.define({ canPlay, act: actRoom, restart: restartRoom });

// Une action sans effet (case déjà ouverte, drapeau…) n'émet au mieux qu'un update_grid vide.
const hadEffect = events => events.some(({ name, payload }) => name !== 'update_grid' || payload.length > 0);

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

  coop.registerCoop(io, socket, ctx);

  socket.on('create_room', async (raw) => {
    const data = asObject(raw);
    const { mode, difficulty, hp, pseudo, tag, infiniteOptions, infinite } = data;
    const noGuess = data.noGuess === undefined ? true : !!data.noGuess;
    const custom = asObject(data.custom);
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
      const dim = v => (Number.isInteger(v) && v >= 2 && v <= MAX_CUSTOM_DIM ? v : 16);
      dRows = dim(rows);
      dCols = dim(cols);
      dMines = Math.min(Number.isInteger(mines) && mines >= 1 ? mines : 50, dRows * dCols - 1);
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
    const room = createRoom({ id: roomId, gameType: 'minesweeper', kind: 'coop', hostKey, game });
    room.gameNo = 1;
    addMember(roomId, socket.id, { accountKey: hostKey, role: 'P1' });

    socket.join(roomId);
    emitRoomPresence(io, roomId);
    socket.emit('room_created', roomId);
    sendInit(room, socket, 'P1');

    // La réponse part avant l'écriture ; la requête est émise dans le même tour (connexion unique, ordre gardé).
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
      notifyFriendsAboutMe(identity.pseudo, identity.tag);
    }
  });

  socket.on('join_room', async (a, b, c) => {
    const { roomId, pseudo, tag } = parseRoomArgs(a, b, c);
    const room = getMsRoom(roomId);
    if (!room) {
      return socket.emit('error', 'Room not found');
    }
    if (room.authority === 'client') {
      if (!await requestHandoff(io, room) || getLiveRoom(roomId) !== room) {
        return socket.emit('error', 'Hôte injoignable');
      }
      if (socket.disconnected) return releaseIfAlone(io, room); // sinon l'hôte resterait seul en coop
      if (!room.game._nextLevelPromise) precomputeNextLevel(room.game, scheduleNextLevelPrecompute);
    }
    const game = room.game;
    const identity = resolveIdentity(pseudo, tag);

    // Leave any other game rooms this socket might still be subscribed to
    for (const r of socket.rooms) {
      if (r !== socket.id && r !== roomId) {
        removeMember(r, socket.id);
        socket.leave(r);
        emitRoomPresence(io, r);
      }
    }
    socket.join(roomId);

    const accountKey = identity ? accKey(identity.pseudo, identity.tag) : `anon:${socket.id}`;
    const member = addMember(roomId, socket.id, { accountKey });
    const role = (member && member.role) || 'P2';
    dropStaleSubscribers(io, room);
    emitRoomPresence(io, roomId);
    // Init avant l'attente SQL : sinon les mises à jour diffusées entre-temps arriveraient avant la grille.
    sendInit(room, socket, role);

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

    if (identity) notifyFriendsAboutMe(identity.pseudo, identity.tag);
  });

  socket.on('leave_room', async (a, b, c) => {
    const { roomId, pseudo, tag } = parseRoomArgs(a, b, c);
    if (roomId) {
      removeMember(roomId, socket.id);
      socket.leave(roomId);
      emitRoomPresence(io, roomId);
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

  // Les clients émettent au plus toutes les 30 ms : on n'écarte que les rafales plus rapprochées.
  const allowCursorMove = createIntervalGate(CURSOR_MIN_INTERVAL_MS, ctx.now || Date.now);

  socket.on('cursor_move', (raw) => {
    const { x, y, roomId, role } = asObject(raw);
    if (typeof roomId !== 'string' || !allowCursorMove()) return;
    const room = getLiveRoom(roomId);
    socket.to(roomId).emit('partner_cursor', {
      id: socket.id,
      x, y,
      role: role || room?.members.get(socket.id)?.role || 'P1',
    });
  });

  socket.on('cursor_leave', (raw) => {
    const { roomId } = asObject(raw);
    if (typeof roomId !== 'string') return;
    socket.to(roomId).emit('partner_leave', { id: socket.id });
  });

  function applyRoomAction(type, { x, y, roomId, mark }, onEvent) {
    const room = getMsRoom(roomId);
    const game = room?.game;
    return applyMsAction(game, { type, x, y, mark, to: roomId, by: socket.id }, {
      generate: generateBoard,
      generateNextLevel,
      scheduleNextLevelPrecompute,
      rng: Math.random,
      isCurrent: () => room.game === game,
      onEvent,
    });
  }

  const broadcast = ({ name, payload, to }) => {
    if (payload === undefined) coop.emitLegacy(io, to, name);
    else coop.emitLegacy(io, to, name, payload);
  };

  // Action d'un ancien qui a changé la partie : les clients récents la rejouent sur leur réplique.
  const announce = (room, type, x, y) => coop.broadcastOp(io, room,
    { k: type === 'flag_cell' ? 'f' : type === 'scan_cell' ? 's' : 'c', x, y,
      mark: type === 'flag_cell' ? room.game.grid[y][x].flag : undefined }, socket.id);

  // `ack` (optionnel) : { ok } une fois l'état à jour émis ; refusé ou sans effet : { ok: false, reason }.
  for (const type of ['flag_cell', 'scan_cell']) {
    socket.on(type, (raw, ack) => {
      const data = asObject(raw);
      const room = getMsRoom(data.roomId);
      if (!canPlay(room, socket)) return reply(ack, false, 'FORBIDDEN');
      if (room && !validCell(room.game, data.x, data.y)) return reply(ack, false, 'INVALID');
      const mark = () => room?.game.grid[data.y][data.x].flag;
      const before = mark();
      const { events } = applyRoomAction(type, data, broadcast);
      if (events.length && (type === 'scan_cell' ? hadEffect(events) : mark() !== before)) {
        announce(room, type, data.x, data.y);
      }
      confirmAction(io, room, socket, data);
      reply(ack, hadEffect(events), room ? 'IGNORED' : 'NOT_FOUND');
    });
  }

  socket.on('click_cell', async (raw, ack) => {
    const data = asObject(raw);
    const room = getMsRoom(data.roomId);
    if (!canPlay(room, socket)) return reply(ack, false, 'FORBIDDEN');
    if (room && !validCell(room.game, data.x, data.y)) return reply(ack, false, 'INVALID');
    const game = room?.game;
    // Plateau généré par ce clic : les clients récents reçoivent l'état complet, pas l'action.
    const first = game && !game.isGenerated;
    const board = room && coop.coopOf(room).b;
    let boundary = false;
    let accountUpdate;
    const { events } = await applyRoomAction('click_cell', data, event => {
      broadcast(event);
      const { name, payload, to } = event;
      if (!first && (name === 'explosion' || (name === 'update_grid' && payload.length))) {
        announce(room, 'click_cell', data.x, data.y);
      }
      if (name === 'level_complete') {
        boundary = true;
        coop.newBoard(room);
        coop.broadcastState(io, room, 'level', { rewards: payload.rewards });
        accountUpdate = clearRoomAccounts(ctx, to, name, { gameLevel: payload.level, lastActive: new Date() });
      } else if (name === 'game_win' || name === 'game_over') {
        accountUpdate = clearRoomAccounts(ctx, to, name);
      }
    });
    // `l` encore vide : ni niveau passé, ni plateau d'un client récent arrivé avant celui du serveur.
    if (first && room.game === game && game.isGenerated && room.coop.b === board && room.coop.l === null) {
      coop.count(room);
      coop.broadcastState(io, room, 'generated');
    }
    if (room?.game === game) {
      confirmAction(io, room, socket, data, boundary);
      releaseIfAlone(io, room); // partenaire parti pendant la génération ou le niveau suivant
    }
    reply(ack, hadEffect(events), room ? 'IGNORED' : 'NOT_FOUND');
    if (accountUpdate) await accountUpdate;
  });

  socket.on('restart_game', async (raw) => {
    const { roomId } = asObject(raw);
    const room = getMsRoom(roomId);
    if (!room || !canPlay(room, socket)) return;
    await restartRoom(io, room, socket, ctx);
  });
}

module.exports = { registerMinesweeperHandlers, initIdentity };
