// Coop Démineur chez le client (engine/coopClient.ts) contre les vrais handlers du serveur : latence, coupures,
// messages perdus, clics simultanés, rejouer et changements de niveau (convergence, « au plus une fois »), arrivée et
// départ du partenaire sur la partie solo de l'hôte. COOP_RUNS=n pour fouiller davantage.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const SERVER = fileURLToPath(new URL('../../server/', import.meta.url));
// Déploiement « client/ seul » (Vercel) : pas de serveur à qui parler.
const skip = existsSync(SERVER) ? false : 'dépôt partiel (server/ absent)';
globalThis.window ??= { addEventListener() {}, removeEventListener() {} };

const copy = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
let server = {};
if (!skip) {
  require(`${SERVER}db`).db = {
    select: () => ({ from: () => ({ where: async () => [] }) }),
    update: () => ({ set: () => ({ where: async () => {} }) }),
  };
  const Game = require(`${SERVER}gameLogic`);
  const { createRng, randInt } = require(`${SERVER}rng`);
  // Le worker, serveur comme navigateur, exécuté sur place.
  let seeds = 0;
  const worker = (type, payload) => {
    const { config: c, start, lastRow } = payload;
    const game = new Game(c.rows, c.cols, c.minesCount, c.mode, c.hp, c.difficulty, c.customScans, c.allowLying,
      c.lyingChance, { infiniteOptions: c.infiniteOptions, noGuess: c.noGuess });
    game.initializeEmptyGrid();
    const meta = type === 'ms:generate'
      ? game.generateNoGuess(start.x, start.y, { seed: ++seeds, maxAttempts: 2 })
      : game.initializeNextLevel(lastRow, { seed: ++seeds, noGuess: false });
    return { grid: game.grid, minesCount: game.minesCount, meta };
  };
  require(`${SERVER}workers/pool`).runTask = async (type, payload) => worker(type, payload);
  const { registerMinesweeperHandlers } = require(`${SERVER}handlers/minesweeper`);
  const { registerSyncHandlers } = require(`${SERVER}handlers/sync`);
  const { rooms, leaveAllRooms } = require(`${SERVER}rooms`);
  const { engineVersion } = require(`${SERVER}engine/version`);
  const { toGridView } = require(`${SERVER}views`);
  server = {
    Game, worker, rooms, leaveAllRooms, createRng, randInt, engineVersion, toGridView,
    handlers: [registerSyncHandlers, registerMinesweeperHandlers],
  };
}

const { CoopClient } = skip ? {} : await import('../src/engine/coopClient.ts');

// --- Serveur : sockets et salles Socket.IO, livraison confiée au réseau du test ---
function createServer(now) {
  const sockets = new Map();
  const ioRooms = new Map();
  const ops = []; // diffusions coop:op, une entrée par envoi
  let ids = 0;
  const expand = (target) => {
    const found = new Set();
    for (const name of Array.isArray(target) ? target : [target]) for (const id of ioRooms.get(name) ?? []) found.add(id);
    return found;
  };
  const deliver = (targets, event, payload) => {
    if (event === 'coop:op') ops.push(payload);
    for (const id of targets) sockets.get(id)?.emit(event, payload);
  };
  const io = { sockets: { sockets, adapter: { rooms: ioRooms } }, to: (t) => ({ emit: (e, p) => deliver(expand(t), e, p) }) };
  const ctx = {
    accKey: (p, t) => `${p}#${t}`, notifyFriendsAboutMe() {}, now,
    getDifficultyPreset: () => ({ rows: 9, cols: 9, mines: 10 }),
  };

  function connect(account, send) {
    const listeners = new Map();
    const id = `s${++ids}`;
    const socket = {
      id,
      connected: true,
      userAccount: { pseudo: account, tag: '1' },
      handshake: { auth: { deltas: 1, board: server.engineVersion() } },
      rooms: new Set([id]),
      on: (event, fn) => listeners.set(event, fn),
      emit: (event, payload) => send(event, copy(payload)),
      to: (t) => ({ emit: (e, p) => deliver([...expand(t)].filter((x) => x !== id), e, p) }),
      join: (room) => {
        socket.rooms.add(room);
        if (!ioRooms.has(room)) ioRooms.set(room, new Set());
        ioRooms.get(room).add(id);
      },
      leave: (room) => {
        socket.rooms.delete(room);
        ioRooms.get(room)?.delete(id);
      },
      timeout: () => ({ emitWithAck: async () => true }),
      receive: (event, ...args) => listeners.get(event)?.(...args),
      close: () => { // comme la déconnexion de index.js
        for (const room of [...socket.rooms]) socket.leave(room);
        sockets.delete(id);
        server.leaveAllRooms(io, id);
      },
    };
    sockets.set(id, socket);
    ioRooms.set(id, new Set([id]));
    for (const register of server.handlers) register(io, socket, ctx);
    return socket;
  }
  return { io, connect, ops };
}

