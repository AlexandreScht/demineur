const { db } = require('../db');
const { users, friendships } = require('../db/schema');
const { eq, and } = require('drizzle-orm');
const { getLiveRoom } = require('../rooms');

const JOIN_REQ_WINDOW_MS = 30_000;
const JOIN_REQ_MAX_PER_WINDOW = 3;
const JOIN_REQ_TTL_MS = 60_000;
const FRIEND_REQ_WINDOW_MS = 60_000;
const FRIEND_REQ_MAX_PER_WINDOW = 5;

function registerSocialHandlers(io, socket, ctx) {
  const {
    accountSockets, pendingJoinRequests, joinRequestRate, pendingFriendRequests, friendRequestRate,
    accKey, sanitizePseudo, buildFriendStatuses, insertMutualFriendship,
  } = ctx;

  const replayFriendRequests = (myKey) => {
    const pending = pendingFriendRequests.get(myKey);
    if (pending && pending.size > 0) {
      for (const [, req] of pending) {
        socket.emit('friend_request_received', {
          fromPseudo: req.fromPseudo,
          fromTag: req.fromTag,
          ts: req.ts,
        });
      }
    }
  };

  // === Friend list ===
  socket.on('fetch_friends', async () => {
    const me = socket.userAccount;
    if (!me) return socket.emit('friends_list', []);

    try {
      const rows = await db.select().from(friendships)
        .where(and(
          eq(friendships.ownerPseudo, me.pseudo),
          eq(friendships.ownerTag, me.tag)
        ));

      const list = await buildFriendStatuses(rows.map(f => ({ pseudo: f.friendPseudo, tag: f.friendTag })));
      socket.emit('friends_list', list);
      replayFriendRequests(accKey(me.pseudo, me.tag));
    } catch (err) {
      console.error('fetch_friends error:', err);
      socket.emit('friends_list', []);
    }
  });

  // === Friend request: send (target must accept) ===
  socket.on('send_friend_request', async ({ friendPseudo, friendTag } = {}) => {
    const me = socket.userAccount;
    if (!me) return socket.emit('friend_error', { reason: 'Not logged in' });

    const fp = sanitizePseudo(friendPseudo);
    const ft = (typeof friendTag === 'string' ? friendTag.trim().toUpperCase() : '');
    if (!fp || ft.length !== 4) return socket.emit('friend_error', { reason: 'Invalid friend identifier' });
    if (fp === me.pseudo && ft === me.tag) return socket.emit('friend_error', { reason: "Can't add yourself" });

    const senderKey = accKey(me.pseudo, me.tag);
    const recipientKey = accKey(fp, ft);

    const now = Date.now();
    const recent = (friendRequestRate.get(senderKey) || []).filter(t => now - t < FRIEND_REQ_WINDOW_MS);
    if (recent.length >= FRIEND_REQ_MAX_PER_WINDOW) {
      return socket.emit('friend_error', { reason: 'Too many requests, slow down' });
    }
    recent.push(now);
    friendRequestRate.set(senderKey, recent);

    try {
      const exists = await db.select().from(users)
        .where(and(eq(users.pseudo, fp), eq(users.tag, ft)))
        .limit(1);
      if (exists.length === 0) return socket.emit('friend_error', { reason: 'Account not found' });

      const already = await db.select().from(friendships)
        .where(and(
          eq(friendships.ownerPseudo, me.pseudo),
          eq(friendships.ownerTag, me.tag),
          eq(friendships.friendPseudo, fp),
          eq(friendships.friendTag, ft),
        ))
        .limit(1);
      if (already.length > 0) return socket.emit('friend_error', { reason: 'Already in your list' });

      let pending = pendingFriendRequests.get(recipientKey);
      if (pending && pending.has(senderKey)) {
        return socket.emit('friend_error', { reason: 'Request already pending' });
      }

      // Did they already send US a request? → auto-accept (mutual)
      const reverse = pendingFriendRequests.get(senderKey);
      if (reverse && reverse.has(recipientKey)) {
        const r = reverse.get(recipientKey);
        reverse.delete(recipientKey);
        if (reverse.size === 0) pendingFriendRequests.delete(senderKey);
        await insertMutualFriendship(me.pseudo, me.tag, r.fromPseudo, r.fromTag);
        socket.emit('friend_added', { pseudo: r.fromPseudo, tag: r.fromTag });
        const otherSockets = accountSockets.get(recipientKey);
        if (otherSockets) {
          for (const sId of otherSockets) {
            io.to(sId).emit('friend_added', { pseudo: me.pseudo, tag: me.tag });
          }
        }
        return;
      }

      if (!pending) { pending = new Map(); pendingFriendRequests.set(recipientKey, pending); }
      pending.set(senderKey, { fromPseudo: me.pseudo, fromTag: me.tag, ts: now });

      socket.emit('friend_request_sent', { friendPseudo: fp, friendTag: ft });

      const recipientSockets = accountSockets.get(recipientKey);
      if (recipientSockets && recipientSockets.size > 0) {
        for (const sId of recipientSockets) {
          io.to(sId).emit('friend_request_received', {
            fromPseudo: me.pseudo,
            fromTag: me.tag,
            ts: now,
          });
        }
      }
    } catch (err) {
      console.error('send_friend_request error:', err);
      socket.emit('friend_error', { reason: 'Server error' });
    }
  });

  socket.on('accept_friend_request', async ({ fromPseudo, fromTag } = {}) => {
    const me = socket.userAccount;
    if (!me) return;

    const recipientKey = accKey(me.pseudo, me.tag);
    const senderKey = accKey(fromPseudo, fromTag);
    const pending = pendingFriendRequests.get(recipientKey);
    if (!pending || !pending.has(senderKey)) return;

    pending.delete(senderKey);
    if (pending.size === 0) pendingFriendRequests.delete(recipientKey);

    try {
      await insertMutualFriendship(me.pseudo, me.tag, fromPseudo, fromTag);
      socket.emit('friend_added', { pseudo: fromPseudo, tag: fromTag });
      const senderSockets = accountSockets.get(senderKey);
      if (senderSockets) {
        for (const sId of senderSockets) {
          io.to(sId).emit('friend_added', { pseudo: me.pseudo, tag: me.tag });
          io.to(sId).emit('friend_request_accepted', { byPseudo: me.pseudo, byTag: me.tag });
        }
      }
    } catch (err) {
      console.error('accept_friend_request error:', err);
    }
  });

  socket.on('decline_friend_request', ({ fromPseudo, fromTag } = {}) => {
    const me = socket.userAccount;
    if (!me) return;

    const recipientKey = accKey(me.pseudo, me.tag);
    const senderKey = accKey(fromPseudo, fromTag);
    const pending = pendingFriendRequests.get(recipientKey);
    if (!pending || !pending.has(senderKey)) return;

    pending.delete(senderKey);
    if (pending.size === 0) pendingFriendRequests.delete(recipientKey);

    const senderSockets = accountSockets.get(senderKey);
    if (senderSockets) {
      for (const sId of senderSockets) {
        io.to(sId).emit('friend_request_declined', { byPseudo: me.pseudo, byTag: me.tag });
      }
    }
  });

  // A6: bilateral removal (both friendship rows) + notify both sides
  socket.on('remove_friend', async ({ friendPseudo, friendTag } = {}) => {
    const me = socket.userAccount;
    if (!me) return;

    try {
      await db.delete(friendships).where(and(
        eq(friendships.ownerPseudo, me.pseudo),
        eq(friendships.ownerTag, me.tag),
        eq(friendships.friendPseudo, friendPseudo),
        eq(friendships.friendTag, friendTag)
      ));
      await db.delete(friendships).where(and(
        eq(friendships.ownerPseudo, friendPseudo),
        eq(friendships.ownerTag, friendTag),
        eq(friendships.friendPseudo, me.pseudo),
        eq(friendships.friendTag, me.tag)
      ));

      socket.emit('friend_removed', { pseudo: friendPseudo, tag: friendTag });
      const friendSockets = accountSockets.get(accKey(friendPseudo, friendTag));
      if (friendSockets) {
        for (const sId of friendSockets) {
          io.to(sId).emit('friend_removed', { pseudo: me.pseudo, tag: me.tag });
        }
      }
    } catch (err) {
      console.error('remove_friend error:', err);
    }
  });

  // === Request to join a friend's game ===
  socket.on('request_join', async ({ friendPseudo, friendTag } = {}) => {
    const me = socket.userAccount;
    if (!me) return socket.emit('join_request_error', { reason: 'Not logged in' });

    const senderKey = accKey(me.pseudo, me.tag);
    const recipientKey = accKey(friendPseudo, friendTag);
    if (senderKey === recipientKey) return;

    const now = Date.now();
    const recent = (joinRequestRate.get(senderKey) || []).filter(t => now - t < JOIN_REQ_WINDOW_MS);
    if (recent.length >= JOIN_REQ_MAX_PER_WINDOW) {
      return socket.emit('join_request_error', { reason: 'Too many requests, slow down' });
    }
    recent.push(now);
    joinRequestRate.set(senderKey, recent);

    try {
      const userRow = await db.select().from(users)
        .where(and(eq(users.pseudo, friendPseudo), eq(users.tag, friendTag)))
        .limit(1);
      if (userRow.length === 0 || !userRow[0].currentRoomId || !getLiveRoom(userRow[0].currentRoomId)) {
        return socket.emit('join_request_error', { reason: 'Friend is not in a game' });
      }

      const targetRoomId = userRow[0].currentRoomId;
      const liveRoom = getLiveRoom(targetRoomId);
      const recipientSockets = accountSockets.get(recipientKey);
      if (!recipientSockets || recipientSockets.size === 0) {
        return socket.emit('join_request_error', { reason: 'Friend is offline' });
      }

      let pending = pendingJoinRequests.get(recipientKey);
      if (!pending) { pending = new Map(); pendingJoinRequests.set(recipientKey, pending); }
      pending.set(senderKey, { fromPseudo: me.pseudo, fromTag: me.tag, roomId: targetRoomId, ts: now });

      setTimeout(() => {
        const p = pendingJoinRequests.get(recipientKey);
        const entry = p && p.get(senderKey);
        if (entry && entry.ts === now) {
          p.delete(senderKey);
          if (p.size === 0) pendingJoinRequests.delete(recipientKey);
        }
      }, JOIN_REQ_TTL_MS);

      for (const sId of recipientSockets) {
        io.to(sId).emit('join_request', {
          fromPseudo: me.pseudo,
          fromTag: me.tag,
          roomId: targetRoomId,
          gameType: liveRoom.gameType || null,
          roomKind: liveRoom.kind || null,
          expiresInMs: JOIN_REQ_TTL_MS,
        });
      }

      socket.emit('join_request_sent', { friendPseudo, friendTag });
    } catch (err) {
      console.error('request_join error:', err);
      socket.emit('join_request_error', { reason: 'Server error' });
    }
  });

  socket.on('accept_join_request', ({ fromPseudo, fromTag } = {}) => {
    const me = socket.userAccount;
    if (!me) return;

    const recipientKey = accKey(me.pseudo, me.tag);
    const senderKey = accKey(fromPseudo, fromTag);
    const pending = pendingJoinRequests.get(recipientKey);
    const req = pending && pending.get(senderKey);
    if (!req) return;

    pending.delete(senderKey);
    if (pending.size === 0) pendingJoinRequests.delete(recipientKey);

    // Verify the room is still alive
    const liveRoom = getLiveRoom(req.roomId);
    if (!liveRoom) return;

    const senderSockets = accountSockets.get(senderKey);
    if (!senderSockets) return;
    for (const sId of senderSockets) {
      io.to(sId).emit('join_request_accepted', {
        roomId: req.roomId,
        gameType: liveRoom.gameType || null,
        roomKind: liveRoom.kind || null,
        fromPseudo: me.pseudo,
        fromTag: me.tag,
      });
    }
  });

  socket.on('decline_join_request', ({ fromPseudo, fromTag } = {}) => {
    const me = socket.userAccount;
    if (!me) return;

    const recipientKey = accKey(me.pseudo, me.tag);
    const senderKey = accKey(fromPseudo, fromTag);
    const pending = pendingJoinRequests.get(recipientKey);
    if (!pending || !pending.has(senderKey)) return;
    pending.delete(senderKey);
    if (pending.size === 0) pendingJoinRequests.delete(recipientKey);

    const senderSockets = accountSockets.get(senderKey);
    if (!senderSockets) return;
    for (const sId of senderSockets) {
      io.to(sId).emit('join_request_declined', {
        fromPseudo: me.pseudo,
        fromTag: me.tag,
      });
    }
  });
}

module.exports = { JOIN_REQ_WINDOW_MS, FRIEND_REQ_WINDOW_MS, registerSocialHandlers };
