// Test d'intégration : vrai serveur socket.io + vrais clients socket.io-client.
// Scénario : coupure du transport -> reconnexion -> le client rejoue join_room -> init_game reçu,
// même rôle (P1), plus de membre fantôme, présence de la salle remise à jour pour le partenaire.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');

// Aucune base de données dans ce test : le module db est remplacé avant le chargement des handlers.
const noopQuery = { from: () => ({ where: async () => [] }), set: () => ({ where: async () => {} }) };
const dbPath = require.resolve('../db');
require.cache[dbPath] = {
  id: dbPath, filename: dbPath, loaded: true,
  exports: { db: { select: () => noopQuery, update: () => noopQuery }, connect: async () => {} },
};

const { Server } = require('socket.io');
const socketOptions = require('../socketOptions');
const { registerMinesweeperHandlers } = require('../handlers/minesweeper');
const { registerNetHandlers } = require('../handlers/net');
const { rooms, leaveAllRooms } = require('../rooms');

// socket.io-client est une devDependency du serveur ; à défaut (node_modules incomplet),
// on cherche celui du client avant de sauter le test.
function loadClient() {
  for (const paths of [[path.join(__dirname, '..')], [path.join(__dirname, '..', '..', 'client')]]) {
    try { return require(require.resolve('socket.io-client', { paths })); } catch { /* suivant */ }
  }
  return null;
}
const clientLib = loadClient();

const accKey = (pseudo, tag) => `${pseudo}#${tag}`;
const ctx = {
  accKey,
  getDifficultyPreset: () => ({ rows: 4, cols: 4, mines: 2 }),
  notifyFriendsAboutMe: () => {},
};

let httpServer;
let io;
let url;
const clients = [];

before(async () => {
  if (!clientLib) return;
  httpServer = http.createServer();
  io = new Server(httpServer, socketOptions);
  io.on('connection', socket => {
    // Équivalent de register_account : l'identité est fixée par l'authentification de la poignée de main.
    const { pseudo, tag } = socket.handshake.auth || {};
    if (pseudo && tag) socket.userAccount = { pseudo, tag };
    registerNetHandlers(io, socket);
    registerMinesweeperHandlers(io, socket, ctx);
    socket.on('disconnect', () => leaveAllRooms(io, socket.id));
  });
  await new Promise(resolve => httpServer.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${httpServer.address().port}`;
});

after(async () => {
  for (const client of clients) client.close();
  if (io) await io.close();
  rooms.clear();
});

function connect(pseudo, tag, { rejoin } = {}) {
  const client = clientLib.io(url, {
    transports: ['websocket'],
    forceNew: true,
    reconnectionDelay: 20,
    reconnectionDelayMax: 40,
    randomizationFactor: 0,
    auth: { pseudo, tag },
  });
  clients.push(client);
  const log = [];
  client.onAny((event, payload) => log.push({ event, payload }));
  // Même contrat que le client (page.tsx) : à chaque (re)connexion, rejouer l'adhésion à la salle active.
  if (rejoin) {
    client.on('connect', () => {
      if (rejoin.roomId) client.emit('join_room', rejoin.roomId, pseudo, tag);
    });
  }
  return { client, log, pseudo, tag };
}

const connected = player => new Promise(resolve => (
  player.client.connected ? resolve() : player.client.once('connect', resolve)
));

function waitFor(player, predicate, label, timeoutMs = 3000) {
  const seen = () => player.log.findIndex(predicate);
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const poll = () => {
      const index = seen();
      if (index >= 0) return resolve(player.log[index]);
      if (Date.now() - started > timeoutMs) {
        return reject(new Error(`délai dépassé : ${label} (reçu : ${player.log.map(e => e.event).join(', ')})`));
      }
      setTimeout(poll, 5);
    };
    poll();
  });
}

const is = (event, check = () => true) => e => e.event === event && check(e.payload);

const skip = clientLib ? false : 'socket.io-client introuvable';

test('net:ping répond par un ack avec l\'heure du serveur', { skip }, async () => {
  const player = connect('ping', 'AAAA');
  await connected(player);

  const reply = await new Promise((resolve, reject) => {
    player.client.timeout(2000).emit('net:ping', Date.now(), (err, serverTime) => (err ? reject(err) : resolve(serverTime)));
  });

  assert.equal(typeof reply, 'number');
  assert.ok(Math.abs(reply - Date.now()) < 2000);
});

test('après une coupure du transport, le rejoin renvoie init_game avec le même rôle P1', { skip }, async () => {
  const roomState = { roomId: null };
  const host = connect('hote', 'HOST', { rejoin: roomState });
  const guest = connect('invite', 'GEST');

  // Création de la salle par l'hôte.
  await connected(host);
  host.client.emit('create_room', { difficulty: 'custom', rows: 4, cols: 4, mines: 2, mode: 'classic' });
  const created = await waitFor(host, is('room_created'), 'room_created');
  roomState.roomId = created.payload;
  const init = await waitFor(host, is('init_game'), 'init_game initial');
  assert.equal(init.payload.role, 'P1');

  // Le partenaire rejoint : la salle compte deux membres.
  await connected(guest);
  guest.client.emit('join_room', roomState.roomId, guest.pseudo, guest.tag);
  await waitFor(guest, is('init_game', p => p.role === 'P2'), 'init_game du partenaire');
  await waitFor(host, is('room_presence', p => p.count === 2), 'présence à deux');
  const hostBefore = [...rooms.get(roomState.roomId).members.keys()][0];

  // Coupure brutale du transport côté hôte : le serveur le détecte, le partenaire passe seul.
  host.log.length = 0;
  guest.log.length = 0;
  host.client.io.engine.close();
  await waitFor(guest, is('room_presence', p => p.count === 1), 'présence à un après la coupure');

  // Reconnexion automatique -> rejoin -> init_game reçu, rôle conservé.
  const rejoined = await waitFor(host, is('init_game'), 'init_game après la reconnexion');
  assert.equal(rejoined.payload.role, 'P1');
  await waitFor(guest, is('room_presence', p => p.count === 2), 'présence à deux après le rejoin');

  const members = rooms.get(roomState.roomId).members;
  assert.equal(members.size, 2);
  assert.equal(members.has(hostBefore), false, 'l\'ancienne socket ne doit plus être membre');
  assert.equal(members.get(host.client.id).role, 'P1');
  assert.equal(members.get(guest.client.id).role, 'P2');
});

test('une reconnexion avant que le serveur ait vu la coupure reprend aussi le rôle P1 et retire le fantôme', { skip }, async () => {
  const first = connect('hote2', 'HOS2');
  await connected(first);
  first.client.emit('create_room', { difficulty: 'custom', rows: 4, cols: 4, mines: 2, mode: 'classic' });
  const { payload: roomId } = await waitFor(first, is('room_created'), 'room_created');
  const ghostId = first.client.id;

  // Seconde connexion du même compte pendant que la première est encore vivante côté serveur.
  const second = connect('hote2', 'HOS2');
  await connected(second);
  second.client.emit('join_room', roomId, 'hote2', 'HOS2');
  const init = await waitFor(second, is('init_game'), 'init_game de la seconde socket');

  assert.equal(init.payload.role, 'P1');
  const members = rooms.get(roomId).members;
  assert.deepEqual([...members.keys()], [second.client.id]);
  assert.equal(members.has(ghostId), false);
  await waitFor(second, is('room_presence', p => p.count === 1), 'présence à un');
});