function clientSocket() {
  const listeners = new Map();
  return {
    connected: false,
    id: undefined,
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(fn);
    },
    off(event, fn) { listeners.get(event)?.delete(fn); },
    fire(event, ...args) { for (const fn of listeners.get(event) ?? []) fn(...args); },
  };
}

// --- Ce que l'écran a reçu : doit toujours valoir la réplique ---
function screen() {
  const ui = { log: [], grid: null, hp: null, scans: null, mines: null };
  ui.emit = (name, p) => {
    ui.log.push(name);
    if (name === 'init_game' || name === 'level_complete') {
      ui.grid = copy(p.grid);
      ui.hp = p.hp;
      ui.scans = p.scansAvailable;
      ui.mines = p.mines;
    } else if (name === 'update_grid') for (const cell of copy(p)) ui.grid[cell.y][cell.x] = cell;
    else if (name === 'explosion') ui.hp = p.hp;
    else if (name === 'sync:hp') ui.hp = p;
    else if (name === 'update_scans') ui.scans = p.scansAvailable;
    else if (name === 'update_mines') ui.mines = p.mines;
  };
  return ui;
}

const publicState = (game) =>
  ({ grid: server.toGridView(game), hp: game.hp, scans: game.scansAvailable, level: game.level });

// --- Réseau virtuel ---
async function simulate(seed, stats) {
  const rng = server.createRng(`coop:${seed}`);
  const rnd = (n) => server.randInt(n, rng);
  let now = 0;
  let order = 0;
  const queue = [];
  const at = (delay, run) => queue.push({ time: now + delay, order: order++, run });
  const rtt = [0, 60, 300, 600][rnd(4)];
  const channel = () => {
    let last = 0;
    return (run) => {
      last = Math.max(last + 0.01, now + rtt / 2 + rnd(20));
      queue.push({ time: last, order: order++, run });
    };
  };
  const host = createServer(() => now);
  const infinite = rnd(4) > 0;
  const noGuess = rnd(2) === 0;
  let roomId;

  const players = ['A', 'B'].map((name) => {
    const socket = clientSocket();
    const ui = screen();
    const client = new CoopClient(socket, ui.emit);
    client.now = () => now;
    client.generate = (type, payload) => {
      const data = structuredClone(payload); // comme postMessage : la demande est figée à l'envoi
      return new Promise((resolve) => at(20 + rnd(300), () => resolve(server.worker(type, data))));
    };
    client.start();
    let connection;
    const player = { socket, client, ui };
    player.join = () => socket.emit('join_room', { roomId });
    player.connect = () => {
      const conn = { alive: true, up: channel(), down: channel() };
      connection = conn;
      conn.up(() => {
        conn.server = host.connect(name, (event, payload) => conn.down(() => {
          if (conn.alive) socket.fire(event, payload);
        }));
        conn.down(() => {
          if (!conn.alive) return;
          socket.connected = true;
          socket.fire('connect');
          if (roomId) player.join();
        });
      });
    };
    socket.emit = (event, data, ack) => {
      assert.ok(socket.connected, `émission hors ligne (tampon) : ${event}`);
      const conn = connection;
      const payload = copy(data);
      const late = rng() < 0.5;
      conn.up(() => {
        if (!conn.alive && (!late || conn.closed)) return;
        conn.server?.receive(event, payload, ack && ((reply) => {
          const value = copy(reply);
          conn.down(() => { if (conn.alive) ack(value); });
        }));
      });
    };
    player.cut = (duration) => {
      if (!socket.connected) return;
      stats.cuts++;
      const old = connection;
      old.alive = false;
      socket.connected = false;
      socket.fire('disconnect');
      at(rnd(300), () => {
        old.closed = true;
        old.server?.close();
      });
      at(duration, player.connect);
    };
    socket.on('coop:state', (state) => {
      if (state.reason === 'level') stats.levels++;
      if (state.reason === 'restart') stats.restarts++;
      roomId ??= state.roomId;
      client.receive(state);
    });
    socket.on('room_created', (id) => { roomId = id; at(0, () => players[1].connect()); });
    return player;
  });

  const [a] = players;
  const config = { mode: infinite ? 'infinite' : 'classic', difficulty: 'custom', rows: 9, cols: 9, mines: 10, hp: 60,
    scansAvailable: 3, allowLying: rnd(2) === 0, noGuess };
  a.socket.on('connect', () => {
    if (!roomId) a.socket.emit('create_room', config);
  });
  a.connect();

  const cells = (game) => game.grid.flat();
  const press = (player, cell, roll) => {
    const { client } = player;
    const move = { x: cell.x, y: cell.y };
    if (roll < 0.1) client.play({ type: 'flag_cell', ...move, mark: rnd(3) });
    else if (roll < 0.13) client.play({ type: 'scan_cell', ...move });
    else if (cell.flag === 1) client.play({ type: 'flag_cell', ...move, mark: 0 });
    else client.play({ type: 'click_cell', ...move });
  };
  const act = (player) => {
    const view = player.client.game;
    if (!view) return;
    if (rng() < 0.01) return player.client.restart();
    const closed = cells(view).filter((c) => !c.isOpen);
    if (!closed.length) return;
    const safe = closed.filter((c) => !c.isMine && c.flag !== 1);
    const pool = view.isGenerated && rng() < 0.93 && safe.length ? safe : closed;
    press(player, pool[rnd(pool.length)], rng());
    stats.actions++;
  };
  for (const player of players) {
    for (let t = 100; t < 14000; t += 30 + rnd(200)) if (rng() < 0.6) at(t, () => act(player));
    for (let t = 1500 + rnd(5000); t < 12000; t += 3000 + rnd(6000)) at(t, () => player.cut(100 + rnd(4000)));
  }
  // les deux jouent aussi la même case au même instant
  for (let t = 1500; t < 14000; t += 700) {
    at(t, () => {
      const [x, y] = players.map((p) => p.client.game);
      if (!x?.isGenerated || !y?.isGenerated) return;
      const candidates = cells(x).filter((c) => !c.isOpen && c.flag !== 1 && !c.isMine);
      if (!candidates.length) return;
      const cell = candidates[rnd(candidates.length)];
      for (const player of players) press(player, cell, 1);
      stats.simultaneous++;
    });
  }

  while (queue.length) {
    let first = 0;
    for (let i = 1; i < queue.length; i++) {
      if (queue[i].time < queue[first].time || (queue[i].time === queue[first].time && queue[i].order < queue[first].order))
        first = i;
    }
    const [event] = queue.splice(first, 1);
    now = event.time;
    event.run();
    await new Promise((resolve) => setImmediate(resolve)); // promesses du serveur et du client
  }

  const room = server.rooms.get(roomId);
  const expected = publicState(room.game);
  for (const { client, ui } of players) {
    const where = `rtt ${rtt}`;
    assert.deepEqual(client.pendingMoves(), [], `file vidée, ${where}`);
    assert.deepEqual(publicState(client.game), expected, `affiché = serveur, ${where}`);
    if (room.game.hp <= 0) continue;
    assert.deepEqual(ui.grid, server.toGridView(room.game), `écran, ${where}`);
    assert.deepEqual([ui.hp, ui.scans, ui.mines], [room.game.hp, room.game.scansAvailable, room.game.minesCount], where);
  }
  const applied = host.ops.map((op) => `${op.by}:${op.n}`);
  assert.equal(new Set(applied).size, applied.length, 'chaque action appliquée une fois au plus');
  stats.applied += applied.length;
  server.rooms.clear();
}

