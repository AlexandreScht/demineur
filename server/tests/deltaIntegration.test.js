// Intégration : vrai serveur socket.io + vrais clients socket.io-client. Vérifie que l'annonce
// `auth: { deltas: 1 }` de la poignée de main est bien lue par le serveur (versus:delta, hex:delta pour les
// clients récents ; états complets inchangés pour les autres) et que le resync répond sur le vrai transport.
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
const { registerHexcellsHandlers } = require('../handlers/hexcells');
const { registerVersusHandlers } = require('../handlers/versus');
const { rooms, leaveAllRooms } = require('../rooms');

function loadClient() {
  for (const paths of [[path.join(__dirname, '..')], [path.join(__dirname, '..', '..', 'client')]]) {
    try { return require(require.resolve('socket.io-client', { paths })); } catch { /* suivant */ }
  }
  return null;
}
const clientLib = loadClient();
const skip = clientLib ? false : 'socket.io-client introuvable';

const ctx = {
  accKey: (pseudo, tag) => `${pseudo}#${tag}`,
  masterSeed: 'integration',
  runTask: null,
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
    const { pseudo, tag } = socket.handshake.auth || {};
    if (pseudo && tag) socket.userAccount = { pseudo, tag };
    registerHexcellsHandlers(io, socket, ctx);
    registerVersusHandlers(io, socket, ctx);
    socket.on('disconnect', () => leaveAllRooms(io, socket.id));
  });
  await new Promise(resolve => httpServer.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${httpServer.address().port}`;
});

after(async () => {
  for (const client of clients) client.close();
  if (io) await io.close();
  for (const { versus } of rooms.values()) versus?.cleanup();
  rooms.clear();
});

function connect(pseudo, tag, { deltas }) {
  const client = clientLib.io(url, {
    transports: ['websocket'],
    forceNew: true,
    auth: { pseudo, tag, ...(deltas ? { deltas: 1 } : {}) },
  });
  clients.push(client);
  const log = [];
  client.onAny((event, payload) => log.push({ event, payload }));
  return { client, log };
}

const connected = player => new Promise(resolve => (
  player.client.connected ? resolve() : player.client.once('connect', resolve)
));

function waitFor(player, predicate, label, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const poll = () => {
      const entry = player.log.find(predicate);
      if (entry) return resolve(entry);
      if (Date.now() - started > timeoutMs) {
        return reject(new Error(`délai dépassé : ${label} (reçu : ${player.log.map(e => e.event).join(', ')})`));
      }
      return setTimeout(poll, 5);
    };
    poll();
  });
}

const is = (event, check = () => true) => e => e.event === event && check(e.payload);
const count = (player, event) => player.log.filter(e => e.event === event).length;

test('Hexcells coop : deltas pour le client récent, vue complète pour l’autre, resync sur le vrai transport', { skip }, async () => {
  const recent = connect('recent', 'AAAA', { deltas: true });
  const old = connect('ancien', 'BBBB', { deltas: false });
  await Promise.all([connected(recent), connected(old)]);

  recent.client.emit('hex:create_room', {
    mode: 'classic',
    settings: { cols: 8, rows: 7, noGuess: false, holeDensity: 0, mineDensity: 0.15, mistakesAllowed: 5, hintsCount: 2 },
  });
  const { payload: { roomId } } = await waitFor(recent, is('hex:room_created'), 'hex:room_created');
  const init = await waitFor(recent, is('hex:init_game'), 'hex:init_game');
  assert.equal(init.payload.rev, 0, 'init_game porte la révision de base au client récent');

  old.client.emit('hex:join_room', { roomId });
  const oldInit = await waitFor(old, is('hex:init_game'), 'hex:init_game du client ancien');
  assert.ok(!('rev' in oldInit.payload));

  // Premier clic : génération, vue complète pour tous (lineHints envoyés une seule fois).
  recent.client.emit('hex:reveal', { roomId, col: 3, row: 3 });
  const generation = await waitFor(recent, is('hex:update'), 'hex:update de génération');
  assert.equal(generation.payload.rev, 0);
  assert.ok(Array.isArray(generation.payload.view.lineHints));
  await waitFor(old, is('hex:update'), 'hex:update du client ancien');

  // Un drapeau : un delta pour le récent, une vue complète pour l'ancien.
  const closed = generation.payload.view.grid.flat().find(cell => cell.active && !cell.revealed);
  recent.client.emit('hex:flag', { roomId, col: closed.col, row: closed.row, mark: 1 });
  const delta = await waitFor(recent, is('hex:delta'), 'hex:delta');
  assert.equal(delta.payload.rev, 1);
  assert.deepEqual(delta.payload.changes, [{ col: closed.col, row: closed.row, active: true, revealed: false, flagged: true }]);
  await waitFor(old, p => p.event === 'hex:update' && p.payload.view.grid[closed.col][closed.row].flagged === true, 'vue complète du client ancien');
  assert.equal(count(old, 'hex:delta'), 0);
  assert.equal(count(recent, 'hex:update'), 1, 'une seule vue complète pour le client récent (la génération)');

  // Resync demandé par le client récent : vue complète avec la révision courante.
  recent.client.emit('hex:resync', { roomId });
  await waitFor(recent, e => e.event === 'hex:update' && e.payload.rev === 1, 'hex:update de resync');
});

test('Versus : deltas pour le client récent, état complet pour l’autre, resync sur le vrai transport', { skip }, async () => {
  const recent = connect('recent', 'CCCC', { deltas: true });
  const old = connect('ancien', 'DDDD', { deltas: false });
  await Promise.all([connected(recent), connected(old)]);

  recent.client.emit('versus:create_room', {
    gameType: 'minesweeper', style: 'full', format: 'rounds', rounds: 3,
    minesweeperConfig: { difficulty: 'custom', rows: 9, cols: 9, mines: 8, hp: 3, scansAvailable: 1, noGuess: false },
  });
  const lobby = await waitFor(recent, is('versus:lobby_state'), 'versus:lobby_state');
  const { roomId } = lobby.payload;
  old.client.emit('versus:join_room', { roomId });
  await waitFor(old, is('versus:lobby_state', p => p.players.length === 2), 'invité dans le lobby');
  recent.client.emit('versus:start', { roomId });
  const start = await waitFor(recent, is('versus:match_start'), 'match_start du récent');
  const oldStart = await waitFor(old, is('versus:match_start'), 'match_start de l’ancien');
  assert.equal(start.payload.rev, 0);
  assert.ok(!('rev' in oldStart.payload));
  assert.ok(start.payload.opponent, 'la progression adverse est présente dès le lancement');
  assert.equal(start.payload.opponent.boardIndex, 0);
  assert.ok(oldStart.payload.opponent);

  // Départ synchronisé : chaque joueur clique sa case de départ.
  recent.client.emit('versus:ms_click', { roomId, ...start.payload.state.startCell });
  old.client.emit('versus:ms_click', { roomId, ...oldStart.payload.state.startCell });
  const go = await waitFor(recent, is('versus:start_sync_go'), 'start_sync_go');
  assert.equal(go.payload.rev, 0);
  await waitFor(old, is('versus:start_sync_go'), 'start_sync_go de l’ancien');

  // Un drapeau sur une case fermée du joueur récent.
  const closed = go.payload.state.grid.flat().find(cell => !cell.isOpen);
  recent.client.emit('versus:ms_flag', { roomId, x: closed.x, y: closed.y, mark: 1 });
  const delta = await waitFor(recent, is('versus:delta'), 'versus:delta');
  assert.equal(delta.payload.rev, 1);
  assert.equal(delta.payload.boardIndex, 0);
  assert.deepEqual(delta.payload.changes, [{ x: closed.x, y: closed.y, isOpen: false, flag: 1, scanned: null }]);
  assert.equal(count(recent, 'versus:state_update'), 0);

  // Le client ancien joue : état complet, sans rev ni delta.
  const oldClosed = oldStart.payload.state.grid.flat().find(cell => !cell.isOpen);
  old.client.emit('versus:ms_flag', { roomId, x: oldClosed.x, y: oldClosed.y, mark: 1 });
  const full = await waitFor(old, is('versus:state_update'), 'versus:state_update de l’ancien');
  assert.ok(!('rev' in full.payload));
  assert.equal(count(old, 'versus:delta'), 0);

  // Resync du client récent : état complet avec la révision courante.
  recent.client.emit('versus:resync', { roomId });
  const resync = await waitFor(recent, is('versus:state_update'), 'versus:state_update de resync');
  assert.equal(resync.payload.rev, 1);
  assert.equal(resync.payload.state.grid[closed.y][closed.x].flag, 1);
});
