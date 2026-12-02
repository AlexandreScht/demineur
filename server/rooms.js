const rooms = new Map();

function normalizeMode(mode) {
  return mode === 'hardcore' || mode === 'infinite' ? 'infinite' : 'classic';
}

function isInfiniteMode(mode) {
  return normalizeMode(mode) === 'infinite';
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
  return rooms.delete(roomId);
}

function addMember(roomId, socketId, { accountKey = null, role = null } = {}) {
  const room = getRoom(roomId);
  if (!room) return null;

  const existingMember = room.members.get(socketId);
  const defaultRole = room.members.size === 0 ? 'P1' : 'P2';
  const assignedRole = role ?? (existingMember ? existingMember.role : defaultRole);
  const member = { accountKey, role: assignedRole, joinedAt: Date.now() };
  room.members.set(socketId, member);
  room.lastActivity = Date.now();
  return member;
}

function removeMember(roomId, socketId) {
  const room = getRoom(roomId);
  if (!room) return false;

  const removed = room.members.delete(socketId);
  room.lastActivity = Date.now();
  return removed;
}

function removeSocketFromAllRooms(socketId) {
  const affectedRoomIds = [];
  for (const [roomId, room] of rooms) {
    if (room.members.delete(socketId)) {
      room.lastActivity = Date.now();
      affectedRoomIds.push(roomId);
    }
  }
  return affectedRoomIds;
}

module.exports = {
  rooms,
  normalizeMode,
  isInfiniteMode,
  createRoom,
  getRoom,
  getLiveRoom,
  deleteRoom,
  addMember,
  removeMember,
  removeSocketFromAllRooms,
};