const RUNS = Number(process.env.COOP_RUNS) || 400;

test(`${RUNS} parties à deux : mêmes états finaux, chaque action une fois au plus`, { skip }, async () => {
  const stats = { actions: 0, applied: 0, cuts: 0, levels: 0, restarts: 0, simultaneous: 0 };
  for (let seed = 0; seed < RUNS; seed++) {
    await simulate(seed, stats).catch((error) => {
      error.message = `partie ${seed} : ${error.message}`;
      throw error;
    });
  }
  console.log(stats);
  for (const [key, value] of Object.entries(stats)) assert.ok(value > RUNS / 10, `${key} exercé : ${value}`);
});

// --- Cas précis, réseau direct ---
const tick = () => new Promise((resolve) => setImmediate(resolve));
async function until(check, what) {
  for (let i = 0; i < 400; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail(`attente dépassée : ${what}`);
}

// Liaison sans latence ; `hold()` retient les messages du serveur, `step()` en livre un.
function link(host, name) {
  const socket = clientSocket();
  const sent = [];
  let remote;
  let held = null;
  const down = (run) => (held ? held.push(run) : setImmediate(run));
  Object.assign(socket, {
    sent,
    connect() {
      const own = host.connect(name, (event, payload) => down(() => { if (remote === own) socket.fire(event, payload); }));
      remote = own;
      socket.id = own.id;
      socket.connected = true;
      socket.fire('connect');
    },
    // `ghost` : coupure que le serveur ne voit pas encore (l'ancienne socket reste membre, sans plus répondre).
    disconnect({ ghost = false } = {}) {
      if (ghost) remote.timeout = () => ({ emitWithAck: async () => { throw new Error('délai'); } });
      else remote?.close();
      remote = undefined;
      socket.connected = false;
      socket.fire('disconnect');
    },
    emit(event, data, ack) {
      assert.ok(socket.connected, `émission hors ligne (tampon) : ${event}`);
      sent.push([event, copy(data)]);
      const target = remote;
      const payload = copy(data);
      setImmediate(() => target?.receive(event, payload, ack && ((reply) => down(() => ack(copy(reply))))));
    },
    timeout: () => ({ emitWithAck: (event, data) => new Promise((resolve) => socket.emit(event, data, resolve)) }),
    hold() { held = []; },
    step() { held.shift()(); },
    release() {
      const runs = held;
      held = null;
      for (const run of runs) setImmediate(run);
    },
  });
  return socket;
}

function guestOf(socket) {
  const ui = screen();
  const client = new CoopClient(socket, ui.emit);
  client.generate = async (type, payload) => server.worker(type, payload);
  client.start();
  socket.on('coop:state', (state) => client.receive(state));
  return { socket, ui, client };
}

async function duo(config) {
  const host = createServer(Date.now);
  const a = guestOf(link(host, 'a'));
  a.socket.connect();
  let roomId;
  a.socket.on('room_created', (id) => { roomId = id; });
  a.socket.emit('create_room', config);
  await until(() => a.client.game && roomId, 'salle');
  return { host, a, roomId };
}

const msConfig = { difficulty: 'custom', mode: 'classic', rows: 9, cols: 9, mines: 10, hp: 1, noGuess: false };

for (const noGuess of [false, true]) test(`premier clic (No-Guess ${noGuess}) affiché sans aller-retour, défaite jamais prédite, saisie verrouillée`, { skip }, async () => {
  const { a } = await duo({ ...msConfig, noGuess });
  a.socket.hold();
  a.client.play({ type: 'click_cell', x: 4, y: 4 });
  await until(() => a.client.game.isGenerated, 'génération locale');
  assert.equal(a.ui.grid[4][4].isOpen, true);
  assert.ok(a.socket.sent.some(([event, data]) => event === 'coop:play' && data.actions[0].k === 'g'));
  const mine = a.client.game.grid.flat().find((c) => c.isMine);
  a.client.play({ type: 'click_cell', x: mine.x, y: mine.y });
  assert.equal(a.ui.hp, 0);
  assert.ok(!a.ui.log.includes('game_over'), 'défaite non confirmée');
  const sent = a.socket.sent.length;
  a.client.play({ type: 'flag_cell', x: 0, y: 0, mark: 1 });
  assert.equal(a.socket.sent.length, sent, 'vies prédites à 0 : plus rien ne part');
  a.socket.release();
  await until(() => a.ui.log.includes('game_over'), 'défaite confirmée');
  assert.equal(a.client.pendingMoves().length, 0);
});

test('rejouer hors ligne : refusé avec « Hors ligne », jamais mis en file', { skip }, async () => {
  const { a } = await duo(msConfig);
  a.socket.disconnect();
  a.client.restart();
  assert.ok(a.ui.log.includes('error'));
  a.socket.connect();
  assert.ok(!a.socket.sent.some(([, data]) => data?.actions?.some((action) => action.k === 'r')));
});

test('salle introuvable après coupure : nouvel essai toutes les 2 s pendant 20 s', { skip }, async (t) => {
  const { a } = await duo(msConfig);
  let joins = 0;
  assert.equal(a.client.retry(() => joins++), null, 'sans coupure, ce n’est pas à la coop de répondre');
  a.socket.disconnect();
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  a.client.now = Date.now;
  let outcome = a.client.retry(() => joins++);
  for (let i = 0; i < 30 && outcome === 'retrying'; i++) {
    t.mock.timers.tick(2000);
    a.socket.connected = true;
    outcome = a.client.retry(() => joins++);
  }
  assert.equal(outcome, 'lost');
  assert.equal(joins, 10);
});

test('coup du partenaire : affiché aussitôt, mes coups en attente par-dessus', { skip }, async () => {
  const { host, a, roomId } = await duo({ ...msConfig, hp: 3 });
  const b = guestOf(link(host, 'b'));
  b.socket.connect();
  b.socket.emit('join_room', { roomId });
  await until(() => b.client.game, 'invité');
  a.socket.hold();
  b.client.play({ type: 'flag_cell', x: 0, y: 0, mark: 1 });
  await tick();
  await tick();
  a.client.play({ type: 'flag_cell', x: 1, y: 0, mark: 2 });
  a.socket.step(); // le coup de l'invité arrive, le mien n'est pas encore confirmé
  assert.equal(a.client.pendingMoves().length, 1);
  assert.deepEqual([a.ui.grid[0][0].flag, a.ui.grid[0][1].flag], [1, 2]);
});

// --- Hôte (SyncClient) : sa partie solo, l'arrivée du partenaire, son départ ---
function memoryStorage() {
  const map = new Map();
  return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k) };
}

