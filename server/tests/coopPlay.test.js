// Coop Démineur local-first : protocole coop:* (actions numérotées, état du serveur), anciennes et récentes sockets
// mêlées, et retour de l'hôte en solo au départ du partenaire.
const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
require('../db').db = {
  select: () => ({ from: () => ({ where: async () => [] }) }),
  update: () => ({ set: () => ({ where: async () => {} }) }),
};
const pool = require('../workers/pool');
const Game = require('../gameLogic');

function generate(type, { config: c, start, lastRow }) {
  const game = new Game(c.rows, c.cols, c.minesCount, c.mode, c.hp, c.difficulty, c.customScans, c.allowLying,
    c.lyingChance, { infiniteOptions: c.infiniteOptions, noGuess: c.noGuess });
  game.initializeEmptyGrid();
  const meta = type === 'ms:generate'
    ? game.generateNoGuess(start.x, start.y, { seed: 13 })
    : game.initializeNextLevel(lastRow, { seed: 43, noGuess: c.noGuess });
  return { grid: game.grid, minesCount: game.minesCount, meta };
}
const worker = async (type, payload) => generate(type, payload);
let runWorker = worker;
pool.runTask = (...args) => runWorker(...args);

const { createFakeNetwork } = require('./helpers/fakeNetwork');
const { registerMinesweeperHandlers } = require('../handlers/minesweeper');
const { registerSyncHandlers } = require('../handlers/sync');
const { rooms, leaveAllRooms } = require('../rooms');
const { engineVersion } = require('../engine/version');
const { toGridView } = require('../views');
const { compactBoard, loadSnapshot, snapshot } = require('../engine/compactBoard');
const { unpackMs, applyCounters } = require('../engine/boardWire');
const { applyOp } = require('../engine/coopOps');
const { createGame, replay } = require('../engine/msJournal');
const { stateHash } = require('../engine/stateHash');

afterEach(() => {
  rooms.clear();
  runWorker = worker;
});

const ctx = {
  accKey: (p, t) => `${p}#${t}`,
  notifyFriendsAboutMe() {},
  getDifficultyPreset: () => ({ rows: 10, cols: 10, mines: 15 }),
};

function network() {
  const net = createFakeNetwork();
  let clock = 0;
  const context = { ...ctx, now: () => (clock += 2000) };
  net.join = (id, { recent = false, account = { pseudo: id, tag: 'A' } } = {}) => {
    const socket = net.connect(id, {
      account,
      handlers: [registerSyncHandlers, registerMinesweeperHandlers]
        .map((register) => (io, s) => register(io, s, context)),
    });
    socket.handshake.auth = recent ? { deltas: 1, board: engineVersion() } : { deltas: 1 };
    return socket;
  };
  return net;
}

const last = (socket, name) => socket.events(name).at(-1)?.payload;
const send = (socket, event, data) => new Promise((resolve) => socket.receive(event, data, resolve));

// Réplique construite comme le client : plateau et compteurs du dernier coop:state, puis les coop:op.
function replica(state) {
  const c = state.meta.config;
  const game = new Game(c.rows, c.cols, c.minesCount, c.mode, c.hp, c.difficulty, c.customScans, c.allowLying,
    c.lyingChance, { infiniteOptions: c.infiniteOptions, noGuess: c.noGuess });
  game.grid = unpackMs(state.wire).grid;
  return applyCounters(game, state.counters);
}

function follow(socket) {
  let state;
  let game;
  let rev;
  for (const { event, payload } of socket.events('coop:state').concat(socket.events('coop:op'))
    .sort((a, b) => a.payload.rev - b.payload.rev)) {
    if (event === 'coop:state') [state, game, rev] = [payload, replica(payload), payload.rev];
    else {
      assert.equal(payload.rev, rev + 1, 'révisions contiguës');
      rev = payload.rev;
      applyOp(game, payload);
    }
  }
  return { state, game };
}

