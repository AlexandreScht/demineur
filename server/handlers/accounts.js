const { db } = require('../db');
const { users } = require('../db/schema');
const { eq, and } = require('drizzle-orm');
const { getLiveRoom } = require('../rooms');
const { replayPendingRoomInvites } = require('./invites');

// Compte créé chez le client : il propose son tag et un `claim` aléatoire. La réponse est gardée en mémoire (pas de
// colonne en base) : redemandée parce qu'elle s'est perdue, elle rend le même compte.
const CLAIM_TTL_MS = 60 * 60 * 1000;
const MAX_CLAIMS = 10000;
const claims = new Map(); // claim -> { at, account: Promise }
const validClaim = (claim) => typeof claim === 'string' && claim.length >= 32 && claim.length <= 64;
const validTag = (tag) => typeof tag === 'string' && /^[A-HJ-NP-Z2-9]{4}$/.test(tag);

// Insère le compte ; `tag` d'abord, puis des tags tirés ici tant qu'ils sont pris.
async function insertAccount(pseudo, tag, generateTag) {
  for (let attempt = 0; attempt < 10; attempt++) {
    const candidate = attempt === 0 && tag ? tag : generateTag();
    try {
      await db.insert(users).values({ pseudo, tag: candidate, lastActive: new Date() });
      return { pseudo, tag: candidate };
    } catch (err) {
      // 23505 = unique_violation in Postgres ; drizzle emballe l'erreur, le code est alors sur la cause.
      if ((err?.cause?.code ?? err?.code) === '23505') continue;
      console.error('Account creation error:', err);
      throw new Error('Server error');
    }
  }
  throw new Error('Could not allocate a unique tag, please retry');
}

function claimAccount(claim, pseudo, tag, generateTag, now) {
  const at = now();
  for (const [key, entry] of claims) { // ordre d'insertion : les plus anciennes d'abord
    if (claims.size < MAX_CLAIMS && at - entry.at <= CLAIM_TTL_MS) break;
    claims.delete(key);
  }
  let entry = claims.get(claim);
  if (!entry) {
    entry = { at, account: insertAccount(pseudo, tag, generateTag) };
    claims.set(claim, entry);
    entry.account.catch(() => claims.delete(claim));
  }
  return entry.account;
}

function registerAccountHandlers(io, socket, ctx) {
  const {
    pendingFriendRequests, accKey, sanitizePseudo, isValidAccount, generateTag,
    bindSocketToAccount, unbindSocket, isOnline, notifyFriendsAboutMe,
  } = ctx;

  // === Create a brand-new account: pseudo provided, tag proposed by the client or generated server-side ===
  socket.on('create_account', async (data) => {
    const { pseudo, tag, claim } = data || {};
    const cleanPseudo = sanitizePseudo(pseudo);
    if (!cleanPseudo) {
      return socket.emit('account_error', { reason: 'Pseudo cannot be empty' });
    }

    const claimed = validClaim(claim) && validTag(tag) ? { claim } : {};
    try {
      const account = claimed.claim
        ? await claimAccount(claim, cleanPseudo, tag, generateTag, ctx.now || Date.now)
        : await insertAccount(cleanPseudo, null, generateTag);
      socket.emit('account_created', { ...account, ...claimed });
    } catch (err) {
      socket.emit('account_error', { reason: err.message, ...claimed });
    }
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

module.exports = { registerAccountHandlers, CLAIM_TTL_MS };
