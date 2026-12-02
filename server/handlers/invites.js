const { getLiveRoom } = require('../rooms');

const ROOM_INVITE_TTL_MS = 60_000;
const ROOM_INVITE_WINDOW_MS = 30_000;
const ROOM_INVITE_MAX_PER_WINDOW = 5;

function replayPendingRoomInvites(socket, recipientKey, pendingRoomInvites, now = Date.now()) {
  const pending = pendingRoomInvites.get(recipientKey);
  if (!pending) return;
  for (const [invKey, inv] of [...pending]) {
    if (now >= inv.expiresAt || !getLiveRoom(inv.roomId)) {
      pending.delete(invKey);
      continue;
    }
    socket.emit('room_invite_received', {
      fromPseudo: inv.fromPseudo,
      fromTag: inv.fromTag,
      roomId: inv.roomId,
      gameType: inv.gameType,
      roomKind: inv.roomKind,
      mode: inv.mode,
      expiresInMs: Math.max(0, inv.expiresAt - now),
    });
  }
  if (pending.size === 0) pendingRoomInvites.delete(recipientKey);
}

function registerInviteHandlers(io, socket, ctx) {
  const { pendingRoomInvites, roomInviteRate, accountSockets, accKey, sanitizePseudo } = ctx;
  const getNow = ctx.now || Date.now;
  const ttlMs = ctx.inviteTtlMs || ROOM_INVITE_TTL_MS;
  const windowMs = ctx.inviteWindowMs || ROOM_INVITE_WINDOW_MS;
  const maxPerWindow = ctx.inviteMaxPerWindow || ROOM_INVITE_MAX_PER_WINDOW;

  const inviteKey = (senderKey, roomId) => `${senderKey}:${roomId}`;

  socket.on('invite_friend', ({ friendPseudo, friendTag, roomId } = {}) => {
    const me = socket.userAccount;
    if (!me) return socket.emit('room_invite_error', { reason: 'Not logged in' });

    const fp = sanitizePseudo(friendPseudo);
    const ft = typeof friendTag === 'string' ? friendTag.trim().toUpperCase() : '';
    if (!fp || ft.length !== 4 || !roomId) {
      return socket.emit('room_invite_error', { reason: 'Invalid invite payload' });
    }

    const senderKey = accKey(me.pseudo, me.tag);
    const recipientKey = accKey(fp, ft);
    if (senderKey === recipientKey) {
      return socket.emit('room_invite_error', { reason: "Can't invite yourself" });
    }

    const now = getNow();
    const recent = (roomInviteRate.get(senderKey) || []).filter(t => now - t < windowMs);
    if (recent.length >= maxPerWindow) {
      return socket.emit('room_invite_error', { reason: 'Too many invites, slow down' });
    }
    recent.push(now);
    roomInviteRate.set(senderKey, recent);

    const room = getLiveRoom(roomId);
    if (!room) return socket.emit('room_invite_error', { reason: 'Room not found' });

    const recipientSockets = accountSockets.get(recipientKey);
    if (!recipientSockets || recipientSockets.size === 0) {
      return socket.emit('room_invite_error', { reason: 'Friend is offline' });
    }

    const invKey = inviteKey(senderKey, roomId);
    let pending = pendingRoomInvites.get(recipientKey);
    if (!pending) {
      pending = new Map();
      pendingRoomInvites.set(recipientKey, pending);
    }
    const mode = room.game?.mode || room.versus?.format || 'classic';
    const entry = {
      fromPseudo: me.pseudo,
      fromTag: me.tag,
      roomId,
      gameType: room.gameType,
      roomKind: room.kind,
      mode,
      ts: now,
      expiresAt: now + ttlMs,
    };
    pending.set(invKey, entry);

    const timer = setTimeout(() => {
      const map = pendingRoomInvites.get(recipientKey);
      const current = map?.get(invKey);
      if (current && current.ts === now) {
        map.delete(invKey);
        if (map.size === 0) pendingRoomInvites.delete(recipientKey);
      }
    }, ttlMs);
    if (timer.unref) timer.unref();

    socket.emit('room_invite_sent', { friendPseudo: fp, friendTag: ft, roomId });
    for (const sId of recipientSockets) {
      io.to(sId).emit('room_invite_received', {
        fromPseudo: me.pseudo,
        fromTag: me.tag,
        roomId,
        gameType: room.gameType,
        roomKind: room.kind,
        mode,
        expiresInMs: ttlMs,
      });
    }
  });

  socket.on('accept_room_invite', ({ fromPseudo, fromTag, roomId } = {}) => {
    const me = socket.userAccount;
    if (!me) return;

    const recipientKey = accKey(me.pseudo, me.tag);
    const senderKey = accKey(fromPseudo, fromTag);
    const invKey = inviteKey(senderKey, roomId);

    const pending = pendingRoomInvites.get(recipientKey);
    const inv = pending?.get(invKey);
    if (!inv) return socket.emit('room_invite_error', { reason: 'Invite not found' });

    pending.delete(invKey);
    if (pending.size === 0) pendingRoomInvites.delete(recipientKey);

    if (getNow() >= inv.expiresAt) {
      return socket.emit('room_invite_error', { reason: 'Invite expired' });
    }
    const room = getLiveRoom(roomId);
    if (!room) return socket.emit('room_invite_error', { reason: 'Room is no longer active' });

    const payload = {
      roomId,
      gameType: room.gameType,
      roomKind: room.kind,
      byPseudo: me.pseudo,
      byTag: me.tag,
    };
    socket.emit('room_invite_accepted', payload);
    const hostSockets = accountSockets.get(senderKey);
    if (hostSockets) {
      for (const sId of hostSockets) io.to(sId).emit('room_invite_accepted', payload);
    }
  });

  socket.on('decline_room_invite', ({ fromPseudo, fromTag, roomId } = {}) => {
    const me = socket.userAccount;
    if (!me) return;

    const recipientKey = accKey(me.pseudo, me.tag);
    const senderKey = accKey(fromPseudo, fromTag);
    const invKey = inviteKey(senderKey, roomId);

    const pending = pendingRoomInvites.get(recipientKey);
    if (!pending || !pending.has(invKey)) return;
    pending.delete(invKey);
    if (pending.size === 0) pendingRoomInvites.delete(recipientKey);

    const hostSockets = accountSockets.get(senderKey);
    if (hostSockets) {
      for (const sId of hostSockets) {
        io.to(sId).emit('room_invite_declined', { roomId, byPseudo: me.pseudo, byTag: me.tag });
      }
    }
  });
}

module.exports = {
  ROOM_INVITE_TTL_MS,
  ROOM_INVITE_WINDOW_MS,
  ROOM_INVITE_MAX_PER_WINDOW,
  replayPendingRoomInvites,
  registerInviteHandlers,
};