const hostConfig = { difficulty: 'custom', mode: 'classic', rows: 9, cols: 9, mines: 10, hp: 3, noGuess: false };
const closedCells = (game) => game.grid.flat().filter((c) => !c.isOpen && !c.flag);
const safeCell = (game) => closedCells(game).find((c) => !c.isMine);
const mineCell = (game) => closedCells(game).find((c) => c.isMine);

async function hostAndGuest({ config = hostConfig, solo = async () => {} } = {}) {
  server.rooms.clear(); // les parties des tests précédents comptent dans la limite du compte
  const { LocalRoom } = await import('../src/engine/localRoom.ts');
  const { SyncClient } = await import('../src/engine/syncClient.ts');
  const { LocalStore, newGame } = await import('../src/engine/localStore.ts');
  const host = createServer(Date.now);
  const socket = link(host, 'a');
  const ui = screen();
  const data = newGame(config, 'tab');
  const room = new LocalRoom(data, ui.emit);
  room.generate = async (type, payload) => server.worker(type, payload);
  const store = new LocalStore('a#1', memoryStorage());
  const sync = new SyncClient(room, store, socket);
  socket.connect();
  sync.start();
  await until(() => data.roomId, 'ouverture');
  await sync.play({ type: 'click_cell', x: 4, y: 4 });
  await solo(room, sync);
  await until(() => data.ackSeq === data.log.at(-1)?.seq, 'journal reçu');
  const before = publicState(room.game);
  const roomId = data.roomId;
  const guest = guestOf(link(host, 'b'));
  guest.socket.connect();
  const join = () => guest.socket.emit('join_room', { roomId });
  join();
  await until(() => guest.client.game && data.coop, 'coop');
  const serverRoom = () => server.rooms.get(roomId);
  const leave = () => guest.socket.emit('leave_room', { roomId });
  return { host, socket, ui, data, room, sync, store, guest, join, leave, roomId, serverRoom, before };
}

