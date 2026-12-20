// Non-régression de la revue adverse sur la synchronisation local-first (handlers/sync.js, handoff.js)
// et la validation des plateaux importés (engine/compactBoard.js).
const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { rooms, getRoomByGameId } = require('../rooms');
const { createGame } = require('../engine/msJournal');
const { compactBoard, snapshot, loadSnapshot, MAX_LEVEL } = require('../engine/compactBoard');
const { stateHash } = require('../engine/stateHash');

const writes = [];
let sqlDelay = null;
require('../db').db = {
  select: () => ({ from: () => ({ where: async () => [] }) }),
  update: () => ({
    set: (fields) => ({
      where: async () => {
        if (sqlDelay) await sqlDelay;
        writes.push(fields);
      },
    }),
  }),
};
require('../workers/pool').runTask = () => Promise.reject(new Error('pas de worker'));
const { registerSyncHandlers, MAX_CLIENT_ROOMS_PER_ACCOUNT } = require('../handlers/sync');
const { registerMinesweeperHandlers } = require('../handlers/minesweeper');

const config = { difficulty: 'easy', mode: 'classic', hp: 3 };
const params = { gameId: 'g1', writer: 'tab', kind: 'ms', config };
const sockets = new Map();

// Même socket factice que tests/sync.test.js ; `probe` règle la réponse (et son délai) à sync:probe.
function setup(id = 'host', account = 'host') {
  const events = [];
  const listeners = {};
  const socket = {
    id,
    userAccount: { pseudo: account, tag: 'A' },
    rooms: new Set([id]),
    connected: true,
    probe: async () => true,
    timeout() {
      return { emitWithAck: () => socket.probe() };
    },
    join(r) {
      this.rooms.add(r);
    },
    leave(r) {
      this.rooms.delete(r);
    },
    emit: (name, payload) => events.push({ name, payload }),
    on: (event, fn) => {
      listeners[event] = fn;
    },
  };
  const ctx = { accKey: (p) => p, notifyFriendsAboutMe() {}, getDifficultyPreset: () => ({ rows: 10, cols: 10, mines: 15 }) };
  sockets.set(id, socket);
  const io = { to: () => ({ emit: socket.emit }), sockets: { sockets } };
  registerSyncHandlers(io, socket, ctx);
  registerMinesweeperHandlers(io, socket, ctx);
  const request = (event, data) =>
    new Promise((resolve) => listeners['sync:' + event]({ ...params, ...data }, resolve));
  return { events, listeners, request, socket };
}

afterEach(() => {
  rooms.clear();
  sockets.clear();
  writes.length = 0;
  sqlDelay = null;
});

const generated = (cfg = config, seed = 7) => {
  const g = createGame(cfg);
  g.generateNoGuess(1, 1, { seed });
  g.start = [1, 1];
  return g;
};

// Partie Infini au niveau 2 (plateau suivant réellement généré), pour des checkpoints de niveau > 1.
const infinite = { ...config, mode: 'infinite' };
function levelTwo() {
  const g = generated(infinite);
  g.initializeNextLevel(g.grid.at(-1).map((c) => ({ ...c, isOpen: true, flag: 0 })), { seed: 3 });
  Object.assign(g, { level: 2, start: null });
  return g;
}
const atLevel = (seq, level) => {
  const base = snapshot(levelTwo(), seq);
  return { ...base, counters: { ...base.counters, level } };
};

