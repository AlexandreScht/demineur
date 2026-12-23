const { getRoom, onMemberLeft } = require('../rooms');
const { stateHash } = require('../engine/stateHash');
const { createGame } = require('../engine/msJournal');
const { compactBoard, loadSnapshot, snapshot, publicState } = require('../engine/compactBoard');
const { buildHexInitPayload, hexHash } = require('../engine/hexRoom');
const { socketSupportsDeltas, socketSupportsBoard, socketIdSupportsBoard } = require('../deltaSupport');
const coop = require('./coop');

// Au-delà de la reconnexion d'un client (quelques secondes) et de ses essais (20 s).
const SOLO_GRACE_MS = 30000;

// Vue complète d'une partie Hexcells au joueur dont l'hôte local devient un invité du serveur.
function sendHexInit(room, socket) {
  const payload = buildHexInitPayload(room.id, room.game, 'P1');
  socket.emit('hex:init_game', socketSupportsDeltas(socket) ? { ...payload, rev: room.rev ?? 0 } : payload);
}

function requestHandoff(io, room) {
  if (!room.members.has(room.hostId)) return Promise.resolve(false);
  if (!room.transfer) {
    let finish;
    const promise = new Promise((resolve) => {
      finish = resolve;
    });
    const timer = setTimeout(() => room.transfer?.finish(false), 3000);
    room.transfer = {
      promise,
      finish(ok) {
        clearTimeout(timer);
        delete room.transfer;
        finish(ok);
      },
    };
    io.to(room.hostId).emit('sync:handoff_request', { roomId: room.id });
    return promise;
  }
  return room.transfer.promise;
}

function registerHandoff(io, socket, listen, owns) {
  onMemberLeft((room, socketId, dropped) => partnerGone(io, room, socketId, dropped));
  for (const event of ['handoff', 'snapshot'])
    listen(event, (data) => {
      const room = getRoom(data.roomId);
      if (
        !room?.transfer ||
        room.authority !== 'client' ||
        room.hostId !== socket.id ||
        !room.members.has(socket.id) ||
        !owns(room, data)
      )
        return { expired: true };
      if (room.busy || data.lastSeq !== room.lastSeq) return { need: room.lastSeq + 1 };
      const hex = room.gameType === 'hexcells';
      // Hexcells : pas de correction par instantané, le journal rejoué doit donner la même empreinte.
      if (hex && (event === 'snapshot' || hexHash(room.game) !== data.hash)) return { expired: true };
      if (event === 'snapshot') {
        const game = loadSnapshot(createGame(room.config), data);
        if (data.seq !== room.lastSeq || stateHash(game) !== data.hash) return { conflict: 'invalid' };
        // At the same sequence the journal already fixed the hidden layout: a snapshot may correct the
        // public state, never swap the mines or the level.
        const current = room.game;
        if (
          game.level !== current.level ||
          game.isGenerated !== current.isGenerated ||
          (current.isGenerated && compactBoard(game).mines !== compactBoard(current).mines)
        )
          return { conflict: 'invalid' };
        room.game = game;
      } else if (!hex && stateHash(room.game) !== data.hash) return { snapshot: true };
      room.authority = 'server';
      if (!hex) coop.reset(room);
      if (hex) sendHexInit(room, socket); // avant les diffusions à l'invité : la révision repart d'ici
      else if (socketSupportsBoard(socket)) coop.sendState(room, socket, 'join'); // avant sync:authority
      room.transfer.finish(true);
      socket.emit('sync:authority', { roomId: room.id, authority: 'server', seq: room.lastSeq });
      return { authority: 'server' };
    });
}

// Repasse la main à l'hôte avec l'état complet (plateau compris) : il continue en local, sur le même plateau.
function giveBack(io, room) {
  const { game } = room;
  room.authority = 'client';
  game._nextLevelPromise = null;
  if (socketIdSupportsBoard(io, room.hostId)) coop.settleSeq(room);
  io.to(room.hostId).emit('sync:authority', {
    roomId: room.id,
    authority: 'client',
    seq: room.lastSeq,
    base: snapshot(game, room.lastSeq),
  });
}

// Démineur : plus de partenaire, l'hôte d'une partie locale rejoue en solo, sans attendre la fin du plateau.
// Différé tant qu'un partenaire coupé peut revenir, ou qu'un niveau ou un plateau est en préparation.
function releaseIfAlone(io, room) {
  if (!room || room.soloTimer || room.authority !== 'server' || room.gameType !== 'minesweeper'
    || room.members.size !== 1 || !room.members.has(room.hostId) || room.game.pending
    // Un hôte d'un autre moteur garde la règle d'avant : retour aux seules frontières.
    || !socketIdSupportsBoard(io, room.hostId)) return;
  giveBack(io, room);
}

// Un partenaire quitte la salle. `dropped` : coupure, il a `SOLO_GRACE_MS` pour revenir sans quitter la coop.
function partnerGone(io, room, socketId, dropped) {
  if (!room.authority || socketId === room.hostId) return;
  clearTimeout(room.soloTimer);
  room.soloTimer = undefined;
  if (!dropped) return releaseIfAlone(io, room);
  room.soloTimer = setTimeout(() => {
    room.soloTimer = undefined;
    releaseIfAlone(io, room);
  }, SOLO_GRACE_MS);
  room.soloTimer.unref?.();
}

// Confirm even ignored moves. Only the original writer receives the reconciliation
// message. A new hidden layout leaves the server only after the room is solo again.
function confirmAction(io, room, socket, data, boundary = false) {
  if (room?.authority !== 'server' || !room.members.has(socket.id)) return;
  const game = room.game;
  const roomId = room.id;
  const replica = socketIdSupportsBoard(io, room.hostId); // l'hôte suit la partie par coop:*
  // Un invité coupé peut revenir : la coop l'attend (une réplique seulement, un autre hôte garde la règle d'avant).
  if (boundary && !(replica && room.soloTimer) && room.members.size === 1 && room.members.has(room.hostId)) {
    game.start = null;
    giveBack(io, room);
    return;
  }
  if (replica || !room.members.has(room.hostId)) return;
  const { marks, counters } = publicState(game);
  io.to(room.hostId).emit('sync:confirmed', {
    roomId,
    marks,
    counters,
    boundary,
    generated: game.isGenerated,
    ack: socket.id === room.hostId ? data.prediction : undefined,
  });
}

function canPlay(room, socket) {
  return !room?.authority || (room.authority === 'server' && room.members.has(socket.id));
}

module.exports = {
  sendHexInit, requestHandoff, registerHandoff, confirmAction, canPlay, releaseIfAlone, SOLO_GRACE_MS,
};