const inits = (ui) => ui.log.filter((n) => n === 'init_game').length;

// Une marque de l'hôte, puis une mine et une case sûre par l'invité.
async function playBoth({ sync, guest }) {
  const flagged = closedCells(guest.client.game)[0];
  await sync.play({ type: 'flag_cell', x: flagged.x, y: flagged.y, mark: 1 });
  await until(() => guest.client.game.grid[flagged.y][flagged.x].flag === 1, 'marque de l’hôte');
  const mine = mineCell(guest.client.game);
  guest.client.play({ type: 'click_cell', x: mine.x, y: mine.y });
  const cell = safeCell(guest.client.game);
  guest.client.play({ type: 'click_cell', x: cell.x, y: cell.y });
  await until(() => guest.client.pendingMoves().length === 0 && sync.coop.pendingMoves().length === 0, 'confirmation');
  await tick();
  await tick();
}

test('arrivée du partenaire : même plateau, même progression, écran conservé', { skip }, async () => {
  // Infini : l'hôte a déjà vidé un plateau et entamé le suivant, avec une vie perdue.
  const session = await hostAndGuest({
    config: { ...hostConfig, mode: 'infinite' },
    solo: async (room, sync) => {
      const mine = mineCell(room.game);
      await sync.play({ type: 'click_cell', x: mine.x, y: mine.y });
      while (room.game.level === 1) {
        const cell = safeCell(room.game);
        await sync.play({ type: 'click_cell', x: cell.x, y: cell.y });
      }
      const cell = safeCell(room.game);
      await sync.play({ type: 'click_cell', x: cell.x, y: cell.y });
    },
  });
  const { ui, sync, guest, serverRoom, before } = session;
  assert.deepEqual([before.level, before.hp], [2, 2]);
  assert.deepEqual(publicState(serverRoom().game), before);
  assert.deepEqual(publicState(sync.coop.game), before);
  assert.deepEqual(publicState(guest.client.game), before);
  assert.deepEqual(ui.grid, before.grid);
  assert.equal(inits(ui), 1, 'écran jamais réinitialisé');
  sync.stop(true);
});