// Salle Démineur tenue par le serveur : un joueur récent, un ancien.
async function msRoom(config = {}, { recent = true } = {}) {
  const net = network();
  const a = net.join('a', { recent });
  await a.receive('create_room', { difficulty: 'easy', mode: 'classic', hp: 3, ...config });
  const roomId = last(a, 'room_created');
  const b = net.join('b');
  await b.receive('join_room', roomId);
  return { net, a, b, roomId, room: rooms.get(roomId) };
}

// Numérote les actions d'un client récent avec le b et le l qu'il a vus.
function player(socket, cid) {
  let n = 0;
  const self = {
    state: () => last(socket, 'coop:state'),
    action(k, x, y, extra = {}) {
      const { roomId } = self.state();
      const room = rooms.get(roomId);
      return { n: ++n, b: room.coop.b, l: room.coop.l, k, x, y, ...extra };
    },
    play: (...actions) => send(socket, 'coop:play', { roomId: self.state().roomId, cid, actions }),
    do: (k, x, y, extra) => self.play(self.action(k, x, y, extra)),
  };
  return self;
}

// Plateau généré comme le ferait le worker du client, au format du journal.
function clientBoard(game, x, y) {
  const c = game;
  const copy = createGame({ difficulty: c.difficulty, mode: c.mode, hp: c.initialHp, noGuess: c.noGuess });
  copy.generateNoGuess(x, y, { seed: 99 });
  return compactBoard(copy, [x, y]);
}

const cells = (game) => game.grid.flat();

test('adhésion : coop:state pour une socket récente, init_game pour une ancienne', async () => {
  const { a, b, roomId, room } = await msRoom();
  assert.equal(a.events('init_game').length, 0);
  const state = last(a, 'coop:state');
  assert.deepEqual({ roomId: state.roomId, reason: state.reason, role: state.role, rev: state.rev, l: state.l },
    { roomId, reason: 'join', role: 'P1', rev: 0, l: null });
  assert.deepEqual(state.seen, {});
  assert.equal(state.b, room.coop.b);
  assert.equal(b.events('coop:state').length, 0);
  assert.equal(last(b, 'init_game').roomId, roomId);
});

test('doublon, trou, mauvais b, mauvais l : ignorés ou redemandés, personne ne perd de vie', async () => {
  const { a, room } = await msRoom();
  const me = player(a, 'c1');
  const game = () => room.game;
  const flag = me.action('f', 0, 0, { mark: 1 });
  assert.deepEqual(await me.play(flag), { n: 1, rev: 1 });
  assert.equal(game().grid[0][0].flag, 1);
  room.game.grid[0][0].flag = 0;
  assert.deepEqual(await me.play(flag), { n: 1, rev: 1 }, 'doublon');
  assert.equal(game().grid[0][0].flag, 0);
  const second = me.action('f', 1, 0, { mark: 1 });
  const third = me.action('f', 2, 0, { mark: 1 });
  assert.deepEqual(await me.play(third), { need: 2 });
  assert.equal(game().grid[0][2].flag, 0);
  assert.deepEqual(await me.play(second, third), { n: 3, rev: 3 });
  assert.equal(game().grid[0][2].flag, 1);

  const stale = me.action('f', 3, 0, { mark: 1 });
  assert.deepEqual(await me.play({ ...stale, b: stale.b - 1 }), { n: 4, rev: 3 }, 'mauvais b : compté, ignoré');
  assert.equal(game().grid[0][3].flag, 0);

  await me.do('g', 5, 5, { board: clientBoard(game(), 5, 5) });
  assert.equal(game().isGenerated, true);
  assert.deepEqual(game().start, [5, 5]);
  const mine = cells(game()).find((c) => c.isMine && !c.flag);
  await me.do('c', mine.x, mine.y, { l: 'autre:1' });
  assert.equal(game().hp, 3, 'clic sur une disposition non vue');
  await me.do('f', mine.x, mine.y, { l: 'autre:1', mark: 2 });
  assert.equal(mine.flag, 2, 'les marques passent');
  await me.do('c', mine.x, mine.y);
  assert.equal(game().hp, 2);
});

