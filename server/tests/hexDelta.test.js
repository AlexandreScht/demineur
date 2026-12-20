'use strict';

// Deltas Hexcells (solo et coop) : « vue initiale + deltas = toClientView complète », lineHints envoyés une
// seule fois, invariants anti-triche, resynchronisation, clients sans deltas, taille des messages.
// L'application des deltas est celle du vrai client (client/src/utils/deltas.ts).

const { test, before, beforeEach, afterEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { registerHexcellsHandlers } = require('../handlers/hexcells');
const { rooms } = require('../rooms');
const { createRng, randInt } = require('../rng');
const { createFakeNetwork, wire } = require('./helpers/fakeNetwork');

let client; // { applyHexDelta, checkRev, revOf } du vrai client
before(async () => {
  client = await import(pathToFileURL(path.join(__dirname, '../../client/src/utils/deltas.ts')).href);
});
beforeEach(() => rooms.clear());
afterEach(() => {
  mock.restoreAll();
  rooms.clear();
});

const DELTA_KEYS = new Set(['roomId', 'rev', 'changes', 'minesLeft', 'exploded', 'mistakes', 'gameState']);
const CLOSED_HEX_KEYS = new Set(['col', 'row', 'active', 'revealed', 'flagged', 'questioned']);
const INFINITE_OPTIONS = { restoreTool: true, restoreHeart: true, heartEvery: 3 };

const BASE_SETTINGS = {
  cols: 7, rows: 6, orientation: 'pointy', noGuess: false, holeDensity: 0.1, mineDensity: 0.2,
  hintsCount: 2, mistakesAllowed: 2,
};

// Joue le rôle de HexGame.tsx : applique les événements reçus par une socket à une vue locale.
class HexClientModel {
  constructor(socket) {
    this.socket = socket;
    this.view = null;
    this.rev = null;
    this.deltas = 0;
    this.fulls = 0;
    this.deltaBytes = [];
    this.fullBytes = [];
    this.lineHintsInDeltas = 0;
    this.terminal = false; // dernière vue complète = celle de hex:game_over / hex:game_win (mines révélées)
  }

  absorb() {
    for (const { event, payload, bytes } of this.socket.drain()) this.handle(event, payload, bytes);
  }

  handle(event, payload, bytes) {
    if (event !== 'hex:hint_result' && event !== 'hex:delta') this.terminal = event === 'hex:game_over' || event === 'hex:game_win';
    switch (event) {
      case 'hex:init_game':
      case 'hex:level_complete':
        this.view = payload.view;
        this.rev = client.revOf(payload);
        this.fulls += 1;
        break;
      case 'hex:update':
        this.view = {
          ...payload.view, mistakes: payload.mistakes, hintsLeft: payload.hintsLeft, gameState: payload.gameState,
        };
        this.rev = client.revOf(payload);
        this.fulls += 1;
        this.fullBytes.push(bytes);
        break;
      case 'hex:game_over':
      case 'hex:game_win':
        this.view = { ...payload.view, gameState: event === 'hex:game_over' ? 'lost' : 'won', mistakes: payload.mistakes };
        this.rev = client.revOf(payload);
        this.fulls += 1;
        break;
      case 'hex:hint_result':
        this.view = { ...this.view, hintsLeft: payload.hintsLeft };
        break;
      case 'hex:delta': {
        assert.equal(client.checkRev(this.rev, payload.rev), 'apply', 'les révisions se suivent sans trou');
        assertHexDeltaIsPublic(payload);
        if ('lineHints' in payload) this.lineHintsInDeltas += 1;
        this.rev = payload.rev;
        this.view = client.applyHexDelta(this.view, payload);
        assert.ok(this.view, 'le delta doit s’appliquer à la vue locale');
        this.deltas += 1;
        this.deltaBytes.push(bytes);
        break;
      }
      default:
    }
  }
}

function assertHexDeltaIsPublic(delta) {
  for (const key of Object.keys(delta)) assert.ok(DELTA_KEYS.has(key), `champ inattendu dans un delta : ${key}`);
  assert.ok(!('lineHints' in delta) && !('view' in delta) && !('grid' in delta));
  for (const cell of delta.changes) {
    if (cell.revealed) continue;
    for (const key of Object.keys(cell)) assert.ok(CLOSED_HEX_KEYS.has(key), `case fermée : champ ${key}`);
    assert.equal(cell.isMine, undefined);
    assert.equal(cell.adjacentMines, undefined);
  }
}

const ctxFor = extra => ({
  accKey: (pseudo, tag) => `${pseudo}#${tag}`,
  db: {
    select: () => ({ from: () => ({ where: async () => [] }) }),
    update: () => ({ set: () => ({ where: async () => {} }) }),
  },
  ...extra,
});

// Une salle : l'hôte, et un invité qui la rejoint. `deltas` : qui annonce les deltas.
async function startRoom({
  mode = 'classic', settings = {}, deltas = [true, true], ctxExtra = {}, guest = true, seed = 'room',
} = {}) {
  // Le moteur Hexcells tire ses plateaux de Math.random : reproductible, pour pouvoir rejouer un échec.
  if (Math.random.mock) Math.random.mock.restore();
  mock.method(Math, 'random', createRng(`${seed}:math`));
  const net = createFakeNetwork();
  const ctx = ctxFor(ctxExtra);
  const register = (io, socket) => registerHexcellsHandlers(io, socket, ctx);
  const host = net.connect('hote', { deltas: deltas[0], account: { pseudo: 'hote', tag: 'ABCD' }, handlers: [register] });
  await host.receive('hex:create_room', {
    mode, settings: { ...BASE_SETTINGS, ...settings }, infiniteOptions: INFINITE_OPTIONS,
  });
  const roomId = host.events('hex:room_created')[0].payload.roomId;
  const room = rooms.get(roomId);
  const seats = [{ socket: host, model: new HexClientModel(host) }];
  if (guest) {
    const second = net.connect('invite', { deltas: deltas[1], account: { pseudo: 'invite', tag: 'EFGH' }, handlers: [register] });
    await second.receive('hex:join_room', { roomId });
    seats.push({ socket: second, model: new HexClientModel(second) });
  }
  for (const seat of seats) seat.model.absorb();
  return { net, ctx, roomId, room, seats };
}

// Les mines ne sont révélées que par game_over / game_win ; un niveau qui démarre déjà gagné
// (petit plateau en Infini) n'a pas de mines révélées.
const serverView = (room, revealAll = false) => wire(room.game.toClientView({ revealAll }));

function assertSynced(room, seat, context) {
  assert.deepEqual(seat.model.view, serverView(room, seat.model.terminal), context);
}

async function randomAction(room, roomId, seat, rng) {
  const { game } = room;
  const pick = list => list[randInt(list.length, rng)];
  const active = game.grid.flat().filter(cell => cell.active);
  const roll = rng();
  if (roll < 0.03) return seat.socket.receive('hex:restart', { roomId });
  if (roll < 0.06) {
    return seat.socket.receive('hex:reveal', { roomId, ...pick([{ col: 'x', row: 1 }, { col: 99, row: 99 }, { col: 1.5, row: 2 }, {}]) });
  }
  if (roll < 0.62) {
    const safe = active.filter(cell => !cell.isMine && !cell.revealed);
    const pool = rng() < 0.75 && safe.length ? safe : active;
    const cell = pick(pool);
    return seat.socket.receive('hex:reveal', { roomId, col: cell.col, row: cell.row });
  }
  if (roll < 0.88) {
    const cell = pick(game.grid.flat());
    return seat.socket.receive('hex:flag', { roomId, col: cell.col, row: cell.row, mark: pick([undefined, 0, 1, 2]) });
  }
  return seat.socket.receive('hex:hint', { roomId });
}

const VARIANTS = [];
for (const mode of ['classic', 'infinite']) {
  for (const settings of [
    {},
    { noGuess: true },
    { showLineHints: false, mistakesAllowed: 0 },
    { mistakesAllowed: -1, hintsCount: 1 },
    { orientation: 'flat', mistakesAllowed: 3 },
    { distantIndices: false, mineDensity: 0.3 },
    { holeDensity: 0, cols: 5, rows: 5, mistakesAllowed: 1 },
  ]) VARIANTS.push({ mode, settings });
}
// DELTA_SEED_SALT=x : autres séquences, pour chercher un contre-exemple à la main.
const SEED_SALT = process.env.DELTA_SEED_SALT ? `${process.env.DELTA_SEED_SALT}:` : '';
const SEQUENCES_PER_VARIANT = 15; // 14 variantes x 15 = 210 séquences

test(`propriété : vue initiale + deltas = toClientView complète (${VARIANTS.length * SEQUENCES_PER_VARIANT} séquences aléatoires)`, async (t) => {
  const totals = { sequences: 0, steps: 0, deltas: 0, fulls: 0, lost: 0, won: 0, levels: 0 };
  for (const variant of VARIANTS) {
    for (let n = 0; n < SEQUENCES_PER_VARIANT; n += 1) {
      const seed = `hexprop:${SEED_SALT}${variant.mode}:${JSON.stringify(variant.settings)}:${n}`;
      const rng = createRng(seed);
      // Une séquence sur trois : l'invité n'annonce pas les deltas (salle mixte).
      const mixed = n % 3 === 2;
      const { roomId, room, seats } = await startRoom({ ...variant, deltas: [true, !mixed], seed });
      const events = { lost: 0, won: 0, levels: 0 };
      for (let step = 0; step < 90; step += 1) {
        const seat = seats[rng() < 0.6 ? 0 : 1];
        await randomAction(room, roomId, seat, rng);
        totals.steps += 1;
        for (const s of seats) {
          for (const { event } of s.socket.inbox) {
            if (s === seats[0] && event === 'hex:game_over') events.lost += 1;
            if (s === seats[0] && event === 'hex:game_win') events.won += 1;
            if (s === seats[0] && event === 'hex:level_complete') events.levels += 1;
          }
          s.model.absorb();
        }
        for (const s of seats) assertSynced(room, s, `${JSON.stringify(variant)} #${n} étape ${step} (${s.socket.id})`);
      }
      totals.sequences += 1;
      totals.lost += events.lost;
      totals.won += events.won;
      totals.levels += events.levels;
      for (const s of seats) {
        totals.deltas += s.model.deltas;
        totals.fulls += s.model.fulls;
        if (s !== seats[1] || !mixed) continue;
        assert.equal(s.model.deltas, 0, 'un invité sans deltas ne reçoit jamais hex:delta');
        assert.equal(s.model.rev, null);
      }
      rooms.clear();
    }
  }
  t.diagnostic(JSON.stringify(totals));
  assert.equal(totals.sequences, 210);
  assert.ok(totals.deltas > 2000, `deltas appliqués : ${totals.deltas}`);
  assert.ok(totals.lost > 10, `défaites : ${totals.lost}`);
  assert.ok(totals.won + totals.levels > 10, `victoires : ${totals.won + totals.levels}`);
});

test('la génération envoie la vue complète une seule fois (lineHints), puis seulement des deltas', async () => {
  const { roomId, room, seats } = await startRoom({ settings: { noGuess: true, mistakesAllowed: 60 } });
  const [host, guest] = seats;
  assert.equal(host.model.view.lineHints, null, 'pas d’indices de ligne avant le premier clic');

  const first = room.game.grid.flat().find(cell => cell.active);
  host.socket.receive('hex:reveal', { roomId, col: first.col, row: first.row });
  const [generation] = host.socket.events('hex:update');
  assert.ok(generation, 'la vue complète part à la génération');
  assert.ok(Array.isArray(generation.payload.view.lineHints) && generation.payload.view.lineHints.length > 0);
  assert.equal(generation.payload.rev, room.rev ?? 0);
  assert.equal(host.socket.events('hex:delta').length, 0);
  seats.forEach(seat => seat.model.absorb());

  // Ensuite : jamais de lineHints ni de vue dans un delta, toutes cases comprises.
  const rng = createRng('after-generation');
  for (let i = 0; i < 40; i += 1) {
    await randomAction(room, roomId, seats[i % 2], rng);
    for (const { event, payload } of host.socket.inbox) {
      if (event === 'hex:delta') assert.ok(!('lineHints' in payload) && !('view' in payload));
      assert.notEqual(event, 'hex:update', 'plus de vue complète après la génération');
      if (['hex:level_complete', 'hex:game_over', 'hex:game_win', 'hex:init_game'].includes(event)) break;
    }
    seats.forEach(seat => seat.model.absorb());
    assertSynced(room, host, `étape ${i}`);
    assertSynced(room, guest, `étape ${i}`);
    if (room.game.state !== 'playing') break;
  }
  assert.ok(host.model.deltas > 5);
  assert.equal(host.model.lineHintsInDeltas, 0);
});

test('un delta de drapeau ne porte qu’une case, sans aucune donnée cachée', async () => {
  const { roomId, room, seats } = await startRoom({ settings: { mistakesAllowed: 3 } });
  const [host] = seats;
  const first = room.game.grid.flat().find(cell => cell.active);
  host.socket.receive('hex:reveal', { roomId, col: first.col, row: first.row });
  host.model.absorb();
  host.socket.drain();

  const mine = room.game.grid.flat().find(cell => cell.active && cell.isMine && !cell.revealed);
  host.socket.receive('hex:flag', { roomId, col: mine.col, row: mine.row, mark: 1 });
  const [{ payload }] = host.socket.events('hex:delta');
  assert.deepEqual(payload.changes, [{ col: mine.col, row: mine.row, active: true, revealed: false, flagged: true }]);
  assert.equal(payload.minesLeft, room.game.minesLeft);
  assert.ok(!JSON.stringify(payload).includes('isMine'), 'un drapeau juste ne révèle pas que la case est minée');
});

test('salle mixte : les sockets avec deltas reçoivent hex:delta, les autres hex:update ; états complets avec rev', async () => {
  const { roomId, room, seats } = await startRoom({ deltas: [true, false] });
  const [recent, legacy] = seats;
  assert.equal(recent.model.rev, room.rev ?? 0, 'init_game porte la révision de base');
  assert.equal(legacy.model.rev, null, 'init_game sans rev pour le client sans deltas');

  const first = room.game.grid.flat().find(cell => cell.active);
  recent.socket.receive('hex:reveal', { roomId, col: first.col, row: first.row });
  seats.forEach(seat => seat.model.absorb());
  const target = room.game.grid.flat().find(cell => cell.active && !cell.revealed && !cell.isMine);
  recent.socket.receive('hex:reveal', { roomId, col: target.col, row: target.row });
  assert.equal(recent.socket.events('hex:delta').length, 1);
  assert.equal(recent.socket.events('hex:update').length, 0);
  assert.equal(legacy.socket.events('hex:delta').length, 0);
  const [update] = legacy.socket.events('hex:update');
  assert.ok(update.payload.view && !('rev' in update.payload));
  seats.forEach(seat => seat.model.absorb());
  assert.deepEqual(legacy.model.view, serverView(room));
  assert.deepEqual(recent.model.view, serverView(room));

  // Restart : la révision continue, elle ne revient pas en arrière.
  const before = room.rev;
  await recent.socket.receive('hex:restart', { roomId });
  const [init] = recent.socket.events('hex:init_game');
  assert.equal(init.payload.rev, before);
  assert.ok(!('rev' in legacy.socket.events('hex:init_game')[0].payload));
});

test('trou de révision : hex:resync renvoie la vue complète avec sa révision, au plus une fois par seconde', async () => {
  const clock = { t: 10_000 };
  const { net, ctx, roomId, room, seats } = await startRoom({ ctxExtra: { now: () => clock.t }, settings: { mistakesAllowed: 3 } });
  const [host] = seats;
  const first = room.game.grid.flat().find(cell => cell.active);
  host.socket.receive('hex:reveal', { roomId, col: first.col, row: first.row });
  host.model.absorb();
  const known = host.model.rev;

  let flags = 0;
  const flagAny = () => {
    const cell = room.game.grid.flat().find(c => c.active && !c.revealed);
    flags += 1;
    host.socket.receive('hex:flag', { roomId, col: cell.col, row: cell.row, mark: (flags % 2) + 1 });
  };
  flagAny(); // perdu en route
  host.socket.drain();
  flagAny();
  const [late] = host.socket.events('hex:delta');
  assert.equal(client.checkRev(known, late.payload.rev), 'gap');
  host.socket.drain();

  host.socket.receive('hex:resync', { roomId });
  const [reply, ...others] = host.socket.inbox;
  assert.equal(others.length, 0);
  assert.equal(reply.event, 'hex:update');
  assert.equal(reply.payload.rev, room.rev);
  host.model.absorb();
  assertSynced(room, host, 'après resync');

  flagAny();
  host.model.absorb();
  assertSynced(room, host, 'delta après resync');

  host.socket.receive('hex:resync', { roomId });
  host.socket.drain();
  clock.t += 200;
  host.socket.receive('hex:resync', { roomId });
  assert.equal(host.socket.inbox.length, 0);
  clock.t += 1500;
  host.socket.receive('hex:resync', { roomId });
  assert.equal(host.socket.inbox.length, 1);

  const outsider = net.connect('intrus', { deltas: true, handlers: [(io, socket) => registerHexcellsHandlers(io, socket, ctx)] });
  outsider.receive('hex:resync', { roomId });
  assert.equal(outsider.inbox.length, 0);
});

test('taille d’un message par clic en Hexcells (solo) : delta moyen < 500 o contre la vue complète', async (t) => {
  const deltaBytes = [];
  const fullBytes = [];
  for (let n = 0; n < 6; n += 1) {
    rooms.clear();
    const { roomId, room, seats } = await startRoom({
      guest: false, seed: `hexsize:${n}`, settings: { cols: 19, rows: 16, mineDensity: 0.27, mistakesAllowed: 1, hintsCount: 2, noGuess: true },
    });
    const [host] = seats;
    const rng = createRng(`hexsize:${n}`);
    const first = room.game.grid.flat().find(cell => cell.active);
    host.socket.receive('hex:reveal', { roomId, col: first.col, row: first.row });
    host.socket.drain();
    while (room.game.state === 'playing') {
      const safe = room.game.grid.flat().filter(cell => cell.active && !cell.isMine && !cell.revealed);
      if (safe.length === 0) break;
      const cell = safe[randInt(safe.length, rng)];
      host.socket.drain();
      host.socket.receive('hex:reveal', { roomId, col: cell.col, row: cell.row });
      const [message] = host.socket.inbox;
      if (message?.event === 'hex:delta') {
        deltaBytes.push(message.bytes);
        fullBytes.push(Buffer.byteLength(JSON.stringify({
          roomId, view: room.game.toClientView(), exploded: false, mistakes: 0, hintsLeft: 0, gameState: 'playing',
        })));
      }
    }
  }
  const mean = list => list.reduce((a, b) => a + b, 0) / list.length;
  t.diagnostic(`Hexcells solo difficile : ${deltaBytes.length} clics, delta moyen ${mean(deltaBytes).toFixed(0)} o `
    + `(max ${Math.max(...deltaBytes)} o), vue complète moyenne ${mean(fullBytes).toFixed(0)} o`);
  assert.ok(deltaBytes.length > 100);
  assert.ok(mean(deltaBytes) < 500, `taille moyenne d'un delta : ${mean(deltaBytes).toFixed(0)} o`);
});
