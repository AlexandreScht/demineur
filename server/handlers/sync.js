const { randomUUID } = require('node:crypto');
const { eq, and } = require('drizzle-orm');
const { db } = require('../db');
const { users } = require('../db/schema');
const {
  rooms, createRoom, getRoom, deleteRoom, indexGame, getRoomByGameId, gameRoomsOf,
  addMember, removeMember, emitRoomPresence,
} = require('../rooms');
const { createGame, replay, ended, initPayload } = require('../engine/msJournal');
const { loadSnapshot } = require('../engine/compactBoard');
const { createHexGame, serializeHex, restoreHex, validSeed } = require('../engine/hexRoom');
const { engineVersion } = require('../engine/version');
const pool = require('../workers/pool');
const { registerHandoff, confirmAction, sendHexInit, releaseIfAlone } = require('./handoff');
const { initIdentity } = require('./minesweeper');
const { createWindowLimiter } = require('../rateLimit');
const { socketSupportsBoard } = require('../deltaSupport');
const coop = require('./coop');

// The client sends a batch every 250 ms; a backlog is drained one round trip at a time.
const SYNC_MAX_PER_SECOND = 20;
const PROBE_MS = 1500;
// Un lot Hexcells peut générer plusieurs niveaux.
const HEX_REPLAY_TIMEOUT_MS = 15000;
// Local games of one account kept by the server at once (tabs, devices). Beyond, the oldest games without
// a member are dropped; if all are in use, opening another one is refused.
const MAX_CLIENT_ROOMS_PER_ACCOUNT = 4;

const conflict = { conflict: 'writer' };
const validId = (id) => typeof id === 'string' && id.length > 0 && id.length <= 100;
const isHex = (room) => room.gameType === 'hexcells';
const hexOver = (game) => game.state === 'won' || game.state === 'lost';

// Open, restore, push and handoff of a game run one at a time: each step re-reads a state that no other
// step can change while it awaits (probe, replay, SQL).
const locks = new Map(); // gameId -> tail of the queue
function serialized(key, fn) {
  const run = (locks.get(key) ?? Promise.resolve()).then(fn);
  const tail = run.then(() => {}, () => {});
  locks.set(key, tail);
  tail.then(() => {
    if (locks.get(key) === tail) locks.delete(key);
  });
  return run;
}

// After a network switch the server still holds the previous socket until its ping
// timeout (up to 45 s). Only a tab that answers the probe keeps the game; a duplicated
// tab (same sessionStorage writer) is still refused.
async function hostAlive(io, room) {
  const host = io.sockets?.sockets?.get(room.hostId);
  if (!host?.connected) return false;
  try {
    return (await host.timeout(PROBE_MS).emitWithAck('sync:probe', { gameId: room.gameId })) === true;
  } catch {
    return false;
  }
}

async function updatePresence(room, ctx) {
  const { pseudo, tag } = room.owner;
  const g = room.game;
  const fields = (isHex(room) ? hexOver(g) : ended(g))
    ? { currentRoomId: null, gameMode: null, gameDifficulty: null, gameLevel: null }
    : { currentRoomId: room.id, gameMode: g.mode, gameDifficulty: room.difficulty || g.difficulty, gameLevel: g.level };
  try {
    await db
      .update(users)
      .set({ ...fields, lastActive: new Date() })
      .where(and(eq(users.pseudo, pseudo), eq(users.tag, tag)));
    ctx.notifyFriendsAboutMe(pseudo, tag);
  } catch (error) {
    console.error('DB Error (sync)', error);
  }
}

// Only the fields createGame reads are kept: the client's object is never retained as is.
function normalizeConfig(config) {
  const game = createGame(config);
  const normalized = {
    difficulty: game.difficulty,
    mode: game.mode,
    hp: game.initialHp,
    noGuess: game.noGuess,
    infiniteOptions: { ...game.infiniteOptions },
  };
  if (game.difficulty === 'custom') {
    Object.assign(normalized, {
      rows: game.rows,
      cols: game.cols,
      mines: game.initialMinesCount,
      scansAvailable: game.initialScans,
      allowLying: game.allowLying,
      lyingChance: game.lyingChance,
    });
  }
  return normalized;
}