test('départ du partenaire : retour en solo sur le même plateau, jouable hors ligne', { skip }, async () => {
  const session = await hostAndGuest();
  const { socket, ui, data, room, sync, store, leave, serverRoom } = session;
  await playBoth(session);
  const expected = publicState(serverRoom().game);
  leave();
  await until(() => data.coop === false, 'retour en solo');
  assert.deepEqual(publicState(room.game), expected);
  assert.deepEqual(ui.grid, expected.grid);
  assert.equal(inits(ui), 1, 'écran jamais réinitialisé');
  assert.equal(serverRoom().authority, 'client');

  socket.disconnect();
  const cell = safeCell(room.game);
  await sync.play({ type: 'click_cell', x: cell.x, y: cell.y });
  const other = closedCells(room.game)[0];
  await sync.play({ type: 'flag_cell', x: other.x, y: other.y, mark: 2 });
  assert.deepEqual(data.log.map((a) => a.k), ['c', 'f'], 'journal solo depuis la base');
  await until(() => store.read()?.log.length === 2, 'sauvegarde hors ligne');
  socket.connect();
  await until(() => data.ackSeq === data.log.at(-1).seq, 'journal reçu');
  assert.deepEqual(publicState(serverRoom().game), publicState(room.game));
  assert.deepEqual(ui.grid, server.toGridView(room.game));
  sync.stop(true);
});

test('hôte hors ligne quand le partenaire part : ses coups en attente comptent une fois', { skip }, async () => {
  const session = await hostAndGuest();
  const { socket, ui, data, room, sync, leave, serverRoom } = session;
  socket.disconnect();
  const mine = mineCell(sync.coop.game);
  await sync.play({ type: 'click_cell', x: mine.x, y: mine.y });
  const cell = safeCell(sync.coop.game);
  await sync.play({ type: 'click_cell', x: cell.x, y: cell.y });
  assert.equal(sync.coop.pendingMoves().length, 2);
  const seen = copy(ui.grid);
  leave();
  await tick();
  await tick();
  socket.connect();
  await until(() => data.coop === false && data.log.length === 2 && data.ackSeq === data.log.at(-1).seq, 'solo');
  assert.equal(room.game.hp, 2);
  assert.deepEqual(server.toGridView(room.game), seen);
  assert.deepEqual(ui.grid, seen);
  assert.deepEqual(publicState(serverRoom().game), publicState(room.game));
  sync.stop(true);
});

