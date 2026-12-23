'use strict';
// Coop local-first (sockets au même moteur, voir deltaSupport) : chaque client affiche sa réplique et ses coups en
// attente ; le serveur les ordonne, les applique une fois (`seen`) et diffuse les actions qui ont eu un effet
// (`coop:op`) ou l'état complet (`coop:state`). Les sockets anciennes gardent les événements d'avant ; les actions
// des deux protocoles se voient. Démineur seulement. Les règles viennent de handlers/minesweeper.js (`define`) :
// ce module n'importe pas handoff.js, qui l'importe.
const { randomInt } = require('node:crypto');
const { getLiveRoom } = require('../rooms');
const { extractGameConfig } = require('../engine/msRoom');
const { packMs, packCounters } = require('../engine/boardWire');
const { socketSupportsBoard, partitionBoardSockets } = require('../deltaSupport');
const { createIntervalGate } = require('../rateLimit');

const MAX_ACTIONS = 64;
const MAX_CID = 64;
const MAX_SEEN = 16;
const RESYNC_MIN_INTERVAL_MS = 1000;
const KINDS = ['c', 'f', 's', 'g', 'r'];

let hooks; // { canPlay, act, restart }

const asObject = (value) => (value && typeof value === 'object' ? value : {});
const logError = (error) => console.warn('[coop] action refusée :', error.message);

// `b` : numéro de plateau, tiré au départ (une action d'avant un redémarrage du serveur n'est jamais reprise) ;
// `l` : disposition des mines vue par les clients ; `rev` : révision ; `acts` : actions confirmées pas encore
// comptées dans room.lastSeq ; `seen` : dernier numéro appliqué par client.
function coopOf(room) {
  room.coop ??= { b: randomInt(1, 2 ** 30), l: null, rev: 0, acts: 0, seen: new Map() };
  if (room.coop.l === null && room.game.isGenerated) room.coop.l = 's' + room.coop.b;
  return room.coop;
}

// Numéro de séquence de la base que l'hôte enregistre (reprise après redémarrage du serveur).
const seqOf = (room) => (room.lastSeq ?? 0) + coopOf(room).acts;

function count(room) {
  const coop = coopOf(room);
  coop.rev += 1;
  coop.acts += 1;
}

function stateFor(room, socketId, reason, extra) {
  const { game } = room;
  const coop = coopOf(room);
  return {
    roomId: room.id,
    b: coop.b,
    l: coop.l,
    rev: coop.rev,
    seq: seqOf(room),
    seen: Object.fromEntries(coop.seen),
    reason,
    role: room.members.get(socketId)?.role ?? 'P2',
    meta: { config: extractGameConfig(game), start: game.start ?? null, gameId: room.gameNo ?? 0 },
    wire: packMs(game),
    counters: packCounters(game),
    ...extra,
  };
}

const sendState = (room, socket, reason) => socket.emit('coop:state', stateFor(room, socket.id, reason));

function broadcastState(io, room, reason, extra) {
  for (const id of partitionBoardSockets(io, room.id).board) {
    io.to(id).emit('coop:state', stateFor(room, id, reason, extra));
  }
}

// Événement de l'ancien protocole : sans socket de la coop dans la salle, la diffusion d'origine.
function emitLegacy(io, roomId, event, ...args) {
  const { board, other } = partitionBoardSockets(io, roomId);
  if (!board.length) io.to(roomId).emit(event, ...args);
  else if (other.length) io.to(other).emit(event, ...args);
}

// Action qui a eu un effet : numérotée et annoncée aux sockets de la coop.
function broadcastOp(io, room, { k, x, y, mark, n = null }, by) {
  count(room);
  const { board } = partitionBoardSockets(io, room.id);
  if (!board.length) return; // jamais io.to([]) : ce serait toutes les sockets
  const { b, rev } = room.coop;
  io.to(board).emit('coop:op', { roomId: room.id, b, rev, seq: seqOf(room), by, n, k, x, y, mark });
}

// Nouveau plateau (rejouer, niveau suivant) : les actions encore en route pour l'ancien sont ignorées.
function newBoard(room) {
  const coop = coopOf(room);
  coop.b += 1;
  coop.l = null;
  coop.rev += 1;
  coopOf(room);
}

// La salle repasse au serveur (transfert de l'hôte) : ce qu'il a joué en local ne passe pas par `seen`.
function reset(room) {
  newBoard(room);
  room.coop.acts = 0;
  room.coop.seen.clear();
}

// Retour en solo de l'hôte : les actions de la coop entrent dans la séquence de sa sauvegarde.
function settleSeq(room) {
  if (!room.coop) return;
  room.lastSeq = seqOf(room);
  room.coop.acts = 0;
}

function remember(seen, cid, n) {
  seen.delete(cid);
  seen.set(cid, n);
  if (seen.size > MAX_SEEN) seen.delete(seen.keys().next().value);
}

const playableRoom = (socket, roomId) => {
  const room = getLiveRoom(roomId);
  return room?.game && room.gameType === 'minesweeper' && socketSupportsBoard(socket) && room.members.has(socket.id)
    && hooks.canPlay(room, socket) ? room : null;
};

async function play(io, socket, ctx, data, ack) {
  const room = playableRoom(socket, data.roomId);
  if (!room) return ack({ error: 'FORBIDDEN' });
  const { cid, actions } = data;
  if (typeof cid !== 'string' || !cid || cid.length > MAX_CID || !Array.isArray(actions)
    || actions.length > MAX_ACTIONS) return ack({ error: 'INVALID' });
  const coop = coopOf(room);
  const followUps = [];
  let need;
  for (const op of actions) {
    if (!Number.isSafeInteger(op?.n) || op.n < 1) break;
    if (!hooks.canPlay(room, socket)) break; // un coup du lot a rendu la main à l'hôte
    const last = coop.seen.get(cid);
    if (last !== undefined && op.n <= last) continue;
    if (last !== undefined && op.n !== last + 1) {
      need = last + 1;
      break;
    }
    remember(coop.seen, cid, op.n);
    if (op.b !== coop.b || !KINDS.includes(op.k)) continue;
    // Clic, scan ou aide sur une disposition que le joueur n'a pas vue : ignoré. Les marques passent toujours.
    if ((op.k === 'c' || op.k === 's') && op.l !== coopOf(room).l) continue;
    try {
      const task = op.k === 'r' ? hooks.restart(io, room, socket, ctx)
        : hooks.act(io, room, socket, { ...op, by: cid }, ctx);
      if (task) followUps.push(task.catch(logError));
    } catch (error) {
      logError(error);
    }
  }
  room.lastActivity = Date.now();
  ack(need ? { need } : { n: coop.seen.get(cid) ?? 0, rev: coop.rev });
  await Promise.all(followUps);
}

function registerCoop(io, socket, ctx = {}) {
  const allowResync = createIntervalGate(RESYNC_MIN_INTERVAL_MS, ctx.now || Date.now);
  socket.on('coop:play', (data, ack) => play(io, socket, ctx, asObject(data), typeof ack === 'function' ? ack : () => {}));
  socket.on('coop:resync', (data) => {
    const room = playableRoom(socket, asObject(data).roomId);
    if (room && allowResync()) sendState(room, socket, 'resync');
  });
}

const define = (value) => { hooks = value; };

module.exports = {
  define, registerCoop, coopOf, count, sendState, broadcastState, broadcastOp, emitLegacy, newBoard, reset, settleSeq,
};