test('salle mixte : même grille chez le récent (coop:op) et chez l’ancien (événements d’avant)', async () => {
  const { a, b, room, roomId } = await msRoom();
  const me = player(a, 'c1');
  await me.do('g', 4, 4, { board: clientBoard(room.game, 4, 4) });
  assert.equal(last(a, 'coop:state').reason, 'generated');
  assert.equal(last(a, 'coop:state').l, 'c1:1');

  // L'ancien joue des drapeaux, un scan et des clics ; le récent aussi.
  const closed = () => cells(room.game).filter((c) => !c.isOpen);
  const safe = () => closed().filter((c) => !c.isMine && !c.flag);
  await b.receive('flag_cell', { roomId, x: closed()[0].x, y: closed()[0].y });
  await me.do('f', closed()[1].x, closed()[1].y, { mark: 2 });
  await b.receive('click_cell', { roomId, x: safe()[0].x, y: safe()[0].y });
  await me.do('c', safe().at(-1).x, safe().at(-1).y);
  const mine = closed().find((c) => c.isMine);
  await b.receive('click_cell', { roomId, x: mine.x, y: mine.y });

  const { game } = follow(a);
  assert.deepEqual(toGridView(game), toGridView(room.game));
  assert.equal(game.hp, room.game.hp);
  assert.equal(a.events('update_grid').length + a.events('explosion').length, 0, 'rien de l’ancien protocole');

  const view = toGridView(last(b, 'init_game').grid.map((row) => row.map((c) => ({ ...c }))));
  const legacy = last(b, 'init_game').grid;
  assert.ok(view);
  for (const { payload } of b.events('update_grid')) for (const cell of payload) legacy[cell.y][cell.x] = cell;
  assert.deepEqual(legacy, toGridView(room.game));
  assert.equal(last(b, 'explosion').hp, room.game.hp);
  assert.equal(b.events('coop:op').length + b.events('coop:state').length, 0);
});

test('deux clics simultanés sur la même mine coûtent deux vies', async () => {
  const { net, a, room, roomId } = await msRoom();
  const c = net.join('c', { recent: true });
  await c.receive('join_room', roomId);
  const one = player(a, 'c1');
  const two = player(c, 'c2');
  await one.do('g', 4, 4, { board: clientBoard(room.game, 4, 4) });
  const mine = cells(room.game).find((cell) => cell.isMine);
  const first = one.action('c', mine.x, mine.y);
  const other = two.action('c', mine.x, mine.y);
  await one.play(first);
  await two.play(other);
  assert.equal(room.game.hp, 1);
  assert.equal(follow(a).game.hp, 1);
  assert.equal(follow(c).game.hp, 1);
});

test('g : la première génération gagne, la seconde et un plateau falsifié sont ignorés', async () => {
  const { net, a, room, roomId } = await msRoom();
  const c = net.join('c', { recent: true });
  await c.receive('join_room', roomId);
  const one = player(a, 'c1');
  const two = player(c, 'c2');
  const board = clientBoard(room.game, 4, 4);
  await two.do('g', 4, 4, { board: { ...board, rows: 3 } });
  assert.equal(room.game.isGenerated, false);
  await one.do('f', 0, 0, { mark: 1 });
  const loser = two.action('g', 2, 2, { board: clientBoard(room.game, 2, 2) });
  await one.do('g', 4, 4, { board });
  const { mines } = compactBoard(room.game);
  const rev = room.coop.rev;
  await two.play(loser);
  assert.equal(compactBoard(room.game).mines, mines);
  assert.equal(room.coop.rev, rev);
  assert.equal(room.game.grid[0][0].flag, 1, 'marque du partenaire conservée');
  assert.deepEqual(toGridView(follow(c).game), toGridView(room.game));
});

