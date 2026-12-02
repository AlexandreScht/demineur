const { db } = require('../db');
const { users } = require('../db/schema');
const { eq, and } = require('drizzle-orm');
const { getLiveRoom } = require('../rooms');
const { replayPendingRoomInvites } = require('./invites');

function registerAccountHandlers(io, socket, ctx) {
  const {
    pendingFriendRequests, accKey, sanitizePseudo, isValidAccount, generateTag,
    bindSocketToAccount, unbindSocket, isOnline, notifyFriendsAboutMe,
  } = ctx;

  // === Create a brand-new account: pseudo provided, tag generated server-side ===
  socket.on('create_account', async ({ pseudo } = {}) => {
    const cleanPseudo = sanitizePseudo(pseudo);
    if (!cleanPseudo) {
      return socket.emit('account_error', { reason: 'Pseudo cannot be empty' });
    }

    for (let attempt = 0; attempt < 10; attempt++) {
      const tag = generateTag();
      try {
        await db.insert(users).values({
          pseudo: cleanPseudo,
          tag,
          lastActive: new Date(),
        });
        return socket.emit('account_created', { pseudo: cleanPseudo, tag });
      } catch (err) {
        // 23505 = unique_violation in Postgres
        if (err && err.code === '23505') continue;
        console.error('Account creation error:', err);
        return socket.emit('account_error', { reason: 'Server error' });
      }
    }

    socket.emit('account_error', { reason: 'Could not allocate a unique tag, please retry' });
  });

  // === Fetch info (active game, mode, level) for the accounts saved in this browser ===
  socket.on('fetch_accounts_info', async (accountList) => {
    if (!Array.isArray(accountList) || accountList.length === 0) {
      return socket.emit('accounts_info', []);
    }

    const results = [];
    for (const acc of accountList) {
      if (!isValidAccount(acc)) continue;
      try {
        const rows = await db.select().from(users)
          .where(and(eq(users.pseudo, acc.pseudo), eq(users.tag, acc.tag)))
          .limit(1);

        if (rows.length === 0) {
          results.push({
            pseudo: acc.pseudo,
            tag: acc.tag,
            currentRoomId: null,
            gameMode: null,
            gameDifficulty: null,
            gameLevel: null,
            gameType: null,
            roomKind: null,
            notFound: true,
          });
          continue;
        }

        const u = rows[0];
        // Only consider the saved game valid if the room still exists in memory
        const liveRoom = u.currentRoomId ? getLiveRoom(u.currentRoomId) : null;
        const hasLiveGame = !!liveRoom;

        results.push({
          pseudo: u.pseudo,
          tag: u.tag,
          currentRoomId: hasLiveGame ? u.currentRoomId : null,
          gameMode: hasLiveGame ? u.gameMode : null,
          gameDifficulty: hasLiveGame ? u.gameDifficulty : null,
          gameLevel: hasLiveGame ? u.gameLevel : null,
          gameType: hasLiveGame ? (liveRoom.gameType || null) : null,
          roomKind: hasLiveGame ? (liveRoom.kind || null) : null,
        });
      } catch (err) {
        console.error('fetch_accounts_info error:', err);
      }
    }
    socket.emit('accounts_info', results);
  });

  // === Bind this socket to an account (for presence + invites) ===
  socket.on('register_account', ({ pseudo, tag } = {}) => {
    if (!isValidAccount({ pseudo, tag })) return;
    const wasOnline = isOnline(pseudo, tag);
    bindSocketToAccount(socket, pseudo, tag);
    // Push status to friends only if this is the first connection for this account
    if (!wasOnline) notifyFriendsAboutMe(pseudo, tag);

    // Replay any pending friend requests addressed to this account
    const pending = pendingFriendRequests.get(accKey(pseudo, tag));
    if (pending && pending.size > 0) {
      for (const [, req] of pending) {
        socket.emit('friend_request_received', {
          fromPseudo: req.fromPseudo,
          fromTag: req.fromTag,
          ts: req.ts,
        });
      }
    }

    if (ctx.pendingRoomInvites) {
      replayPendingRoomInvites(socket, accKey(pseudo, tag), ctx.pendingRoomInvites);
    }
  });

  socket.on('unregister_account', () => {
    const acc = socket.userAccount;
    unbindSocket(socket);
    if (acc && !isOnline(acc.pseudo, acc.tag)) {
      notifyFriendsAboutMe(acc.pseudo, acc.tag);
    }
  });
}

module.exports = { registerAccountHandlers };
