const rooms = new Map();
// Salles local-first (handlers/sync.js) par identifiant de partie client : évite de parcourir toutes les salles.
const gameRooms = new Map(); // gameId -> room

// Une salle dont le dernier membre est parti reste en mémoire ce délai : elle sert à la
// reprise de session (fetch_accounts_info ne propose une partie que si la salle est vivante)
// et à la reconnexion. Passé ce délai sans retour, elle est supprimée.
const EMPTY_ROOM_GRACE_MS = 24 * 60 * 60 * 1000;
const emptyRoomTimers = new Map(); // roomId -> timer

function normalizeMode(mode) {
  return mode === 'hardcore' || mode === 'infinite' ? 'infinite' : 'classic';
}

function isInfiniteMode(mode) {
  return normalizeMode(mode) === 'infinite';
}

function cancelEmptyRoomCleanup(roomId) {
  const timer = emptyRoomTimers.get(roomId);
  if (!timer) return;
  clearTimeout(timer);
  emptyRoomTimers.delete(roomId);
}

function scheduleEmptyRoomCleanup(room) {
  cancelEmptyRoomCleanup(room.id);
  const timer = setTimeout(() => {
    emptyRoomTimers.delete(room.id);
    if (rooms.get(room.id) !== room || room.members.size > 0) return;
    if (room.versus && typeof room.versus.cleanup === 'function') room.versus.cleanup();
    forgetGame(room);
    rooms.delete(room.id);
  }, EMPTY_ROOM_GRACE_MS);
  if (timer.unref) timer.unref();
  emptyRoomTimers.set(room.id, timer);
}

function createRoom({
  id,
  gameType = 'minesweeper',
  kind = 'coop',
  hostKey = null,
  game = null,
  versus = null,
}) {
  const now = Date.now();
  const room = {
    id,
    gameType,
    kind,
    hostKey,
    members: new Map(),
    game,
    versus,
    createdAt: now,
    lastActivity: now,
  };
  cancelEmptyRoomCleanup(id);
  rooms.set(id, room);
  return room;
}

function getRoom(roomId) {
  if (!roomId) return null;
  return rooms.get(roomId) || null;
}

function getLiveRoom(roomId) {
  const room = rooms.get(roomId);
  if (room && (room.game != null || room.versus != null)) return room;
  return null;
}

function deleteRoom(roomId) {
  cancelEmptyRoomCleanup(roomId);
  forgetGame(rooms.get(roomId));
  return rooms.delete(roomId);
}

function indexGame(room) {
  gameRooms.set(room.gameId, room);
}

function forgetGame(room) {
  if (room?.gameId && gameRooms.get(room.gameId) === room) gameRooms.delete(room.gameId);
}

// Une entrée dont la salle n'est plus dans `rooms` (supprimée sans passer par deleteRoom) est ignorée.
function getRoomByGameId(gameId) {
  const room = gameRooms.get(gameId);
  if (room && rooms.get(room.id) === room && room.gameId === gameId) return room;
  if (room) gameRooms.delete(gameId);
  return null;
}

function gameRoomsOf(hostKey) {
  return [...gameRooms.values()].filter((room) => room.hostKey === hostKey && rooms.get(room.id) === room);
}

function hasRole(room, role) {
  for (const member of room.members.values()) if (member.role === role) return true;
  return false;
}

// Retire les autres membres de la salle portant la même clé de compte et renvoie le rôle du premier.
// Un accountKey nul ou anonyme (`anon:<socketId>`, propre à une socket) ne désigne personne d'autre.
function takeOverGhostMembers(room, socketId, accountKey) {
  if (!accountKey || accountKey.startsWith('anon:')) return null;
  let ghostRole = null;
  for (const [id, member] of room.members) {
    if (id === socketId || member.accountKey !== accountKey) continue;
    if (ghostRole === null) ghostRole = member.role;
    room.members.delete(id);
  }
  return ghostRole;
}