test('g gagne sur la génération serveur demandée par un ancien, dont le résultat est jeté', async () => {
  const { a, b, room, roomId } = await msRoom();
  let release;
  runWorker = (type, payload) => new Promise((resolve) => {
    release = () => resolve(generate(type, payload));
  });
  const click = b.receive('click_cell', { roomId, x: 1, y: 1 });
  assert.equal(room.game.pending, true);
  const me = player(a, 'c1');
  await me.do('g', 6, 6, { board: clientBoard(room.game, 6, 6) });
  const { mines } = compactBoard(room.game);
  release();
  await click;
  assert.equal(compactBoard(room.game).mines, mines);
  assert.equal(room.game.pending, false);
  assert.equal(a.events('coop:state').filter((e) => e.payload.reason === 'generated').length, 1);
  const legacy = last(b, 'init_game').grid;
  for (const { payload } of b.events('update_grid')) for (const cell of payload) legacy[cell.y][cell.x] = cell;
  assert.deepEqual(legacy, toGridView(room.game));
});

test('un ancien clique en premier : coop:state generated, game.start renseigné', async () => {
  const { a, b, room, roomId } = await msRoom();
  await b.receive('click_cell', { roomId, x: 3, y: 2 });
  assert.deepEqual(room.game.start, [3, 2]);
  assert.equal(last(a, 'coop:state').reason, 'generated');
  assert.equal(a.events('board_generating').length, 0);
  assert.deepEqual(toGridView(follow(a).game), toGridView(room.game));
});

test('victoire classique : un clic sur mine ne coûte plus rien, ancien et récent', async () => {
  const { a, b, room, roomId } = await msRoom();
  const me = player(a, 'c1');
  await me.do('g', 4, 4, { board: clientBoard(room.game, 4, 4) });
  for (const cell of cells(room.game).filter((c) => !c.isMine)) {
    if (!cell.isOpen) await me.do('c', cell.x, cell.y);
  }
  assert.equal(room.game.checkWin(), true);
  assert.equal(b.events('game_win').length, 1);
  const mine = cells(room.game).find((c) => c.isMine);
  await me.do('c', mine.x, mine.y);
  await b.receive('click_cell', { roomId, x: mine.x, y: mine.y });
  assert.equal(room.game.hp, 3);
});

test('niveau suivant : b avance, état complet, actions de l’ancien plateau ignorées', async () => {
  const { a, b, room } = await msRoom({ mode: 'infinite' });
  const me = player(a, 'c1');
  await me.do('g', 4, 4, { board: clientBoard(room.game, 4, 4) });
  const before = room.coop.b;
  const mine = cells(room.game).find((c) => c.isMine);
  const stale = [];
  for (const cell of cells(room.game).filter((c) => !c.isMine && !c.isOpen)) {
    if (room.coop.b !== before) break;
    await me.do('c', cell.x, cell.y);
  }
  stale.push({ n: me.action('c', 0, 0).n, b: before, l: 'c1:1', k: 'c', x: mine.x, y: mine.y });
  await me.play(...stale);
  assert.equal(room.coop.b, before + 1);
  assert.equal(room.game.hp, 3);
  const state = last(a, 'coop:state');
  assert.equal(state.reason, 'level');
  assert.equal(state.counters.level, 2);
  assert.ok(state.rewards);
  assert.equal(room.game.start, null);
  assert.equal(last(b, 'level_complete').level, 2);
  assert.deepEqual(toGridView(follow(a).game), toGridView(room.game));
});