test('plateau inventé : zéro mine, cases données hors repli, niveau ou scan impossibles refusés', () => {
  const game = createGame(config);
  // Grille vide « générée » avec départ (1,1) : victoire au premier clic si elle était acceptée.
  const empty = compactBoard(game, [1, 1]);
  assert.throws(() => loadSnapshot(createGame(config), { ...snapshot(game, 1), board: empty }), /Plateau invalide/);
  const real = generated();
  const base = snapshot(real, 1);
  assert.doesNotThrow(() => loadSnapshot(createGame(config), base));
  const noGuessOff = { ...config, noGuess: false };
  const givenIndex = real.grid.flat().findIndex((c) => !c.isMine && !c.isOpen);
  const givenMarks = base.marks.map((m, i) => (i === givenIndex ? 4 : m));
  const given = { ...base, marks: givenMarks, board: { ...base.board, given: [givenIndex] } };
  assert.doesNotThrow(() => loadSnapshot(createGame(config), given), 'repli No-Guess légitime');
  assert.throws(() => loadSnapshot(createGame(noGuessOff), given), /Plateau invalide/);
  assert.doesNotThrow(() => loadSnapshot(createGame(infinite), atLevel(1, MAX_LEVEL)));
  assert.throws(() => loadSnapshot(createGame(infinite), atLevel(1, MAX_LEVEL + 1)), /Plateau invalide/);
  const safeIndex = real.grid.flat().findIndex((c) => !c.isMine && !c.isOpen);
  const marks = [...base.marks];
  marks[safeIndex] = 16; // scan « mine » sur une case sûre
  assert.throws(() => loadSnapshot(createGame(config), { ...base, marks }), /Plateau invalide/);
});

test('les plateaux réels respectent les bornes (premier plateau, repli, Infini, grilles denses)', () => {
  const configs = [
    config,
    { difficulty: 'hardcore', mode: 'infinite', hp: 3 },
    { difficulty: 'custom', rows: 6, cols: 6, mines: 30, mode: 'infinite', hp: 3 },
    { difficulty: 'custom', rows: 8, cols: 8, mines: 40, mode: 'classic', hp: 3, noGuess: false },
  ];
  for (const cfg of configs) {
    for (let seed = 1; seed <= 6; seed++) {
      const g = createGame(cfg);
      const [sx, sy] = [seed % g.cols, (seed * 3) % g.rows];
      if (g.noGuess) g.generateNoGuess(sx, sy, { seed, deadlineMs: 200 });
      else g.generateMines(sx, sy, null, null, () => ((seed * 9301 + 49297) % 233280) / 233280);
      g.start = [sx, sy];
      assert.doesNotThrow(() => loadSnapshot(createGame(cfg), snapshot(g, 1)), `${cfg.difficulty} #${seed}`);
      if (g.mode !== 'infinite') continue;
      const lastRow = g.grid.at(-1).map((c) => ({ ...c, isOpen: true, flag: 0 }));
      g.initializeNextLevel(lastRow, { seed, deadlineMs: 200 });
      g.level = 2;
      g.start = null;
      assert.doesNotThrow(() => loadSnapshot(createGame(cfg), snapshot(g, 2)), `${cfg.difficulty} niveau 2 #${seed}`);
    }
  }
});

test('restore : base sautant des niveaux ou journal invalide → rien n’est créé ni écrit', async () => {
  const { request } = setup();
  assert.deepEqual(await request('restore', { config: infinite, base: atLevel(0, 1000) }), { conflict: 'invalid' });
  const badLog = [{ seq: 1, k: 'f', x: 0.5, y: 0, m: 1 }];
  assert.deepEqual(await request('restore', { log: badLog }), { conflict: 'invalid' });
  assert.equal(rooms.size, 0);
  assert.equal(writes.length, 0);
});

test('push : un checkpoint ne peut pas avancer plus de niveaux que de séquences', async () => {
  const { request } = setup();
  const { roomId } = await request('open', { config: infinite });
  assert.deepEqual(await request('push', { roomId, actions: [], base: atLevel(3, 10) }), { conflict: 'invalid' });
  assert.equal(rooms.get(roomId).lastSeq, 0);
  assert.deepEqual(await request('push', { roomId, actions: [], base: atLevel(3, 2) }), { ackSeq: 3 });
});

test('config normalisée : seuls les champs utiles sont conservés, index par gameId', async () => {
  const { request } = setup();
  const { roomId } = await request('open', { config: { ...config, junk: 'x'.repeat(1000), nested: { a: [1, 2] } } });
  const room = rooms.get(roomId);
  assert.equal(room.config.junk, undefined);
  assert.equal(room.config.nested, undefined);
  assert.equal(stateHash(createGame(room.config)), stateHash(createGame(config)));
  assert.equal(getRoomByGameId('g1'), room);
});

