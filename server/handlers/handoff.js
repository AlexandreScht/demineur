const { getRoom } = require('../rooms');
const { stateHash } = require('../engine/stateHash');
const { createGame } = require('../engine/msJournal');
const { compactBoard, loadSnapshot, snapshot, publicState } = require('../engine/compactBoard');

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
      } else if (stateHash(room.game) !== data.hash) return { snapshot: true };
      room.authority = 'server';
      room.transfer.finish(true);
      socket.emit('sync:authority', { roomId: room.id, authority: 'server', seq: room.lastSeq });
      return { authority: 'server' };
    });
}

// Confirm even ignored moves. Only the original writer receives the reconciliation
// message. A new hidden layout leaves the server only after the room is solo again.
function confirmAction(io, room, socket, data, boundary = false) {
  if (room?.authority !== 'server' || !room.members.has(socket.id)) return;
  const game = room.game;
  const roomId = room.id;
  if (boundary && room.members.size === 1 && room.members.has(room.hostId)) {
    room.authority = 'client';
    game._nextLevelPromise = null;
    game.start = null;
    io.to(room.hostId).emit('sync:authority', {
      roomId,
      authority: 'client',
      seq: room.lastSeq,
      base: snapshot(game, room.lastSeq),
    });
    return;
  }
  if (!room.members.has(room.hostId)) return;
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

module.exports = { requestHandoff, registerHandoff, confirmAction, canPlay };