// Même normalisation que le client : la graine et les réglages retenus reproduisent la partie.
function normalizeHexConfig(config) {
  if (!validSeed(config?.seed)) throw new Error('Configuration invalide');
  const game = createHexGame(config);
  return { mode: game.mode, settings: game.settings, infiniteOptions: game.infiniteOptions, seed: config.seed };
}

// Numéros d'un lot : les actions déjà appliquées sont ignorées, un trou fait redemander la suite.
function pending(state, actions, seq) {
  const batch = [];
  for (const action of actions) {
    if (!Number.isSafeInteger(action?.seq) || action.seq < 1) throw new Error('Séquence invalide');
    if (action.seq <= seq) continue;
    if (action.seq !== seq + 1) return { need: state.lastSeq + 1 };
    batch.push(action);
    seq++;
  }
  return { batch, seq };
}

// Comme `validate`, pour Hexcells : rejeu dans un worker, sans checkpoint.
async function validateHex(state, actions) {
  if (!Array.isArray(actions) || actions.length > 32) throw new Error('Lot invalide');
  const { batch, seq, need } = pending(state, actions, state.lastSeq);
  if (need) return { need };
  if (!batch.length) return { seq };
  let result;
  try {
    result = await pool.runTask('hex:replay',
      { config: state.config, state: serializeHex(state.game), actions: batch }, { timeoutMs: HEX_REPLAY_TIMEOUT_MS });
  } catch {
    return { retry: true }; // pool saturé ou échéance : le journal n'est pas en cause
  }
  if (result.invalid) throw new Error(result.invalid);
  const game = restoreHex(state.config, result.state);
  const restarts = batch.filter((action) => action.k === 'r').length;
  const changed = restarts > 0 || game.level !== state.game.level || hexOver(game);
  return { seq, game, restarts, changed };
}

// A checkpoint cannot claim more levels than the actions it stands for: each one advances by one at most.
function loadBase(config, base, fromLevel, fromSeq) {
  const game = loadSnapshot(createGame(config), base);
  if (game.level > fromLevel + (base.seq - fromSeq)) throw new Error('Checkpoint invalide');
  return game;
}

// Validates a batch privately against `state` ({ config, game, lastSeq }), which is left untouched. A rejected
// transition consumes neither HP nor a sequence number. Returns { need } on a gap, otherwise { seq } plus,
// when something changed, the new `game`, the number of restarts and whether the presence must be updated.
async function validate(state, actions, base) {
  if (!Array.isArray(actions) || actions.length > 32) throw new Error('Lot invalide');
  let seq = state.lastSeq;
  let game;
  let restarts = 0;
  const checkpoint = base && base.seq > seq;
  if (checkpoint) {
    game = loadBase(state.config, base, state.game.level, seq);
    seq = base.seq;
  }
  for (const action of actions) {
    if (!Number.isSafeInteger(action?.seq) || action.seq < 1) throw new Error('Séquence invalide');
    if (action.seq <= seq) continue;
    if (action.seq !== seq + 1) return { need: state.lastSeq + 1 };
    if (action.k === 'r') {
      game = createGame(state.config);
      restarts++;
    } else {
      game ??= Object.assign(createGame(state.config), structuredClone(state.game));
      await replay(game, action);
    }
    seq++;
  }
  if (!game) return { seq };
  const changed = checkpoint || restarts > 0 || game.level !== state.game.level || ended(game);
  return { seq, game, restarts, changed };
}

function commit(room, { seq, game, restarts = 0 }) {
  Object.assign(room, { game, lastSeq: seq, lastActivity: Date.now() });
  room.gameNo += restarts;
}