test('premier clic jamais confirmé : le solo reprend exactement ce plateau', { skip }, async () => {
  const session = await hostAndGuest();
  const { socket, ui, data, room, sync, leave, serverRoom } = session;
  sync.restart();
  await until(() => sync.coop.game.isGenerated === false, 'nouvelle partie');
  socket.disconnect();
  await sync.play({ type: 'click_cell', x: 4, y: 4 });
  await until(() => sync.coop.game.isGenerated, 'génération locale');
  const seen = copy(ui.grid);
  const mines = sync.coop.game.grid.flat().map((c) => c.isMine);
  leave();
  await tick();
  await tick();
  socket.connect();
  await until(() => data.coop === false && data.log.length === 1 && data.ackSeq === data.log[0].seq, 'solo');
  assert.equal(data.log[0].k, 'gen');
  assert.deepEqual(room.game.grid.flat().map((c) => c.isMine), mines);
  assert.deepEqual(ui.grid, seen);
  assert.deepEqual(publicState(serverRoom().game), publicState(room.game));
  sync.stop(true);
});

test('hôte coupé à l’insu du serveur quand le partenaire part : la partie revient, avec les coups manqués', { skip }, async () => {
  for (const reload of [false, true]) {
    const session = await hostAndGuest();
    const { socket, ui, data, room, sync, guest, leave, serverRoom } = session;
    socket.disconnect({ ghost: true });
    const pending = mineCell(sync.coop.game); // jamais la case que l'invité ouvre
    if (!reload) await sync.play({ type: 'flag_cell', x: pending.x, y: pending.y, mark: 1 });
    const cell = safeCell(guest.client.game);
    guest.client.play({ type: 'click_cell', x: cell.x, y: cell.y });
    await until(() => guest.client.pendingMoves().length === 0, 'coup de l’invité');
    leave();
    await until(() => serverRoom().authority === 'client', 'main rendue à une socket morte');
    socket.connect();
    await until(() => data.coop === false && data.ackSeq === serverRoom().lastSeq, 'reprise');
    await until(() => data.ackSeq === (data.log.at(-1)?.seq ?? data.base.seq), 'journal reçu');
    assert.equal(sync.readonlyMode, false);
    assert.ok(!ui.log.includes('sync:elsewhere'));
    assert.equal(room.game.grid[cell.y][cell.x].isOpen, true, 'coup manqué');
    if (!reload) assert.equal(room.game.grid[pending.y][pending.x].flag, 1, 'coup en attente rejoué');
    assert.deepEqual(publicState(serverRoom().game), publicState(room.game));
    assert.deepEqual(ui.grid, server.toGridView(room.game));
    sync.stop(true);
  }
});

test('hôte coupé à l’insu du serveur, partie relancée entre-temps : ses coups visaient l’ancien plateau', { skip }, async () => {
  const session = await hostAndGuest();
  const { socket, data, room, sync, guest, leave, serverRoom } = session;
  socket.disconnect({ ghost: true });
  const mine = mineCell(sync.coop.game);
  await sync.play({ type: 'click_cell', x: mine.x, y: mine.y });
  guest.client.restart();
  await until(() => !guest.client.game.isGenerated, 'relancée');
  guest.client.play({ type: 'click_cell', x: 4, y: 4 });
  await until(() => serverRoom().game.isGenerated, 'nouveau plateau');
  leave();
  await until(() => serverRoom().authority === 'client', 'main rendue');
  socket.connect();
  await until(() => data.coop === false && data.ackSeq === serverRoom().lastSeq, 'reprise');
  assert.equal(sync.readonlyMode, false);
  assert.equal(room.game.hp, 3);
  assert.deepEqual(publicState(serverRoom().game), publicState(room.game));
  sync.stop(true);
});