test('rejouer : b avance, un double rejouer ne remet pas à zéro la nouvelle partie', async () => {
  const { net, a, b, room, roomId } = await msRoom();
  const c = net.join('c', { recent: true });
  await c.receive('join_room', roomId);
  const one = player(a, 'c1');
  const two = player(c, 'c2');
  const again = two.action('r');
  await one.do('r');
  const fresh = room.game;
  assert.equal(last(a, 'coop:state').reason, 'restart');
  assert.equal(last(b, 'init_game').gameId, 2);
  await one.do('f', 0, 0, { mark: 1 });
  await two.play(again);
  assert.equal(room.game, fresh);
  assert.equal(fresh.grid[0][0].flag, 1);
  await b.receive('restart_game', { roomId });
  assert.equal(last(c, 'coop:state').reason, 'restart');
  assert.notEqual(room.game, fresh);
});

test('coop:resync renvoie l’état, une socket non membre ou ancienne est refusée', async () => {
  const { net, a, b, room, roomId } = await msRoom();
  a.drain();
  await a.receive('coop:resync', { roomId });
  assert.equal(last(a, 'coop:state').reason, 'resync');
  const outsider = net.join('z', { recent: true });
  const data = { roomId, cid: 'z', actions: [{ n: 1, b: room.coop.b, k: 'f', x: 0, y: 0, mark: 1 }] };
  assert.deepEqual(await send(outsider, 'coop:play', data), { error: 'FORBIDDEN' });
  assert.deepEqual(await send(b, 'coop:play', data), { error: 'FORBIDDEN' });
  assert.equal(room.game.grid[0][0].flag, 0);
});

// --- Transfert et reprise (serveur redémarré) ---

const msConfig = { difficulty: 'easy', mode: 'classic', hp: 3 };
const syncBase = { gameId: 'g1', writer: 'tab', kind: 'ms', config: msConfig };

test('transfert : coop:state avant sync:authority, aucun sync:confirmed pour un hôte récent', async () => {
  const net = network();
  const host = net.join('a', { recent: true });
  const { roomId } = await send(host, 'sync:open', syncBase);
  const guest = net.join('b', { recent: true });
  host.drain();
  const joined = guest.receive('join_room', roomId);
  const game = createGame(msConfig);
  assert.deepEqual(
    await send(host, 'sync:handoff', { gameId: 'g1', writer: 'tab', roomId, lastSeq: 0, hash: stateHash(game) }),
    { authority: 'server' });
  await joined;
  const order = host.inbox.map((e) => e.event).filter((e) => e === 'coop:state' || e === 'sync:authority');
  assert.deepEqual(order, ['coop:state', 'sync:authority']);
  assert.equal(guest.events('init_game').length, 0);
  assert.equal(last(guest, 'coop:state').role, 'P2');
  await player(guest, 'c2').do('f', 0, 0, { mark: 1 });
  assert.equal(last(host, 'coop:op').seq, 1);
  assert.equal(host.events('sync:confirmed').length, 0);
  // Départ du partenaire : retour en solo, le numéro de séquence compte les actions de la coop.
  await guest.receive('leave_room', roomId);
  assert.equal(last(host, 'sync:authority').authority, 'client');
  assert.equal(last(host, 'sync:authority').seq, 1);
  assert.equal(rooms.get(roomId).lastSeq, 1);
});

test('serveur redémarré : la salle reprend son code avec la base du client', async () => {
  const net = network();
  const host = net.join('a', { recent: true });
  const game = createGame(msConfig);
  applyOp(game, { k: 'g', x: 4, y: 4, board: clientBoard(game, 4, 4) });
  const base = snapshot(game, 7);
  const reply = await send(host, 'sync:restore', { ...syncBase, roomId: 'ABC123', base, log: [] });
  assert.deepEqual({ roomId: reply.roomId, ackSeq: reply.ackSeq, authority: reply.authority },
    { roomId: 'ABC123', ackSeq: 7, authority: 'client' });
  assert.equal(stateHash(rooms.get('ABC123').game), stateHash(game));
  // Code déjà pris ou mal formé : un autre est attribué.
  const third = net.join('t', { recent: true });
  const taken = await send(third, 'sync:restore', { ...syncBase, gameId: 'g2', roomId: 'ABC123' });
  assert.notEqual(taken.roomId, 'ABC123');
  const malformed = await send(third, 'sync:restore', { ...syncBase, gameId: 'g3', roomId: '__proto__' });
  assert.match(malformed.roomId, /^[0-9A-F]{6}$/);
  const array = await send(third, 'sync:restore', { ...syncBase, gameId: 'g4', roomId: ['ABCDEF'] });
  assert.equal(typeof array.roomId, 'string');
});

