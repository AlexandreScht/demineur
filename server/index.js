const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const { getLiveRoom, deleteRoom, leaveAllRooms } = require('./rooms');
const { registerAccountHandlers } = require('./handlers/accounts');
const { registerSyncHandlers } = require('./handlers/sync');
const { registerNetHandlers } = require('./handlers/net');
const { registerSocialHandlers, JOIN_REQ_WINDOW_MS, FRIEND_REQ_WINDOW_MS } = require('./handlers/social');
const { registerMinesweeperHandlers } = require('./handlers/minesweeper');
const { registerHexcellsHandlers, handleHexJoin } = require('./handlers/hexcells');
const { registerInviteHandlers, ROOM_INVITE_WINDOW_MS } = require('./handlers/invites');
const { registerVersusHandlers, handleVersusJoin, handleVersusDisconnect } = require('./handlers/versus');
const { db, connect } = require('./db');
const { users, friendships } = require('./db/schema');
const { eq, lt, and, isNotNull, inArray } = require('drizzle-orm');
const { offlineStatus, friendStatusFromRow, friendStatusesFromRows } = require('./friendStatus');
const { startRatePurge } = require('./rateLimit');
const socketOptions = require('./socketOptions');
const { guardSocket, installProcessGuards } = require('./safeSocket');

installProcessGuards();

const app = express();
app.use(cors());

app.get('/', (req, res) => {
  res.send('Server is alive');
});

// Commit servi (renseigné par Render) : la CI l'attend avant de publier le client.
app.get('/version', (req, res) => {
  res.set('Cache-Control', 'no-store').json({ commit: process.env.RENDER_GIT_COMMIT || null });
});

const server = http.createServer(app);
const io = new Server(server, socketOptions);

// Shared difficulty presets — keep create_room and restart_game in sync
function getDifficultyPreset(difficulty) {
    switch (difficulty) {
        case 'easy':     return { rows: 10, cols: 10, mines: 15 };
        case 'hard':     return { rows: 16, cols: 30, mines: 110 };
        case 'hardcore': return { rows: 20, cols: 35, mines: 150 };
        case 'medium':
        default:         return { rows: 16, cols: 16, mines: 50 };
    }
}

// === Tag generation (avoid 0/O/1/I to keep it readable) ===
const TAG_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function generateTag() {
    let tag = '';
    for (let i = 0; i < 4; i++) {
        tag += TAG_ALPHABET[Math.floor(Math.random() * TAG_ALPHABET.length)];
    }
    return tag;
}

function sanitizePseudo(p) {
    return (typeof p === 'string' ? p.trim().slice(0, 32) : '');
}

function isValidAccount(acc) {
    return acc && typeof acc.pseudo === 'string' && acc.pseudo.length > 0
        && typeof acc.tag === 'string' && acc.tag.length === 4;
}

// === Presence + invites state (in-memory) ===
const accountSockets = new Map();           // accountKey -> Set<socketId>
const pendingJoinRequests = new Map();      // recipientKey -> Map<senderKey, { fromPseudo, fromTag, roomId, ts }>
const joinRequestRate = new Map();          // senderKey -> array<timestamp>
const pendingFriendRequests = new Map();    // recipientKey -> Map<senderKey, { fromPseudo, fromTag, ts }>
const friendRequestRate = new Map();        // senderKey -> array<timestamp>
const pendingRoomInvites = new Map();
const roomInviteRate = new Map();

// Les Maps de rate-limit ne sont écrites qu'à l'envoi : sans purge, une clé par expéditeur resterait à vie.
startRatePurge([
    [joinRequestRate, JOIN_REQ_WINDOW_MS],
    [friendRequestRate, FRIEND_REQ_WINDOW_MS],
    [roomInviteRate, ROOM_INVITE_WINDOW_MS],
]);

function accKey(p, t) { return `${p}#${t}`; }

function bindSocketToAccount(socket, pseudo, tag) {
    if (socket.userAccount) unbindSocket(socket);
    socket.userAccount = { pseudo, tag };
    const key = accKey(pseudo, tag);
    if (!accountSockets.has(key)) accountSockets.set(key, new Set());
    accountSockets.get(key).add(socket.id);
}

function unbindSocket(socket) {
    const acc = socket.userAccount;
    if (!acc) return;
    const key = accKey(acc.pseudo, acc.tag);
    const set = accountSockets.get(key);
    if (set) {
        set.delete(socket.id);
        if (set.size === 0) accountSockets.delete(key);
    }
    socket.userAccount = null;
}

function isOnline(pseudo, tag) {
    const set = accountSockets.get(accKey(pseudo, tag));
    return !!(set && set.size > 0);
}

const statusDeps = { isOnline, getLiveRoom };

// Build the public status payload for a given account, used by both
// fetch_friends and friend_status_update broadcasts.
async function buildFriendStatus(pseudo, tag) {
    try {
        const userRow = await db.select().from(users)
            .where(and(eq(users.pseudo, pseudo), eq(users.tag, tag)))
            .limit(1);

        return friendStatusFromRow(pseudo, tag, userRow[0], statusDeps);
    } catch (err) {
        console.error('buildFriendStatus error:', err);
        return offlineStatus(pseudo, tag);
    }
}

