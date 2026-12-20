'use strict';

// Accusé de réception des actions de jeu (`emit(evt, payload, ack)`) : { ok: true } une fois l'état à jour émis,
// { ok: false, reason } si l'action est refusée ou sans effet (le client annule alors sa marque optimiste).
// Sans fonction d'accusé (client plus ancien), le comportement est inchangé.

const { test, before, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const MinesweeperGame = require('../gameLogic');
const { registerMinesweeperHandlers } = require('../handlers/minesweeper');
const { registerHexcellsHandlers } = require('../handlers/hexcells');
const { registerVersusHandlers } = require('../handlers/versus');
const { reply } = require('../ack');
const { createRng } = require('../hexGameLogic');
const { rooms, createRoom } = require('../rooms');
const { createFakeNetwork } = require('./helpers/fakeNetwork');

beforeEach(() => rooms.clear());
afterEach(() => {
  for (const { versus } of rooms.values()) versus?.cleanup();
  rooms.clear();
});

// Un accusé qui note ce que le client avait déjà reçu quand il est appelé (l'état doit précéder l'accusé).
function recorder(received) {
  const calls = [];
  const ack = response => calls.push({ response, receivedBefore: received() });
  ack.calls = calls;
  return ack;
}

test('reply : sans fonction d’accusé, rien ne se passe ; ok / refus avec ou sans raison', () => {
  assert.doesNotThrow(() => { reply(undefined, true); reply(null, false, 'X'); reply('pas une fonction', true); });
  const seen = [];
  reply(r => seen.push(r), true, 'ignorée');
  reply(r => seen.push(r), false);
  reply(r => seen.push(r), false, 'IGNORED');
  assert.deepEqual(seen, [{ ok: true }, { ok: false }, { ok: false, reason: 'IGNORED' }]);
});

// --- Démineur (coop / solo serveur) ---

function msSetup({ generated = true } = {}) {
  const broadcasts = [];
  const io = { to: target => ({ emit: (event, payload) => broadcasts.push({ target, event, payload }) }) };
  const listeners = new Map();
  const socket = { id: 'hote', rooms: new Set(['hote']), on: (event, handler) => listeners.set(event, handler) };
  registerMinesweeperHandlers(io, socket, {});
  const game = new MinesweeperGame(5, 5, 3, 'classic', 3, 'custom', 1, false, 12.5, { noGuess: false });
  game.initializeEmptyGrid();
  if (generated) game.generateMines(0, 0, null, null, createRng(7));
  // Une victoire éteindrait la partie en base de données (hors sujet ici) : on ne la laisse pas arriver.
  game.checkWin = () => false;
  const room = createRoom({ id: 'ACK', game });
  const send = (event, payload, ack) => listeners.get(event)({ roomId: 'ACK', ...payload }, ack);
  return { game, room, broadcasts, send, received: () => broadcasts.length };
}

test('flag_cell : ok une fois update_grid émis ; la marque explicite est posée', () => {
  const { game, broadcasts, send, received } = msSetup();
  const ack = recorder(received);
  send('flag_cell', { x: 4, y: 4, mark: 2 }, ack);
  assert.equal(game.grid[4][4].flag, 2);
  assert.deepEqual(ack.calls, [{ response: { ok: true }, receivedBefore: 1 }]);
  assert.equal(broadcasts[0].event, 'update_grid');
});

test('flag_cell : une marque identique à l’actuelle reste un succès (envoi idempotent)', () => {
  const { send } = msSetup();
  const ack = recorder(() => 0);
  send('flag_cell', { x: 4, y: 4, mark: 1 }, ack);
  send('flag_cell', { x: 4, y: 4, mark: 1 }, ack);
  assert.deepEqual(ack.calls.map(c => c.response), [{ ok: true }, { ok: true }]);
});

test('flag_cell : refusé (case ouverte, marque invalide, partie perdue, salle inconnue) avec ok:false', () => {
  const { game, broadcasts, send } = msSetup();
  const results = [];
  const ack = response => results.push(response);

  game.grid[1][1].isOpen = true;
  send('flag_cell', { x: 1, y: 1, mark: 1 }, ack);
  send('flag_cell', { x: 2, y: 2, mark: 9 }, ack);
  game.hp = 0;
  send('flag_cell', { x: 3, y: 3, mark: 1 }, ack);
  game.hp = 3;
  send('flag_cell', { x: 3, y: 3, mark: 1, roomId: 'AUCUNE' }, ack);

  assert.deepEqual(results, [
    { ok: false, reason: 'IGNORED' }, { ok: false, reason: 'IGNORED' },
    { ok: false, reason: 'IGNORED' }, { ok: false, reason: 'NOT_FOUND' },
  ]);
  assert.deepEqual(broadcasts, []);
  assert.equal(game.grid[1][1].flag, 0);
});

test('flag_cell : hors des membres d’une salle pilotée par l’hôte local, ok:false FORBIDDEN', () => {
  const { room, game, send } = msSetup();
  room.authority = 'client';
  const results = [];
  send('flag_cell', { x: 0, y: 0, mark: 1 }, r => results.push(r));
  assert.deepEqual(results, [{ ok: false, reason: 'FORBIDDEN' }]);
  assert.equal(game.grid[0][0].flag, 0);
});

test('scan_cell : ok une fois, puis ok:false (case déjà scannée, plus de scan)', () => {
  const { game, send } = msSetup();
  const results = [];
  const ack = r => results.push(r);
  send('scan_cell', { x: 4, y: 4 }, ack);
  send('scan_cell', { x: 4, y: 4 }, ack);
  send('scan_cell', { x: 3, y: 3 }, ack);
  assert.deepEqual(results, [{ ok: true }, { ok: false, reason: 'IGNORED' }, { ok: false, reason: 'IGNORED' }]);
  assert.equal(game.scansAvailable, 0);
});

test('click_cell : ok une fois la grille émise ; sans effet (case ouverte, drapeau) ok:false', async () => {
  const { game, broadcasts, send, received } = msSetup({ generated: false });
  const first = recorder(received);
  await send('click_cell', { x: 2, y: 2 }, first);
  assert.equal(first.calls.length, 1);
  assert.deepEqual(first.calls[0].response, { ok: true });
  assert.ok(first.calls[0].receivedBefore >= 1, 'update_grid part avant l’accusé');
  assert.ok(broadcasts.some(b => b.event === 'update_grid'));

  const results = [];
  const ack = r => results.push(r);
  await send('click_cell', { x: 2, y: 2 }, ack); // déjà ouverte
  const closed = game.grid.flat().find(c => !c.isOpen);
  closed.flag = 1;
  await send('click_cell', { x: closed.x, y: closed.y }, ack); // drapeau : protégée
  assert.deepEqual(results, [{ ok: false, reason: 'IGNORED' }, { ok: false, reason: 'IGNORED' }]);
});

test('click_cell sur une mine : l’explosion est émise puis ok:true', async () => {
  const { game, broadcasts, send } = msSetup();
  const mine = game.grid.flat().find(c => c.isMine);
  const ack = recorder(() => broadcasts.length);
  await send('click_cell', { x: mine.x, y: mine.y }, ack);
  assert.equal(broadcasts[0].event, 'explosion');
  assert.deepEqual(ack.calls, [{ response: { ok: true }, receivedBefore: 1 }]);
});

test('sans accusé : les actions de jeu se comportent comme avant (aucune erreur)', async () => {
  const { game, send } = msSetup();
  await send('flag_cell', { x: 4, y: 4, mark: 1 });
  await send('scan_cell', { x: 3, y: 4 });
  await send('click_cell', { x: 0, y: 4 });
  assert.equal(game.grid[4][4].flag, 1);
});

// --- Hexcells ---

const HEX_SETTINGS = {
  cols: 6, rows: 5, orientation: 'pointy', noGuess: false, holeDensity: 0, mineDensity: 0.15, hintsCount: 1,
};

async function hexSetup() {
  const emitted = [];
  const io = { to: target => ({ emit: (event, payload) => emitted.push({ target, event, payload }) }) };
  const listeners = new Map();
  const socket = {
    id: 'hote',
    userAccount: { pseudo: 'hote', tag: 'ABCD' },
    rooms: new Set(['hote']),
    on: (event, handler) => listeners.set(event, handler),
    emit: () => {},
    join: id => socket.rooms.add(id),
  };
  const ctx = {
    accKey: (pseudo, tag) => `${pseudo}#${tag}`,
    db: { select: () => ({ from: () => ({ where: async () => [] }) }), update: () => ({ set: () => ({ where: async () => {} }) }) },
  };
  registerHexcellsHandlers(io, socket, ctx);
  const created = [];
  socket.emit = (event, payload) => created.push({ event, payload });
  await listeners.get('hex:create_room')({ mode: 'classic', settings: HEX_SETTINGS });
  const { roomId } = created.find(e => e.event === 'hex:room_created').payload;
  const game = rooms.get(roomId).game;
  game.rng = createRng(1);
  const send = (event, payload, ack) => listeners.get(event)({ roomId, ...payload }, ack);
  return { game, emitted, send, roomId };
}

test('hex:reveal : ok après l’état émis ; case déjà ouverte, drapeau ou « ? » : ok:false', async () => {
  const { game, emitted, send } = await hexSetup();
  const first = recorder(() => emitted.length);
  await send('hex:reveal', { col: 2, row: 2 }, first);
  assert.deepEqual(first.calls.map(c => c.response), [{ ok: true }]);
  assert.ok(first.calls[0].receivedBefore >= 1, 'hex:update part avant l’accusé');

  const results = [];
  const ack = r => results.push(r);
  await send('hex:reveal', { col: 2, row: 2 }, ack); // déjà ouverte
  const closed = game.grid.flat().filter(c => c.active && !c.revealed && !c.isMine);
  game.toggleFlag(closed[0].col, closed[0].row, 1);
  game.toggleFlag(closed[1].col, closed[1].row, 2);
  await send('hex:reveal', { col: closed[0].col, row: closed[0].row }, ack); // drapeau
  await send('hex:reveal', { col: closed[1].col, row: closed[1].row }, ack); // « ? » : protégée
  assert.deepEqual(results, Array(3).fill({ ok: false, reason: 'IGNORED' }));
});

test('hex:flag : la marque explicite est posée avec ok ; refusée sur une case ouverte, un drapeau automatique ou une partie finie', async () => {
  const { game, emitted, send } = await hexSetup();
  await send('hex:reveal', { col: 2, row: 2 });
  const closed = game.grid.flat().filter(c => c.active && !c.revealed);
  const results = [];
  const ack = r => results.push(r);
  const before = emitted.length;

  for (const mark of [1, 2, 0, 2]) await send('hex:flag', { col: closed[0].col, row: closed[0].row, mark }, ack);
  assert.equal(game.grid[closed[0].col][closed[0].row].questioned, true);
  assert.deepEqual(results, Array(4).fill({ ok: true }));
  assert.equal(emitted.length - before, 4, 'une mise à jour d’état par marque, émise avant chaque accusé');

  results.length = 0;
  await send('hex:flag', { col: 2, row: 2, mark: 1 }, ack); // ouverte
  const mine = game.grid.flat().find(c => c.active && c.isMine && !c.revealed && !c.flagged && !c.questioned);
  game.reveal(mine.col, mine.row); // drapeau automatique, non retirable
  await send('hex:flag', { col: mine.col, row: mine.row, mark: 0 }, ack);
  assert.ok(game.grid[mine.col][mine.row].autoFlagged);
  game.state = 'lost';
  await send('hex:flag', { col: closed[1].col, row: closed[1].row, mark: 1 }, ack); // partie finie
  assert.deepEqual(results, Array(3).fill({ ok: false, reason: 'IGNORED' }));
});

test('hex : salle inconnue, ok:false NOT_FOUND ; sans accusé, rien ne casse', async () => {
  const { send } = await hexSetup();
  const results = [];
  await send('hex:flag', { col: 0, row: 0, mark: 1, roomId: 'AUCUNE' }, r => results.push(r));
  await send('hex:reveal', { col: 0, row: 0, roomId: 'AUCUNE' }, r => results.push(r));
  assert.deepEqual(results, Array(2).fill({ ok: false, reason: 'NOT_FOUND' }));
  await send('hex:flag', { col: 0, row: 0, mark: 1 });
  await send('hex:reveal', { col: 0, row: 0 });
});

test('charge null ou absente : refus accusé, aucune exception (sinon le process tombe)', async () => {
  const ms = msSetup();
  const hex = await hexSetup();
  const handlers = new Map();
  const io = { to: () => ({ emit: () => {} }) };
  const on = (event, handler) => handlers.set(event, handler);
  registerMinesweeperHandlers(io, { id: 'x', rooms: new Set(), on }, {});
  registerHexcellsHandlers(io, { id: 'y', rooms: new Set(), on, emit: () => {}, join: () => {} }, {});
  for (const event of ['flag_cell', 'scan_cell', 'click_cell', 'hex:flag', 'hex:reveal']) {
    for (const payload of [null, undefined]) {
      const results = [];
      await assert.doesNotReject(async () => handlers.get(event)(payload, r => results.push(r)), event);
      assert.equal(results.length, 1, event);
      assert.equal(results[0].ok, false, event);
    }
  }
  assert.equal(ms.game.grid[4][4].flag, 0);
  assert.equal(hex.game.state, 'idle');
});

// --- Versus ---

const MS_CONFIG = { difficulty: 'custom', rows: 8, cols: 8, mines: 9, hp: 2, scansAvailable: 2, noGuess: false };
const VERSUS_HEX = { ...HEX_SETTINGS, mistakesAllowed: 1, hintsCount: 2 };
const INFINITE_OPTIONS = { restoreTool: true, restoreHeart: true, heartEvery: 3 };

async function versusSetup({ gameType, style = 'full' }) {
  const net = createFakeNetwork();
  const ctx = {
    masterSeed: 'ack-seed',
    runTask: null,
    accKey: (pseudo, tag) => `${pseudo}#${tag}`,
    db: { update: () => ({ set: () => ({ where: async () => {} }) }) },
  };
  const register = (io, socket) => registerVersusHandlers(io, socket, ctx);
  const host = net.connect('host', { deltas: true, account: { pseudo: 'Hote', tag: 'HOST' }, handlers: [register] });
  const guest = net.connect('guest', { deltas: true, account: { pseudo: 'Invite', tag: 'GUST' }, handlers: [register] });
  await host.receive('versus:create_room', {
    gameType, style, format: 'rounds', rounds: 3, minesweeperConfig: MS_CONFIG, hexSettings: VERSUS_HEX,
    infiniteOptions: INFINITE_OPTIONS,
  });
  const [room] = rooms.values();
  const roomId = room.id;
  await guest.receive('versus:join_room', { roomId });
  host.receive('versus:start', { roomId });
  const [p1, p2] = room.versus.players.values();
  return { net, roomId, match: room.versus, seats: [{ socket: host, player: p1 }, { socket: guest, player: p2 }] };
}

function ready(game, seat) {
  const { match, roomId } = game;
  if (match.config.style === 'flash') return seat.socket.receive('versus:start_ready', { roomId });
  const event = match.gameType === 'hexcells' ? 'versus:hex_reveal' : 'versus:ms_click';
  return seat.socket.receive(event, { roomId, ...seat.player.startCell });
}

const takeAck = (seat, event, payload, roomId) => {
  const ack = recorder(() => seat.socket.inbox.length);
  seat.socket.receive(event, { roomId, ...payload }, ack);
  return ack.calls;
};

test('Versus Démineur : avant le go synchronisé, marque et scan sont refusés (START_LOCKED), jamais appliqués', async () => {
  const game = await versusSetup({ gameType: 'minesweeper' });
  const [host] = game.seats;
  const before = host.socket.inbox.length;
  for (const [event, payload] of [['versus:ms_flag', { x: 0, y: 0, mark: 1 }], ['versus:ms_scan', { x: 0, y: 0 }]]) {
    assert.deepEqual(takeAck(host, event, payload, game.roomId).map(c => c.response), [{ ok: false, reason: 'START_LOCKED' }]);
  }
  assert.equal(host.socket.inbox.length, before, 'aucun état émis');
  assert.equal(host.player.game.grid[0][0].flag, 0);
});

test('Versus Démineur : après le go, la marque explicite est posée, le delta part avant l’accusé', async () => {
  const game = await versusSetup({ gameType: 'minesweeper' });
  for (const seat of game.seats) ready(game, seat);
  assert.equal(game.match.startSyncDone, true);
  const [host] = game.seats;
  host.socket.drain();

  const cell = host.player.game.grid.flat().find(c => !c.isOpen);
  const calls = takeAck(host, 'versus:ms_flag', { x: cell.x, y: cell.y, mark: 2 }, game.roomId);
  assert.deepEqual(calls.map(c => c.response), [{ ok: true }]);
  assert.ok(calls[0].receivedBefore >= 1, 'versus:delta part avant l’accusé');
  assert.equal(host.player.game.grid[cell.y][cell.x].flag, 2);
  assert.equal(host.socket.events('versus:delta').length, 1);

  const open = host.player.game.grid.flat().find(c => c.isOpen);
  assert.deepEqual(takeAck(host, 'versus:ms_flag', { x: open.x, y: open.y, mark: 1 }, game.roomId).map(c => c.response),
    [{ ok: false, reason: 'IGNORED' }]); // case ouverte
  assert.deepEqual(takeAck(host, 'versus:ms_flag', { x: cell.x, y: cell.y, mark: 7 }, game.roomId).map(c => c.response),
    [{ ok: false, reason: 'IGNORED' }]); // marque invalide
  assert.equal(host.player.game.grid[cell.y][cell.x].flag, 2, 'un refus ne change rien');
});

test('Versus Démineur : clic et scan accusés, scan sur case déjà scannée refusé', async () => {
  const game = await versusSetup({ gameType: 'minesweeper' });
  for (const seat of game.seats) ready(game, seat);
  const [host] = game.seats;
  const target = host.player.game.grid.flat().find(c => !c.isOpen && !c.isMine);

  const scan = takeAck(host, 'versus:ms_scan', { x: target.x, y: target.y }, game.roomId);
  assert.deepEqual(scan.map(c => c.response), [{ ok: true }]);
  assert.deepEqual(takeAck(host, 'versus:ms_scan', { x: target.x, y: target.y }, game.roomId).map(c => c.response),
    [{ ok: false, reason: 'IGNORED' }]);

  const click = takeAck(host, 'versus:ms_click', { x: target.x, y: target.y }, game.roomId);
  assert.deepEqual(click.map(c => c.response), [{ ok: true }]);
  assert.deepEqual(takeAck(host, 'versus:ms_click', { x: target.x, y: target.y }, game.roomId).map(c => c.response),
    [{ ok: false, reason: 'IGNORED' }]); // déjà ouverte
});

test('Versus : action hors salle ou d’un joueur absent, ok:false NOT_FOUND', async () => {
  const game = await versusSetup({ gameType: 'minesweeper' });
  const [host] = game.seats;
  assert.deepEqual(takeAck(host, 'versus:ms_flag', { x: 0, y: 0, mark: 1 }, 'AUCUNE').map(c => c.response),
    [{ ok: false, reason: 'NOT_FOUND' }]);
  const stranger = game.net.connect('inconnu', { handlers: [(io, socket) => registerVersusHandlers(io, socket, { accKey: (a, b) => `${a}#${b}` })] });
  const ack = recorder(() => 0);
  stranger.receive('versus:ms_click', { roomId: game.roomId, x: 0, y: 0 }, ack);
  assert.deepEqual(ack.calls.map(c => c.response), [{ ok: false, reason: 'NOT_FOUND' }]);
});

test('Versus Hexcells : marque explicite acceptée après le go ; drapeau et « ? » protègent, ok:false sur case ouverte', async () => {
  const game = await versusSetup({ gameType: 'hexcells' });
  const [host] = game.seats;
  assert.deepEqual(takeAck(host, 'versus:hex_flag', { col: 0, row: 0, mark: 1 }, game.roomId).map(c => c.response),
    [{ ok: false, reason: 'START_LOCKED' }]);
  for (const seat of game.seats) ready(game, seat);
  assert.equal(game.match.startSyncDone, true);
  host.socket.drain();

  const cells = host.player.game.grid.flat().filter(c => c.active);
  const closed = cells.filter(c => !c.revealed && !c.isMine);
  const open = cells.find(c => c.revealed);
  const coords = c => ({ col: c.col, row: c.row });

  for (const mark of [1, 2, 0]) {
    const calls = takeAck(host, 'versus:hex_flag', { ...coords(closed[0]), mark }, game.roomId);
    assert.deepEqual(calls.map(c => c.response), [{ ok: true }]);
    assert.ok(calls[0].receivedBefore >= 1);
  }
  assert.deepEqual(takeAck(host, 'versus:hex_flag', { ...coords(open), mark: 1 }, game.roomId).map(c => c.response),
    [{ ok: false, reason: 'IGNORED' }]);

  takeAck(host, 'versus:hex_flag', { ...coords(closed[1]), mark: 2 }, game.roomId);
  assert.deepEqual(takeAck(host, 'versus:hex_reveal', coords(closed[1]), game.roomId).map(c => c.response),
    [{ ok: false, reason: 'IGNORED' }]); // le « ? » protège la case
  assert.deepEqual(takeAck(host, 'versus:hex_reveal', coords(closed[2]), game.roomId).map(c => c.response), [{ ok: true }]);
});

test('Versus Flash : avant le go, révélation et marque refusées ; l’accusé du « prêt » est ok', async () => {
  const game = await versusSetup({ gameType: 'minesweeper', style: 'flash' });
  const [host, guest] = game.seats;
  assert.deepEqual(takeAck(host, 'versus:ms_click', { x: 0, y: 0 }, game.roomId).map(c => c.response),
    [{ ok: false, reason: 'START_LOCKED' }]);
  assert.deepEqual(takeAck(host, 'versus:ms_flag', { x: 0, y: 0, mark: 1 }, game.roomId).map(c => c.response),
    [{ ok: false, reason: 'START_LOCKED' }]);
  assert.deepEqual(takeAck(host, 'versus:start_ready', {}, game.roomId).map(c => c.response), [{ ok: true }]);
  assert.deepEqual(takeAck(guest, 'versus:start_ready', {}, game.roomId).map(c => c.response), [{ ok: true }]);
  assert.equal(game.match.startSyncDone, true);
});

test('Versus : sans accusé, les actions fonctionnent comme avant', async () => {
  const game = await versusSetup({ gameType: 'minesweeper' });
  for (const seat of game.seats) ready(game, seat);
  const [host] = game.seats;
  const cell = host.player.game.grid.flat().find(c => !c.isOpen);
  host.socket.receive('versus:ms_flag', { roomId: game.roomId, x: cell.x, y: cell.y, mark: 1 });
  assert.equal(host.player.game.grid[cell.y][cell.x].flag, 1);
});

// --- De bout en bout : le vrai client (file d'actions, surcouche de marques, deltas) face aux vrais handlers ---

let client;
before(async () => {
  const load = name => import(pathToFileURL(path.join(__dirname, `../../client/src/utils/${name}.ts`)).href);
  client = Object.assign({}, ...await Promise.all(['cellFlow', 'cellRules', 'deltas', 'ackEmit'].map(load)));
});

const tick = () => new Promise(resolve => setImmediate(resolve));

// Joue le rôle de VersusGame : la vue serveur reçue (états complets et deltas, appliqués à la demande pour simuler
// la latence), la file d'actions en vol et les marques optimistes. L'accusé revient de façon synchrone.
function playerClient(seat, { hex = false } = {}) {
  const model = { state: null };
  const absorb = () => {
    for (const { event, payload } of seat.socket.drain()) {
      if (event === 'versus:delta') model.state = client.applyVersusDelta(model.state, payload);
      else if (['versus:match_start', 'versus:state_update', 'versus:board_advance', 'versus:start_sync_go'].includes(event)) {
        model.state = payload.state;
      } else if (event === 'versus:start_ready') model.state = { ...model.state, startSync: payload.startSync };
    }
  };
  absorb();
  const socket = {
    connected: true,
    timeout: () => ({ emit: (event, payload, callback) => seat.socket.receive(event, payload, response => callback(null, response)) }),
  };
  const grid = () => (hex ? model.state.view.grid : model.state.grid);
  const flow = client.createCellFlow({ cellState: key => (hex ? client.hexCellState : client.msCellState)(grid(), key) });
  const shown = () => (hex ? client.overlayHexGrid : client.overlayMsGrid)(grid(), flow.marks());
  return { model, absorb, socket, flow, grid, shown };
}

function flagMs(c, roomId, x, y, mark, { force = false } = {}) {
  const target = force ? mark : client.msMarkTarget(c.shown()[y][x], mark);
  assert.notEqual(target, null);
  return c.flow.mark(`${x},${y}`, target, () => client.emitWithAck(c.socket, 'versus:ms_flag', { roomId, x, y, mark: target }));
}

function flagHex(c, roomId, col, row, mark) {
  const target = client.hexMarkTarget(c.shown()[col][row], c.model.state.view.gameState, mark);
  assert.notEqual(target, null);
  return c.flow.mark(`${col},${row}`, target, () => client.emitWithAck(c.socket, 'versus:hex_flag', { roomId, col, row, mark: target }));
}

test('de bout en bout : la marque s’affiche avant toute réponse, puis la vue serveur la confirme (cycle complet)', async () => {
  const game = await versusSetup({ gameType: 'minesweeper' });
  for (const seat of game.seats) ready(game, seat);
  const [host] = game.seats;
  const c = playerClient(host);
  const cell = host.player.game.grid.flat().find(k => !k.isOpen);
  const { x, y } = cell;

  for (const expected of [1, 2, 0]) {
    assert.equal(flagMs(c, game.roomId, x, y), 'sent'); // cycle local, marque explicite envoyée
    assert.equal(c.shown()[y][x].flag, expected, 'affichée tout de suite');
    assert.equal(c.grid()[y][x].flag, (expected + 2) % 3, 'la vue serveur n’a pas encore bougé');
    c.absorb(); // le delta arrive...
    c.flow.reconcile();
    await tick(); // ... puis l'accusé
    assert.equal(c.flow.marks().size, 0, 'surcouche retirée à la confirmation');
    assert.equal(c.grid()[y][x].flag, expected);
    assert.equal(host.player.game.grid[y][x].flag, expected);
  }
});

test('de bout en bout : accusé reçu avant la vue serveur, pas de clignotement ; la case se cale quand la vue arrive', async () => {
  const game = await versusSetup({ gameType: 'minesweeper' });
  for (const seat of game.seats) ready(game, seat);
  const [host] = game.seats;
  const c = playerClient(host);
  const { x, y } = host.player.game.grid.flat().find(k => !k.isOpen);

  flagMs(c, game.roomId, x, y);
  await tick(); // l'accusé passe avant le delta
  assert.equal(c.shown()[y][x].flag, 1, 'toujours le drapeau, pas de retour à vide entre les deux');
  c.absorb();
  c.flow.reconcile();
  assert.equal(c.flow.marks().size, 0);
  assert.equal(c.shown()[y][x].flag, 1);
});

test('de bout en bout : refus du serveur (case déjà ouverte côté serveur), retour arrière exact', async () => {
  const game = await versusSetup({ gameType: 'minesweeper' });
  for (const seat of game.seats) ready(game, seat);
  const [host] = game.seats;
  const c = playerClient(host);

  // Le serveur ouvre une case que ce client croit encore fermée (son delta n'est pas arrivé).
  const target = host.player.game.grid.flat().find(k => !k.isOpen && !k.isMine);
  host.socket.receive('versus:ms_click', { roomId: game.roomId, x: target.x, y: target.y });
  assert.equal(target.isOpen, true);
  assert.equal(c.grid()[target.y][target.x].isOpen, false);

  assert.equal(flagMs(c, game.roomId, target.x, target.y), 'sent');
  assert.equal(c.shown()[target.y][target.x].flag, 1, 'optimiste tant que le serveur n’a pas répondu');
  await tick();
  assert.equal(c.flow.marks().size, 0, 'refus : la marque est retirée');
  assert.equal(c.shown()[target.y][target.x].flag, 0);
  assert.equal(host.player.game.grid[target.y][target.x].flag, 0, 'et rien n’a été appliqué côté serveur');
  c.absorb();
  assert.equal(c.shown()[target.y][target.x].isOpen, true);
});

test('de bout en bout : avant le go le client ne prédit rien ; forcée, la marque est refusée puis retirée', async () => {
  const game = await versusSetup({ gameType: 'minesweeper' });
  const [host] = game.seats;
  const c = playerClient(host);
  assert.equal(client.startBlocksMarks(c.model.state.startSync), true);

  flagMs(c, game.roomId, 1, 1, 1, { force: true }); // un client mal élevé
  assert.equal(c.shown()[1][1].flag, 1);
  await tick();
  assert.equal(c.flow.marks().size, 0);
  assert.equal(host.player.game.grid[1][1].flag, 0);

  for (const seat of game.seats) ready(game, seat);
  c.absorb();
  assert.equal(client.startBlocksMarks(c.model.state.startSync), false);
});

test('de bout en bout : plusieurs marques rapides sur la même case, la dernière l’emporte sans retour intermédiaire', async () => {
  const game = await versusSetup({ gameType: 'minesweeper' });
  for (const seat of game.seats) ready(game, seat);
  const [host] = game.seats;
  const c = playerClient(host);
  const { x, y } = host.player.game.grid.flat().find(k => !k.isOpen);

  flagMs(c, game.roomId, x, y); // 0 -> 1
  flagMs(c, game.roomId, x, y); // 1 -> 2
  assert.equal(c.shown()[y][x].flag, 2);
  assert.equal(host.player.game.grid[y][x].flag, 2, 'le serveur a reçu les deux marques explicites dans l’ordre');
  await tick();
  assert.equal(c.shown()[y][x].flag, 2);
  c.absorb();
  c.flow.reconcile();
  assert.equal(c.flow.marks().size, 0);
  assert.equal(c.shown()[y][x].flag, 2);
});

test('de bout en bout Hexcells : cycle drapeau, « ? », vide ; refus sur case ouverte, aucune marque sur un drapeau automatique', async () => {
  const game = await versusSetup({ gameType: 'hexcells' });
  for (const seat of game.seats) ready(game, seat);
  const [host] = game.seats;
  const c = playerClient(host, { hex: true });
  const hexGame = host.player.game;
  const closed = hexGame.grid.flat().find(k => k.active && !k.revealed && !k.isMine);
  const { col, row } = closed;
  const markOf = k => (k.flagged ? 1 : k.questioned ? 2 : 0);

  for (const expected of [1, 2, 0]) {
    assert.equal(flagHex(c, game.roomId, col, row), 'sent');
    assert.equal(markOf(c.shown()[col][row]), expected);
    c.absorb();
    c.flow.reconcile();
    await tick();
    assert.equal(c.flow.marks().size, 0);
    assert.equal(markOf(c.grid()[col][row]), expected);
    assert.equal(markOf(hexGame.grid[col][row]), expected);
  }

  // Révélée côté serveur, inconnue du client : refus puis retour arrière.
  const other = hexGame.grid.flat().find(k => k.active && !k.revealed && !k.isMine && k !== closed);
  hexGame.reveal(other.col, other.row);
  assert.equal(c.grid()[other.col][other.row].revealed, false);
  flagHex(c, game.roomId, other.col, other.row, 1);
  assert.equal(markOf(c.shown()[other.col][other.row]), 1);
  await tick();
  assert.equal(c.flow.marks().size, 0);
  assert.equal(markOf(c.shown()[other.col][other.row]), 0);

  // Une mine révélée devient un drapeau automatique : le client ne propose plus aucune marque dessus.
  const mine = hexGame.grid.flat().find(k => k.active && k.isMine && !k.revealed && !k.flagged && !k.questioned);
  host.socket.receive('versus:hex_reveal', { roomId: game.roomId, col: mine.col, row: mine.row });
  c.absorb();
  const view = c.grid()[mine.col][mine.row];
  assert.equal(view.autoFlagged, true);
  assert.equal(client.hexMarkTarget(view, c.model.state.view.gameState, 0), null);
});