test('invité coupé pendant le transfert : l’hôte repasse aussitôt en solo', async () => {
  const net = network();
  const host = net.join('a', { recent: true });
  const { roomId } = await send(host, 'sync:open', syncBase);
  const guest = net.join('b', { recent: true });
  const joined = guest.receive('join_room', roomId);
  guest.disconnected = true;
  await send(host, 'sync:handoff', { gameId: 'g1', writer: 'tab', roomId, lastSeq: 0, hash: stateHash(createGame(msConfig)) });
  await joined;
  assert.equal(rooms.get(roomId).authority, 'client');
  assert.equal(last(host, 'sync:authority').authority, 'client');
});

// --- Le partenaire s'en va : l'hôte rejoue en solo, sur le même plateau ---

// Partie solo de l'hôte (premier clic journalisé), puis un partenaire arrive : transfert au serveur.
async function transferred({ config = msConfig, recentHost = true } = {}) {
  const net = network();
  const host = net.join('a', { recent: recentHost });
  const { roomId } = await send(host, 'sync:open', { ...syncBase, config });
  const game = createGame(config);
  const first = { seq: 1, t: 0, k: 'gen', x: 4, y: 4, board: clientBoard(game, 4, 4) };
  await replay(game, first);
  await send(host, 'sync:push', { gameId: 'g1', writer: 'tab', roomId, actions: [first] });
  const guest = net.join('b', { recent: true });
  const join = async () => {
    const joined = guest.receive('join_room', roomId);
    await send(host, 'sync:handoff', { gameId: 'g1', writer: 'tab', roomId, lastSeq: 1, hash: stateHash(game) });
    await joined;
  };
  await join();
  return { net, host, guest, roomId, room: rooms.get(roomId), game };
}

const released = (host) => host.events('sync:authority').filter((e) => e.payload.authority === 'client');
const playBy = (socket, roomId, cid) => send(socket, 'coop:play', { roomId, cid, actions: [] });
const settle = () => new Promise((resolve) => setImmediate(resolve));

test('partenaire parti : l’hôte reprend la main en plein plateau, tel quel, et son journal repart de là', async () => {
  const { host, guest, room, roomId, game } = await transferred();
  assert.equal(stateHash(room.game), stateHash(game), 'à l’arrivée du partenaire : plateau et progression conservés');
  assert.deepEqual(last(host, 'coop:state').meta.start, [4, 4]);
  const partner = player(guest, 'c2');
  const closed = () => cells(room.game).filter((c) => !c.isOpen);
  const mine = closed().find((c) => c.isMine);
  await partner.do('c', mine.x, mine.y);
  await partner.do('f', closed().at(-1).x, closed().at(-1).y, { mark: 2 });
  assert.equal(released(host).length, 0);
  await guest.receive('leave_room', roomId);

  const [{ payload }] = released(host);
  assert.equal(payload.seq, 3, 'premier clic + deux actions de coop');
  const solo = loadSnapshot(createGame(msConfig), payload.base);
  assert.deepEqual(toGridView(solo), toGridView(room.game));
  assert.equal(solo.hp, 2);
  assert.deepEqual(await playBy(host, roomId, 'c1'), { error: 'FORBIDDEN' });

  const cell = cells(solo).find((c) => !c.isOpen && !c.isMine && !c.flag);
  const next = { seq: 4, t: 1, k: 'c', x: cell.x, y: cell.y };
  await replay(solo, next);
  const reply = await send(host, 'sync:push', { gameId: 'g1', writer: 'tab', roomId, actions: [next] });
  assert.equal(reply.ackSeq, 4);
  assert.equal(stateHash(room.game), stateHash(solo));
});

