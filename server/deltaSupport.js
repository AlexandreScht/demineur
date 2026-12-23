'use strict';
// Négociation des deltas (versus:delta, hex:delta) : un client récent l'annonce une fois pour toutes dans
// l'auth Socket.IO de sa connexion (`io(url, { auth: { deltas: 1 } })`, renvoyée à chaque reconnexion).
// Une socket sans cette annonce (ancien client, déploiements décalés) garde les états complets d'avant.
const { engineVersion } = require('./engine/version');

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

// Mode local (Versus joué chez le client) : le client annonce la version de son moteur (`auth.board`), le serveur
// n'accepte que la sienne. Choisi à la connexion, gardé jusqu'à la suivante. Un écart durable se voit au journal.
const mismatched = new WeakSet();

function socketSupportsBoard(socket) {
  const board = socket?.handshake?.auth?.board;
  if (board === undefined) return false;
  if (board === engineVersion()) return true;
  if (!mismatched.has(socket)) {
    mismatched.add(socket);
    console.warn(`[board] moteur client ${String(board).slice(0, 32)} ≠ serveur ${engineVersion()} : protocole actuel`);
  }
  return false;
}

function socketIdSupportsBoard(io, socketId) {
  return socketSupportsBoard(io?.sockets?.sockets?.get?.(socketId));
}

// Sockets d'une salle qui suivent la coop par `coop:*` (même moteur), et les autres.
function partitionBoardSockets(io, roomId) {
  const board = [];
  const other = [];
  for (const id of io?.sockets?.adapter?.rooms?.get?.(roomId) ?? []) {
    (socketIdSupportsBoard(io, id) ? board : other).push(id);
  }
  return { board, other };
}

module.exports = {
  DELTAS_PROTOCOL, socketSupportsDeltas, socketIdSupportsDeltas, partitionRoomSockets,
  socketSupportsBoard, socketIdSupportsBoard, partitionBoardSockets,
};