test('changement de partie : l’ancienne adhésion est libérée ; salles locales plafonnées par compte', async () => {
  const { request, socket } = setup();
  const first = await request('open', { gameId: 'a' });
  const second = await request('open', { gameId: 'b' });
  assert.equal(rooms.get(first.roomId).members.size, 0);
  assert.ok(!socket.rooms.has(first.roomId));
  assert.ok(rooms.get(second.roomId).members.has('host'));
  for (let i = 0; i < MAX_CLIENT_ROOMS_PER_ACCOUNT + 2; i++) await request('open', { gameId: 'n' + i });
  const owned = [...rooms.values()].filter((r) => r.hostKey === 'host');
  assert.equal(owned.length, MAX_CLIENT_ROOMS_PER_ACCOUNT);
  // Toutes occupées (autres onglets) : une nouvelle partie est refusée.
  for (const r of owned) r.members.set('other-' + r.id, { accountKey: 'host', role: 'P1' });
  assert.deepEqual(await request('open', { gameId: 'full' }), { conflict: 'limit' });
});

test('reprises concurrentes : la seconde ne peut pas évincer le nouvel hôte qu’elle n’a pas sondé', async () => {
  const old = setup('old');
  const { roomId } = await old.request('open');
  old.socket.probe = () => new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 30));
  const b = setup('b', 'host');
  const c = setup('c', 'host');
  const [rb, rc] = await Promise.all([b.request('restore', { roomId }), c.request('restore', { roomId })]);
  const room = rooms.get(roomId);
  assert.equal(rb.roomId, roomId);
  assert.deepEqual(rc, { conflict: 'writer' }, 'B répond à la sonde de C : il garde la partie');
  assert.equal(room.hostId, 'b');
  assert.deepEqual([...room.members.keys()], ['b']);
  assert.ok(!old.socket.rooms.has(roomId), 'l’ancien hôte quitte aussi la salle Socket.IO');
});

test('reprise : une socket déconnectée pendant la sonde ne devient pas membre', async () => {
  const old = setup('old');
  const { roomId } = await old.request('open');
  old.socket.probe = async () => {
    fresh.socket.connected = false;
    return false;
  };
  const fresh = setup('fresh', 'host');
  assert.deepEqual(await fresh.request('restore', { roomId }), { conflict: 'writer' });
  assert.ok(!rooms.get(roomId).members.has('fresh'));
});

test('push et transfert sérialisés : la présence SQL lente ne laisse pas passer le transfert', async () => {
  const host = setup();
  const { roomId } = await host.request('open');
  const room = rooms.get(roomId);
  let release;
  sqlDelay = new Promise((r) => (release = r));
  const g = generated();
  const gen = { seq: 1, k: 'gen', x: 1, y: 1, board: compactBoard(g, [1, 1]) };
  const restart = { seq: 2, k: 'r' };
  const pushing = host.request('push', { roomId, actions: [gen, restart] });
  room.transfer = { finish() {} };
  const handing = host.request('handoff', { roomId, lastSeq: 2, hash: stateHash(createGame(config)) });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(room.authority, 'client', 'le transfert attend la fin du push');
  release();
  assert.deepEqual(await pushing, { ackSeq: 2 });
  assert.deepEqual(await handing, { authority: 'server' });
  assert.equal(room.gameNo, 2, 'le restart du journal change l’identité de la partie');
});

test('snapshot au transfert : la disposition des mines fixée par le journal ne peut pas être remplacée', async () => {
  const host = setup();
  const { roomId } = await host.request('open');
  const g = generated();
  const gen = { seq: 1, k: 'gen', x: 1, y: 1, board: compactBoard(g, [1, 1]) };
  await host.request('push', { roomId, actions: [gen] });
  const room = rooms.get(roomId);
  room.transfer = { finish() {} };
  const other = generated(config, 99);
  assert.notEqual(compactBoard(other).mines, compactBoard(room.game).mines);
  const forged = loadSnapshot(createGame(config), snapshot(other, 1));
  const reply = await host.request('snapshot', { roomId, lastSeq: 1, hash: stateHash(forged), ...snapshot(forged, 1) });
  assert.deepEqual(reply, { conflict: 'invalid' });
  assert.equal(room.authority, 'client');
});