function registerSyncHandlers(io, socket, ctx) {
  const owns = (room, data) =>
    room.gameId === data.gameId &&
    room.writer === data.writer &&
    socket.userAccount &&
    room.hostKey === ctx.accKey(socket.userAccount.pseudo, socket.userAccount.tag);

  // This socket is the room's writer while the client holds authority.
  const writes = (room, data) =>
    owns(room, data) && room.authority === 'client' && room.hostId === socket.id && room.members.has(socket.id);

  const allow = createWindowLimiter(SYNC_MAX_PER_SECOND, 1000, ctx.now || Date.now);

  function listen(event, fn) {
    socket.on('sync:' + event, async (data, ack) => {
      if (typeof ack !== 'function') return;
      if (!allow()) return ack({ retry: true });
      try {
        const run = () => fn(data);
        ack(await (validId(data?.gameId) ? serialized(data.gameId, run) : run()));
      } catch {
        ack({ conflict: 'invalid' });
      }
    });
  }

  registerHandoff(io, socket, listen, owns);

  // One socket plays one local game: opening another releases its previous membership.
  function leaveOtherGames(keepId) {
    for (const id of [...socket.rooms]) {
      if (id === socket.id || id === keepId || !getRoom(id)?.gameId) continue;
      removeMember(id, socket.id);
      socket.leave(id);
      emitRoomPresence(io, id);
    }
  }

  // Frees a slot for a new local game of `hostKey`, dropping its oldest unused games first.
  function reserveSlot(hostKey) {
    const owned = gameRoomsOf(hostKey).filter((room) => room.authority === 'client');
    const idle = owned.filter((room) => room.members.size === 0).sort((a, b) => a.lastActivity - b.lastActivity);
    let count = owned.length;
    for (const room of idle) {
      if (count < MAX_CLIENT_ROOMS_PER_ACCOUNT) break;
      deleteRoom(room.id);
      count--;
    }
    return count < MAX_CLIENT_ROOMS_PER_ACCOUNT;
  }

  // Builds the state of a new room privately: nothing is published if the base or the journal is rejected.
  async function restoredState(event, { kind, config, base, log = [] }) {
    if (kind === 'hex') {
      // Le journal arrive ensuite par lots ; un instantané venu du client n'est jamais accepté.
      if (base) throw new Error('Checkpoint invalide');
      const normalized = normalizeHexConfig(config);
      return { state: { config: normalized, game: createHexGame(normalized), lastSeq: 0, gameNo: 1 } };
    }
    const normalized = normalizeConfig(config);
    const state = { config: normalized, game: createGame(normalized), lastSeq: 0, gameNo: 1 };
    if (event !== 'restore') return { state };
    if (base) {
      state.game = loadBase(normalized, base, 1, 0);
      state.lastSeq = base.seq;
    }
    if (!log.length) return { state };
    const result = await validate(state, log);
    if (result.need) return { state, need: result.need };
    if (result.game) {
      Object.assign(state, { game: result.game, lastSeq: result.seq });
      state.gameNo += result.restarts;
    }
    return { state };
  }

  for (const event of ['open', 'restore'])
    listen(event, async (data) => {
      const { gameId, writer, kind } = data;
      const owner = socket.userAccount;
      if (!owner || (kind !== 'ms' && kind !== 'hex') || !validId(gameId) || !validId(writer)) return conflict;
      // Autres règles que les nôtres (client ou serveur pas encore à jour) : la partie reste locale.
      if (kind === 'hex' && data.engine !== engineVersion()) return { conflict: 'version' };
      let room = getRoomByGameId(gameId);
      if (room && isHex(room) !== (kind === 'hex')) return conflict;
      if (room && !owns(room, data)) return conflict;
      if (room && room.hostId !== socket.id && room.members.has(room.hostId)) {
        const probed = room.hostId;
        if (await hostAlive(io, room)) return conflict;
        // Only the host that was probed can be evicted, and only for a socket still connected.
        if (socket.connected === false || getRoomByGameId(gameId) !== room || room.hostId !== probed || !owns(room, data))
          return conflict;
        removeMember(room.id, probed);
        io.sockets?.sockets?.get(probed)?.leave(room.id);
      }
      let need;
      const fresh = !room;
      if (fresh) {
        const restored = await restoredState(event, data);
        need = restored.need;
        if (socket.connected === false) return conflict;
        leaveOtherGames(null);
        const hostKey = ctx.accKey(owner.pseudo, owner.tag);
        if (!reserveSlot(hostKey)) return { conflict: 'limit' };
        // Salle recréée après un redémarrage : elle garde son code si possible, l'invité l'y retrouve.
        let id = event === 'restore' && kind === 'ms' && typeof data.roomId === 'string'
          && /^[0-9A-F]{6}$/.test(data.roomId) ? data.roomId : null;
        while (!id || rooms.has(id)) id = randomUUID().slice(0, 6).toUpperCase();
        room = createRoom({
          id, game: restored.state.game, hostKey, gameType: kind === 'hex' ? 'hexcells' : 'minesweeper',
        });
        if (kind === 'hex') room.difficulty = 'custom';
        Object.assign(room, {
          gameId,
          writer,
          config: restored.state.config,
          owner: { pseudo: owner.pseudo, tag: owner.tag },
          authority: 'client',
          lastSeq: restored.state.lastSeq,
          gameNo: restored.state.gameNo,
        });
        indexGame(room);
      } else {
        leaveOtherGames(room.id);
      }
      room.hostId = socket.id;
      addMember(room.id, socket.id, { accountKey: room.hostKey, role: 'P1' });
      socket.join(room.id);
      emitRoomPresence(io, room.id);
      // L'hôte se croit encore en coop : le retour en solo est parti vers sa connexion coupée. On le refait, état et
      // coups déjà appliqués compris (releaseIfAlone plus bas).
      if (data.coop === true && !fresh && room.coop && room.authority === 'client') room.authority = 'server';
      if (room.authority === 'server') {
        if (isHex(room)) sendHexInit(room, socket);
        else if (socketSupportsBoard(socket)) coop.sendState(room, socket, 'join');
        else socket.emit('init_game', { ...initPayload(room.game, 'P1'), ...initIdentity(room) });
        socket.emit('sync:authority', {
          roomId: room.id,
          authority: 'server',
          seq: room.lastSeq,
          resumed: true,
        });
        if (!isHex(room)) confirmAction(io, room, socket, {});
        releaseIfAlone(io, room); // partenaire parti pendant notre absence : retour en solo
      }
      if (fresh) void updatePresence(room, ctx); // la réponse n'attend pas la base (updatePresence gère ses erreurs)
      return { roomId: room.id, ackSeq: room.lastSeq, authority: room.authority, ...(need ? { need } : {}) };
    });

  listen('push', async (data) => {
    const room = getRoom(data.roomId);
    if (!room?.gameId || room.gameId !== data.gameId) return { restore: true };
    if (!writes(room, data)) return conflict;
    if (room.busy) return { need: room.lastSeq + 1 };
    room.busy = true;
    try {
      const startSeq = room.lastSeq;
      const result = isHex(room)
        ? await validateHex(room, data.actions)
        : await validate(room, data.actions, data.base);
      if (result.need || result.retry) return result;
      // Re-checked after the replay: the room may have changed hands meanwhile.
      if (!writes(room, data) || room.lastSeq !== startSeq || getRoom(room.id) !== room) return conflict;
      if (result.game) {
        commit(room, result);
        if (result.changed) void updatePresence(room, ctx);
      }
      return { ackSeq: room.lastSeq };
    } finally {
      room.busy = false;
    }
  });
}

module.exports = { registerSyncHandlers, MAX_CLIENT_ROOMS_PER_ACCOUNT };