test('coupure du partenaire : la coop tient 30 s, puis l’hôte repasse en solo', async (t) => {
  const { net, host, guest, room } = await transferred();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  leaveAllRooms(net.io, guest.id);
  t.mock.timers.tick(29999);
  assert.equal(released(host).length, 0);
  assert.equal(room.authority, 'server');
  t.mock.timers.tick(1);
  assert.equal(released(host).length, 1);
  assert.equal(room.authority, 'client');
});

test('partenaire revenu à temps, ou niveau fini pendant sa coupure : la coop continue', async (t) => {
  const { net, host, guest, room, roomId } = await transferred();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  leaveAllRooms(net.io, guest.id);
  const me = player(host, 'c1');
  await me.do('r'); // frontière (rejouer) avec l’hôte seul, mais le partenaire peut encore revenir
  assert.equal(released(host).length, 0);
  t.mock.timers.tick(5000);
  const back = net.join('b2', { recent: true, account: { pseudo: 'b', tag: 'A' } });
  await back.receive('join_room', roomId);
  t.mock.timers.tick(60000);
  assert.equal(released(host).length, 0);
  assert.equal(room.authority, 'server');
  assert.equal(last(back, 'coop:state').reason, 'join');
});

test('hôte absent quand le partenaire part : solo à sa reconnexion, après l’état de la coop', async () => {
  const { net, host, guest, room, roomId } = await transferred();
  leaveAllRooms(net.io, host.id);
  await guest.receive('leave_room', roomId);
  assert.equal(room.authority, 'server');
  const back = net.join('a2', { recent: true, account: { pseudo: 'a', tag: 'A' } });
  const reply = await send(back, 'sync:restore', { ...syncBase, roomId, log: [] });
  assert.equal(reply.authority, 'client');
  assert.deepEqual(back.inbox.filter((e) => ['coop:state', 'sync:authority'].includes(e.event))
    .map((e) => e.payload.authority ?? e.event), ['coop:state', 'server', 'client']);
});

test('hôte d’un autre moteur : règle d’avant, le retour en solo attend une frontière', async () => {
  const { host, guest, room, roomId } = await transferred({ recentHost: false });
  await guest.receive('leave_room', roomId);
  assert.equal(released(host).length, 0);
  assert.equal(room.authority, 'server');
});

test('hôte d’un autre moteur : partenaire coupé, la frontière lui rend la main sans délai, comme avant', async () => {
  const { net, host, guest, roomId } = await transferred({ recentHost: false });
  leaveAllRooms(net.io, guest.id);
  await host.receive('restart_game', { roomId });
  assert.equal(released(host).length, 1);
});

test('partenaire parti pendant la préparation du niveau : solo dès que le niveau est installé', async () => {
  let release;
  const config = { ...msConfig, mode: 'infinite' };
  runWorker = (type, payload) => new Promise((resolve) => { release = () => resolve(generate(type, payload)); });
  const { host, guest, room, roomId } = await transferred({ config });
  const partner = player(guest, 'c2');
  for (const cell of cells(room.game).filter((c) => !c.isMine)) {
    if (!room.game.pending && !cell.isOpen) await partner.do('c', cell.x, cell.y);
  }
  assert.equal(room.game.pending, true);
  await guest.receive('leave_room', roomId);
  assert.equal(released(host).length, 0);
  release();
  await settle();
  await settle();
  const [{ payload }] = released(host);
  assert.equal(payload.base.counters.level, 2);
  const solo = loadSnapshot(createGame(config), payload.base);
  assert.deepEqual(toGridView(solo), toGridView(room.game));
});
