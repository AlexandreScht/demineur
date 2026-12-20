'use strict';
// Négociation des deltas (versus:delta, hex:delta) : un client récent l'annonce une fois pour toutes dans
// l'auth Socket.IO de sa connexion (`io(url, { auth: { deltas: 1 } })`, renvoyée à chaque reconnexion).
// Une socket sans cette annonce (ancien client, déploiements décalés) garde les états complets d'avant.
const DELTAS_PROTOCOL = 1;

function socketSupportsDeltas(socket) {
  return socket?.handshake?.auth?.deltas === DELTAS_PROTOCOL;
}

function socketIdSupportsDeltas(io, socketId) {
  return socketSupportsDeltas(io?.sockets?.sockets?.get?.(socketId));
}

// Sépare les sockets présentes dans une salle Socket.IO selon leur prise en charge des deltas.
function partitionRoomSockets(io, roomId) {
  const ids = io?.sockets?.adapter?.rooms?.get?.(roomId);
  const capable = [];
  const legacy = [];
  if (ids) for (const id of ids) (socketIdSupportsDeltas(io, id) ? capable : legacy).push(id);
  return { capable, legacy };
}

module.exports = {
  DELTAS_PROTOCOL, socketSupportsDeltas, socketIdSupportsDeltas, partitionRoomSockets,
};