// Same payloads as buildFriendStatus for a list of accounts ([{ pseudo, tag }]),
// in a single grouped query instead of one query per account.
async function buildFriendStatuses(accounts) {
    if (accounts.length === 0) return [];
    try {
        const pseudos = [...new Set(accounts.map(a => a.pseudo))];
        const rows = await db.select().from(users).where(inArray(users.pseudo, pseudos));
        return friendStatusesFromRows(accounts, rows, statusDeps);
    } catch (err) {
        console.error('buildFriendStatuses error:', err);
        return accounts.map(a => offlineStatus(a.pseudo, a.tag));
    }
}

// Insert a mutual friendship: A→B and B→A in a single shot, ignoring conflicts.
async function insertMutualFriendship(aP, aT, bP, bT) {
    const pairs = [
        { ownerPseudo: aP, ownerTag: aT, friendPseudo: bP, friendTag: bT },
        { ownerPseudo: bP, ownerTag: bT, friendPseudo: aP, friendTag: aT },
    ];
    await db.insert(friendships).values(pairs).onConflictDoNothing();
}

// Notify everyone who has (pseudo, tag) in their friend list of a status change.
// Used so friends see game/online updates without waiting for the next 8s poll.
async function notifyFriendsAboutMe(pseudo, tag) {
    try {
        const status = await buildFriendStatus(pseudo, tag);
        const owners = await db.select().from(friendships)
            .where(and(eq(friendships.friendPseudo, pseudo), eq(friendships.friendTag, tag)));

        for (const f of owners) {
            const ownerKey = accKey(f.ownerPseudo, f.ownerTag);
            const sockets = accountSockets.get(ownerKey);
            if (!sockets || sockets.size === 0) continue;
            for (const sId of sockets) {
                io.to(sId).emit('friend_status_update', status);
            }
        }
    } catch (err) {
        console.error('notifyFriendsAboutMe error:', err);
    }
}

// Cleanup function for old games (older than 30 days)
async function cleanupOldGames() {
    try {
        const thirtyDaysAgo = new Date();
        thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

        const inactiveUsers = await db.select()
            .from(users)
            .where(
                and(
                    lt(users.lastActive, thirtyDaysAgo),
                    isNotNull(users.currentRoomId)
                )
            );

        if (inactiveUsers.length > 0) {
            console.log(`Cleaning up ${inactiveUsers.length} inactive games...`);
            inactiveUsers.forEach(user => {
                const roomId = user.currentRoomId;
                if (roomId && getLiveRoom(roomId)) {
                    deleteRoom(roomId);
                    console.log(`Deleted game ${roomId} from memory (User: ${user.pseudo}#${user.tag})`);
                }
            });
        }

        await db.update(users)
            .set({ currentRoomId: null, gameMode: null, gameDifficulty: null, gameLevel: null })
            .where(lt(users.lastActive, thirtyDaysAgo));

    } catch (error) {
        console.error('Error cleaning up old games:', error);
    }
}

cleanupOldGames();
setInterval(cleanupOldGames, 24 * 60 * 60 * 1000);

io.on('connection', (socket) => {
  guardSocket(socket);
  const ctx = {
    accountSockets, pendingJoinRequests, joinRequestRate, pendingFriendRequests, friendRequestRate,
    pendingRoomInvites, roomInviteRate,
    accKey, sanitizePseudo, isValidAccount, generateTag, bindSocketToAccount, unbindSocket,
    isOnline, buildFriendStatus, buildFriendStatuses, insertMutualFriendship, notifyFriendsAboutMe, getDifficultyPreset,
  };

  registerNetHandlers(io, socket);
  registerSyncHandlers(io, socket, ctx);
  registerAccountHandlers(io, socket, ctx);
  registerSocialHandlers(io, socket, ctx);
  registerInviteHandlers(io, socket, ctx);
  registerHexcellsHandlers(io, socket, ctx);
  registerVersusHandlers(io, socket, ctx);

  // Unified join_room routing: versus rooms go to handleVersusJoin, hexcells rooms to handleHexJoin
  const minesweeperSocket = new Proxy(socket, {
    get(target, prop) {
      if (prop === 'on') {
        return (event, handler) => {
          if (event !== 'join_room') return target.on(event, handler);
          return target.on('join_room', async (a, b, c) => {
            const roomId = a && typeof a === 'object' ? a.roomId : a;
            const room = getLiveRoom(roomId);
            if (room && room.kind === 'versus') {
              await handleVersusJoin(io, target, ctx, [a, b, c]);
              return;
            }
            if (room && room.gameType === 'hexcells') {
              await handleHexJoin(io, target, ctx, [a, b, c]);
              return;
            }
            return handler(a, b, c);
          });
        };
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
    set(target, prop, value) {
      target[prop] = value;
      return true;
    },
  });
  registerMinesweeperHandlers(io, minesweeperSocket, ctx);

  socket.on('disconnect', () => {
    const affectedRoomIds = leaveAllRooms(io, socket.id);
    const acc = socket.userAccount;
    handleVersusDisconnect(io, socket, ctx, affectedRoomIds);
    unbindSocket(socket);
    if (acc && !isOnline(acc.pseudo, acc.tag)) {
      notifyFriendsAboutMe(acc.pseudo, acc.tag);
    }
  });
});

const PORT = process.env.PORT || 3005;

// Sans ce listener, un échec d'écoute (port pris) ne serait que journalisé par installProcessGuards.
server.on('error', (err) => {
    console.error('Server error:', err);
    process.exit(1);
});

connect()
    .then(() => {
        server.listen(PORT, () => {
            console.log(`Server running on port ${PORT}`);
        });
    })
    .catch(err => {
        console.error('Startup failed:', err);
        process.exit(1);
    });
