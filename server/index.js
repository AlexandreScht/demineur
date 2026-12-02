const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const { getLiveRoom, deleteRoom, removeSocketFromAllRooms } = require('./rooms');
const { registerAccountHandlers } = require('./handlers/accounts');
const { registerSocialHandlers } = require('./handlers/social');
const { registerMinesweeperHandlers } = require('./handlers/minesweeper');
const { registerHexcellsHandlers, handleHexJoin } = require('./handlers/hexcells');
const { registerInviteHandlers } = require('./handlers/invites');
const { registerVersusHandlers, handleVersusJoin, handleVersusDisconnect } = require('./handlers/versus');
const { db, connect } = require('./db');
const { users, friendships } = require('./db/schema');
const { eq, lt, and, isNotNull } = require('drizzle-orm');

const app = express();
app.use(cors());

app.get('/', (req, res) => {
  res.send('Server is alive');
});

const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: "*", // A restreindre en prod
    methods: ["GET", "POST"]
  }
});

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

// Build the public status payload for a given account, used by both
// fetch_friends and friend_status_update broadcasts.
async function buildFriendStatus(pseudo, tag) {
    try {
        const userRow = await db.select().from(users)
            .where(and(eq(users.pseudo, pseudo), eq(users.tag, tag)))
            .limit(1);

        if (userRow.length === 0) {
            return { pseudo, tag, online: false, inGame: false, gameMode: null, gameDifficulty: null, gameLevel: null, roomId: null, gameType: null, roomKind: null, notFound: true };
        }

        const u = userRow[0];
        const online = isOnline(pseudo, tag);
        const liveRoom = u.currentRoomId ? getLiveRoom(u.currentRoomId) : null;
        const hasLiveGame = !!liveRoom;
        // A user only counts as "in game" while they're connected. A stale DB
        // currentRoomId (left over from a disconnect) must not show as in game.
        const inGame = online && hasLiveGame;

        return {
            pseudo,
            tag,
            online,
            inGame,
            gameMode: inGame ? u.gameMode : null,
            gameDifficulty: inGame ? u.gameDifficulty : null,
            gameLevel: inGame ? u.gameLevel : null,
            roomId: inGame ? u.currentRoomId : null,
            gameType: inGame ? (liveRoom.gameType || null) : null,
            roomKind: inGame ? (liveRoom.kind || null) : null,
        };
    } catch (err) {
        console.error('buildFriendStatus error:', err);
        return { pseudo, tag, online: false, inGame: false, gameMode: null, gameDifficulty: null, gameLevel: null, roomId: null, gameType: null, roomKind: null };
    }
}

// Insert a mutual friendship: A→B and B→A in a single shot, ignoring conflicts.
async function insertMutualFriendship(aP, aT, bP, bT) {
    const pairs = [
        { ownerPseudo: aP, ownerTag: aT, friendPseudo: bP, friendTag: bT },
        { ownerPseudo: bP, ownerTag: bT, friendPseudo: aP, friendTag: aT },
    ];
    for (const p of pairs) {
        try {
            await db.insert(friendships).values(p);
        } catch (err) {
            if (!err || err.code !== '23505') throw err;
        }
    }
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
  const ctx = {
    accountSockets, pendingJoinRequests, joinRequestRate, pendingFriendRequests, friendRequestRate,
    pendingRoomInvites, roomInviteRate,
    accKey, sanitizePseudo, isValidAccount, generateTag, bindSocketToAccount, unbindSocket,
    isOnline, buildFriendStatus, insertMutualFriendship, notifyFriendsAboutMe, getDifficultyPreset,
  };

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
    const affectedRoomIds = removeSocketFromAllRooms(socket.id);
    const acc = socket.userAccount;
    handleVersusDisconnect(io, socket, ctx, affectedRoomIds);
    unbindSocket(socket);
    if (acc && !isOnline(acc.pseudo, acc.tag)) {
      notifyFriendsAboutMe(acc.pseudo, acc.tag);
    }
  });
});

const PORT = process.env.PORT || 3005;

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