test('partenaire parti pendant ma génération : le premier clic est joué en solo', { skip }, async () => {
  const session = await hostAndGuest();
  const { ui, data, room, sync, leave } = session;
  sync.restart();
  await until(() => sync.coop.game.isGenerated === false, 'nouvelle partie');
  let finish;
  const { generate } = room;
  room.generate = () => new Promise((resolve) => { finish = resolve; });
  room.data.config.noGuess = true;
  sync.coop.game.noGuess = true;
  await sync.play({ type: 'click_cell', x: 4, y: 4 });
  assert.equal(ui.log.at(-1), 'board_generating');
  room.generate = generate;
  leave();
  await until(() => data.coop === false && room.game.isGenerated, 'plateau généré en solo');
  finish?.({});
  assert.equal(room.game.grid[4][4].isOpen, true);
  assert.deepEqual(ui.grid, server.toGridView(room.game));
  sync.stop(true);
});

test('coop ouverte sur une partie solo terminée : la suite est de nouveau enregistrée', { skip }, async () => {
  const session = await hostAndGuest({
    solo: async (room, sync) => {
      for (let cell = safeCell(room.game); cell; cell = safeCell(room.game)) {
        await sync.play({ type: 'click_cell', x: cell.x, y: cell.y });
      }
      await until(() => sync.store.read() === null, 'sauvegarde effacée');
    },
  });
  const { sync, store } = session;
  sync.restart();
  await until(() => sync.coop.game.isGenerated === false, 'rejouer');
  await until(() => store.read()?.coop, 'coop enregistrée');
  sync.stop(true);
});

// Serveur tué puis relancé : salles perdues, les deux sockets se reconnectent, l'invité avant l'hôte.
async function restartServer({ host, socket, data, guest, join, serverRoom }, during = () => {}) {
  socket.disconnect();
  guest.socket.disconnect();
  server.rooms.clear();
  Object.assign(host, createServer(Date.now));
  during();
  guest.socket.connect();
  join(); // trop tôt : l'hôte n'a pas encore rouvert la salle
  socket.connect();
  await until(() => serverRoom()?.authority === 'client' && data.coop === false, 'salle reprise par l’hôte');
}

async function resume({ data, guest, join, serverRoom }) {
  join();
  await until(() => data.coop && guest.client.pendingMoves().length === 0 && serverRoom().authority === 'server', 'reprise');
  await tick();
  await tick();
}

test('serveur redémarré : rien n’est perdu, ni les coups de l’invité pendant l’arrêt', { skip }, async () => {
  const session = await hostAndGuest();
  const { ui, data, room, sync, store, guest, serverRoom, roomId } = session;
  await playBoth(session);
  const expected = publicState(serverRoom().game);
  await until(() => store.read()?.base?.seq >= 4, 'dernier état confirmé enregistré');

  let flagged;
  let cell;
  await restartServer(session, () => {
    flagged = closedCells(guest.client.game)[0];
    guest.client.play({ type: 'flag_cell', x: flagged.x, y: flagged.y, mark: 2 });
    cell = safeCell(guest.client.game);
    guest.client.play({ type: 'click_cell', x: cell.x, y: cell.y });
  });
  assert.equal(data.roomId, roomId, 'même code');
  assert.deepEqual(publicState(room.game), expected, 'état conservé chez l’hôte');
  await resume(session);
  const after = serverRoom().game;
  assert.equal(after.grid[flagged.y][flagged.x].flag, 2, 'marque posée pendant l’arrêt');
  assert.equal(after.grid[cell.y][cell.x].isOpen, true, 'case ouverte pendant l’arrêt');
  assert.equal(after.hp, expected.hp);
  assert.deepEqual(publicState(guest.client.game), publicState(after));
  assert.deepEqual(publicState(sync.coop.game), publicState(after));
  assert.deepEqual(ui.grid, server.toGridView(after));
  sync.stop(true);
});

test('serveur redémarré : une mine de l’invité comptée avant l’arrêt ne l’est pas deux fois', { skip }, async () => {
  const session = await hostAndGuest();
  const { sync, store, guest, serverRoom } = session;
  guest.socket.hold(); // le serveur reçoit le clic, l'invité n'aura jamais l'accusé
  const mine = mineCell(guest.client.game);
  guest.client.play({ type: 'click_cell', x: mine.x, y: mine.y });
  await until(() => store.read()?.base?.counters.hp === 2, 'vie perdue enregistrée par l’hôte');
  await restartServer(session, () => guest.socket.release()); // messages de l'ancienne liaison : perdus
  await resume(session);
  assert.equal(serverRoom().game.hp, 2);
  assert.equal(guest.client.game.hp, 2);
  sync.stop(true);
});