function addMember(roomId, socketId, { accountKey = null, role = null } = {}) {
  const room = getRoom(roomId);
  if (!room) return null;

  const existingMember = room.members.get(socketId);
  const defaultRole = room.members.size === 0 ? 'P1' : 'P2';
  let assignedRole = role ?? (existingMember ? existingMember.role : defaultRole);
  if (role == null && !existingMember) {
    // Réadhésion après une coupure : l'ancienne socket est encore membre (fantôme) tant que le
    // serveur n'a pas détecté sa déconnexion. Le joueur garde son rôle et le fantôme disparaît.
    const ghostRole = takeOverGhostMembers(room, socketId, accountKey);
    if (ghostRole) assignedRole = ghostRole;
    // Coupure déjà détectée (plus de fantôme) : l'hôte reprend P1 si personne d'autre ne l'a pris,
    // au lieu de devenir P2 à côté d'un partenaire resté dans la salle.
    else if (accountKey && accountKey === room.hostKey && !hasRole(room, 'P1')) assignedRole = 'P1';
  }
  const member = { accountKey, role: assignedRole, joinedAt: Date.now() };
  room.members.set(socketId, member);
  room.lastActivity = Date.now();
  cancelEmptyRoomCleanup(roomId);
  return member;
}

// Prévenu de chaque départ d'une salle ; `dropped` : coupure plutôt que départ volontaire (handlers/handoff.js).
let memberLeft = () => {};
const onMemberLeft = (listener) => { memberLeft = listener; };

function removeMember(roomId, socketId) {
  const room = getRoom(roomId);
  if (!room) return false;

  const removed = room.members.delete(socketId);
  room.lastActivity = Date.now();
  if (removed && room.members.size === 0) scheduleEmptyRoomCleanup(room);
  if (removed) memberLeft(room, socketId, false);
  return removed;
}

function removeSocketFromAllRooms(socketId) {
  const affectedRoomIds = [];
  for (const [roomId, room] of rooms) {
    if (room.members.delete(socketId)) {
      room.lastActivity = Date.now();
      if (room.members.size === 0) scheduleEmptyRoomCleanup(room);
      affectedRoomIds.push(roomId);
      memberLeft(room, socketId, true);
    }
  }
  return affectedRoomIds;
}

// Annonce à la salle (coop ou Hexcells) combien de membres y sont : les clients n'émettent leurs
// curseurs que s'il y a quelqu'un d'autre. Le Versus n'a pas de curseurs partagés.
function emitRoomPresence(io, roomId) {
  const room = rooms.get(roomId);
  if (!room || room.kind === 'versus') return;
  io.to(roomId).emit('room_presence', { roomId, count: room.members.size });
}

// Retire de la salle Socket.IO les sockets qui n'en sont plus membres (fantôme évincé par une réadhésion, hôte
// local remplacé) : elles ne joueraient plus mais continueraient de recevoir les événements de la salle.
function dropStaleSubscribers(io, room) {
  const subscribed = io.sockets?.adapter?.rooms?.get(room.id);
  if (!subscribed) return;
  for (const id of [...subscribed]) {
    if (!room.members.has(id)) io.sockets.sockets?.get(id)?.leave(room.id);
  }
}

// Retire une socket de toutes ses salles (déconnexion) et met à jour la présence des salles touchées.
function leaveAllRooms(io, socketId) {
  const affectedRoomIds = removeSocketFromAllRooms(socketId);
  for (const roomId of affectedRoomIds) emitRoomPresence(io, roomId);
  return affectedRoomIds;
}

module.exports = {
  rooms,
  EMPTY_ROOM_GRACE_MS,
  normalizeMode,
  isInfiniteMode,
  createRoom,
  getRoom,
  getLiveRoom,
  deleteRoom,
  indexGame,
  getRoomByGameId,
  gameRoomsOf,
  addMember,
  removeMember,
  removeSocketFromAllRooms,
  emitRoomPresence,
  dropStaleSubscribers,
  leaveAllRooms,
  onMemberLeft,
};
