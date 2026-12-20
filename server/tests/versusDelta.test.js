'use strict';

// Deltas Versus : « état initial + deltas = état complet », invariants anti-triche, resynchronisation,
// repli sur les états complets pour les clients sans deltas, taille des messages.
// L'application des deltas est celle du vrai client (client/src/utils/deltas.ts).

const { test, before, afterEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { registerVersusHandlers } = require('../handlers/versus');
const { ProgressThrottle } = require('../versus/progressThrottle');
const { rooms } = require('../rooms');
const { createRng, randInt } = require('../rng');
const { createFakeNetwork, wire } = require('./helpers/fakeNetwork');

let client; // { applyVersusDelta, checkRev, revOf } du vrai client
before(async () => {
  client = await import(pathToFileURL(path.join(__dirname, '../../client/src/utils/deltas.ts')).href);
});

afterEach(() => {
  for (const { versus } of rooms.values()) versus?.cleanup();
  rooms.clear();
});

const DELTA_KEYS = new Set([
  'roomId', 'boardIndex', 'rev', 'changes', 'hp', 'scansAvailable', 'mistakes', 'hintsLeft', 'minesLeft',
  'progressPct', 'exploded', 'lastHint',
]);
const OPPONENT_PROGRESS_KEYS = new Set([
  'pseudo', 'tag', 'boardIndex', 'boardsCleared', 'totalRounds', 'hp', 'maxHp', 'alive', 'connected', 'progressPct',
]);
// Ce qu'une case fermée a le droit de montrer.
const CLOSED_MS_KEYS = new Set(['x', 'y', 'isOpen', 'flag', 'scanned', 'given']);
const CLOSED_HEX_KEYS = new Set(['col', 'row', 'active', 'revealed', 'flagged', 'questioned']);

const MS_CONFIG = { difficulty: 'custom', rows: 8, cols: 8, mines: 9, hp: 2, scansAvailable: 2, noGuess: false };
const HEX_SETTINGS = {
  cols: 6, rows: 5, orientation: 'pointy', noGuess: false,
  holeDensity: 0, mineDensity: 0.15, hintsCount: 2, mistakesAllowed: 1,
};
const INFINITE_OPTIONS = { restoreTool: true, restoreHeart: true, heartEvery: 3 };

function baseConfig(overrides) {
  return {
    rounds: 3, minesweeperConfig: MS_CONFIG, hexSettings: HEX_SETTINGS, infiniteOptions: INFINITE_OPTIONS,
    ...overrides,
  };
}

// Joue le rôle de page.tsx : applique les événements reçus par une socket à un état local.
class ClientModel {
  constructor(socket) {
    this.socket = socket;
    this.state = null;
    this.rev = null;
    this.boardIndex = 0;
    this.opponent = null;
    this.matchEnded = false;
    this.deltas = 0;
    this.fulls = 0;
    this.deltaBytes = [];
    this.fullBytes = [];
    this.resyncs = 0;
  }

  absorb() {
    const received = this.socket.drain();
    for (const { event, payload, bytes } of received) this.handle(event, payload, bytes);
    return received;
  }

  handle(event, payload, bytes) {
    switch (event) {
      case 'versus:match_start':
      case 'versus:state_update':
      case 'versus:board_advance':
      case 'versus:start_sync_go':
        this.state = payload.state;
        this.rev = client.revOf(payload);
        this.boardIndex = payload.boardIndex;
        if (payload.opponent) this.opponent = payload.opponent;
        this.fulls += 1;
        this.fullBytes.push(bytes);
        break;
      case 'versus:start_ready':
        this.state = { ...this.state, startSync: payload.startSync };
        break;
      case 'versus:delta': {
        assert.equal(client.checkRev(this.rev, payload.rev), 'apply', 'les révisions se suivent sans trou');
        assert.equal(payload.boardIndex, this.boardIndex);
        assertDeltaIsPublic(payload);
        this.rev = payload.rev;
        this.state = client.applyVersusDelta(this.state, payload);
        assert.ok(this.state, 'le delta doit s’appliquer à l’état local');
        this.deltas += 1;
        this.deltaBytes.push(bytes);
        break;
      }
      case 'versus:opponent_progress':
        assertOpponentProgressKeys(payload.opponent);
        this.opponent = payload.opponent;
        break;
      case 'versus:match_end':
        this.matchEnded = true;
        break;
      default:
    }
  }
}

function assertOpponentProgressKeys(opponent) {
  for (const key of Object.keys(opponent)) assert.ok(OPPONENT_PROGRESS_KEYS.has(key), `champ inattendu : ${key}`);
}

function assertDeltaIsPublic(delta) {
  for (const key of Object.keys(delta)) assert.ok(DELTA_KEYS.has(key), `champ inattendu dans un delta : ${key}`);
  for (const cell of delta.changes) {
    if ('x' in cell) {
      if (!cell.isOpen) {
        for (const key of Object.keys(cell)) assert.ok(CLOSED_MS_KEYS.has(key), `case fermée : champ ${key}`);
        assert.equal(cell.isMine, undefined);
        assert.equal(cell.neighborCount, undefined);
        assert.equal(cell.lyingNumbers, undefined);
      }
    } else if (!cell.revealed) {
      for (const key of Object.keys(cell)) assert.ok(CLOSED_HEX_KEYS.has(key), `case fermée : champ ${key}`);
      assert.equal(cell.isMine, undefined);
      assert.equal(cell.adjacentMines, undefined);
    }
  }
}

const accKey = (pseudo, tag) => `${pseudo}#${tag}`;

// Une partie complète : deux joueurs, un par socket. `deltas` : quels joueurs annoncent les deltas.
async function startGame({
  gameType, style = 'full', format = 'rounds', seed = 'delta-seed', deltas = [true, true],
  ctxExtra = {}, ...overrides
}) {
  const net = createFakeNetwork();
  const ctx = {
    masterSeed: seed,
    runTask: null,
    accKey,
    db: { update: () => ({ set: () => ({ where: async () => {} }) }) },
    ...ctxExtra,
  };
  const register = (io, socket) => registerVersusHandlers(io, socket, ctx);
  const host = net.connect('host', { deltas: deltas[0], account: { pseudo: 'Hote', tag: 'HOST' }, handlers: [register] });
  const guest = net.connect('guest', { deltas: deltas[1], account: { pseudo: 'Invite', tag: 'GUST' }, handlers: [register] });
  await host.receive('versus:create_room', baseConfig({ gameType, style, format, ...overrides }));
  const [room] = rooms.values();
  const { id: roomId, versus: match } = room;
  await guest.receive('versus:join_room', { roomId });
  host.receive('versus:start', { roomId });
  assert.equal(match.status, 'playing');
  const [p1, p2] = match.players.values();
  const game = {
    net, ctx, roomId, match, room,
    seats: [
      { socket: host, player: p1, model: new ClientModel(host) },
      { socket: guest, player: p2, model: new ClientModel(guest) },
    ],
  };
  for (const seat of game.seats) seat.model.absorb();
  return game;
}

function sendReady(game, seat) {
  const { match, roomId } = game;
  if (match.config.style === 'flash') return seat.socket.receive('versus:start_ready', { roomId });
  const event = match.gameType === 'hexcells' ? 'versus:hex_reveal' : 'versus:ms_click';
  return seat.socket.receive(event, { roomId, ...seat.player.startCell });
}

function unlockStart(game) {
  for (const seat of game.seats) sendReady(game, seat);
  assert.equal(game.match.startSyncDone, true);
  for (const seat of game.seats) seat.model.absorb();
}

function serverState(game, seat) {
  return wire(game.match.getPlayerState(seat.player.accountKey));
}

function assertSynced(game, seat, context) {
  assert.deepEqual(seat.model.state, serverState(game, seat), context);
}

// --- Actions aléatoires --------------------------------------------------------------------------

function closedCells(player, match, { safeOnly }) {
  const isHex = match.gameType === 'hexcells';
  return player.game.grid.flat().filter(cell => (isHex ? cell.active && !cell.revealed : !cell.isOpen)
    && !(safeOnly && cell.isMine));
}

function randomAction(game, seat, rng) {
  const { match, roomId } = game;
  const { player } = seat;
  const isHex = match.gameType === 'hexcells';
  const pick = list => list[randInt(list.length, rng)];
  const coords = cell => (isHex ? { col: cell.col, row: cell.row } : { x: cell.x, y: cell.y });
  const any = player.game.grid.flat();
  const roll = rng();
  const mark = pick([undefined, 0, 1, 2]);

  if (roll < 0.04) { // entrées invalides : jamais d'émission
    const garbage = pick([{ x: 'a', y: 1 }, { x: -1, y: 99 }, { x: 1.5, y: 2 }, { col: 99, row: 99 }, {}]);
    return seat.socket.receive(pick(['versus:ms_click', 'versus:hex_reveal', 'versus:ms_flag']), { roomId, ...garbage });
  }
  if (roll < 0.62) {
    const pool = rng() < 0.75 ? closedCells(player, match, { safeOnly: true }) : any;
    const cell = pool.length ? pick(pool) : pick(any);
    return seat.socket.receive(isHex ? 'versus:hex_reveal' : 'versus:ms_click', { roomId, ...coords(cell) });
  }
  if (roll < 0.86) {
    return seat.socket.receive(isHex ? 'versus:hex_flag' : 'versus:ms_flag', { roomId, ...coords(pick(any)), mark });
  }
  if (isHex) return seat.socket.receive('versus:hex_hint', { roomId });
  return seat.socket.receive('versus:ms_scan', { roomId, ...coords(pick(any)) });
}

function playRandomSequence(game, rng, maxSteps) {
  const stats = { steps: 0, boardAdvances: 0, deaths: 0, hits: 0 };
  for (let step = 0; step < maxSteps && game.match.status === 'playing'; step += 1) {
    const seat = game.seats[rng() < 0.5 ? 0 : 1];
    if (!seat.player.alive) continue;
    const hpBefore = seat.player.game.hp ?? seat.player.game.mistakes;
    randomAction(game, seat, rng);
    stats.steps += 1;
    for (const s of game.seats) {
      const received = s.model.absorb();
      for (const { event } of received) {
        if (event === 'versus:board_advance') stats.boardAdvances += 1;
        if (event === 'versus:match_end') stats.deaths += 1;
      }
    }
    if ((seat.player.game.hp ?? seat.player.game.mistakes) !== hpBefore) stats.hits += 1;
    if (game.match.status !== 'playing') break;
    for (const s of game.seats) assertSynced(game, s, `étape ${step} (${s.socket.id})`);
  }
  return stats;
}

const COMBOS = [];
for (const gameType of ['minesweeper', 'hexcells']) {
  for (const style of ['full', 'flash']) {
    for (const format of ['rounds', 'infinite']) COMBOS.push({ gameType, style, format });
  }
}
// DELTA_SEED_SALT=x : autres séquences, pour chercher un contre-exemple à la main.
const SEED_SALT = process.env.DELTA_SEED_SALT ? `${process.env.DELTA_SEED_SALT}:` : '';
const SEQUENCES_PER_COMBO = 26; // 8 combinaisons x 26 = 208 séquences

test(`propriété : état initial + deltas = getPlayerState complet (${COMBOS.length * SEQUENCES_PER_COMBO} séquences aléatoires)`, async (t) => {
  const totals = {
    sequences: 0, steps: 0, deltas: 0, fulls: 0, boardAdvances: 0, matchEnds: 0, hits: 0,
  };
  for (const combo of COMBOS) {
    for (let n = 0; n < SEQUENCES_PER_COMBO; n += 1) {
      const seed = `prop:${SEED_SALT}${combo.gameType}:${combo.style}:${combo.format}:${n}`;
      const rng = createRng(seed);
      // Une séquence sur deux joue le Démineur avec des chiffres menteurs (cases ouvertes à deux valeurs).
      const lying = n % 2 === 1 ? { minesweeperConfig: { ...MS_CONFIG, allowLying: true, lyingChance: 40 } } : {};
      const game = await startGame({ ...combo, seed, ...lying });
      for (const seat of game.seats) assertSynced(game, seat, `${seed} : état de départ`);
      unlockStart(game);
      for (const seat of game.seats) assertSynced(game, seat, `${seed} : après le go`);
      const stats = playRandomSequence(game, rng, 140);
      totals.sequences += 1;
      totals.steps += stats.steps;
      totals.boardAdvances += stats.boardAdvances;
      totals.matchEnds += stats.deaths;
      totals.hits += stats.hits;
      for (const seat of game.seats) {
        totals.deltas += seat.model.deltas;
        totals.fulls += seat.model.fulls;
      }
      for (const { versus } of rooms.values()) versus.cleanup();
      rooms.clear();
    }
  }
  t.diagnostic(JSON.stringify(totals));
  assert.equal(totals.sequences, 208);
  // La propriété ne doit pas être vide : de vrais deltas, des plateaux franchis, des erreurs, des fins de partie.
  assert.ok(totals.deltas > 2000, `deltas appliqués : ${totals.deltas}`);
  assert.ok(totals.boardAdvances > 20, `plateaux franchis : ${totals.boardAdvances}`);
  assert.ok(totals.hits > 50, `erreurs commises : ${totals.hits}`);
  assert.ok(totals.matchEnds > 20, `fins de partie : ${totals.matchEnds}`);
});

// --- Clients sans deltas -------------------------------------------------------------------------

test('un client sans deltas reçoit les états complets d’avant, sans rev ; un client récent reçoit des deltas', async () => {
  const game = await startGame({ gameType: 'minesweeper', deltas: [true, false] });
  unlockStart(game);
  const [recent, legacy] = game.seats;
  for (let i = 0; i < 6; i += 1) {
    for (const seat of game.seats) seat.model.absorb();
    const cell = closedCells(legacy.player, game.match, { safeOnly: true }).find(c => c.neighborCount > 0);
    legacy.socket.receive('versus:ms_click', { roomId: game.roomId, x: cell.x, y: cell.y });
    const received = legacy.socket.inbox.map(entry => entry.event);
    assert.ok(received.every(event => event !== 'versus:delta'));
    legacy.model.absorb();
  }
  for (const seat of game.seats) assert.equal(seat.model.matchEnded, false);
  assert.equal(legacy.model.deltas, 0);
  assert.equal(legacy.model.rev, null, 'un client sans deltas ne reçoit pas de rev');
  assert.ok(legacy.model.fulls >= 1);

  // Le joueur récent, lui, reçoit des deltas dont la révision se suit.
  const target = closedCells(recent.player, game.match, { safeOnly: true }).find(cell => cell.neighborCount > 0);
  recent.socket.receive('versus:ms_click', { roomId: game.roomId, x: target.x, y: target.y });
  const [delta] = recent.socket.events('versus:delta');
  assert.ok(delta);
  assert.equal(recent.socket.events('versus:state_update').length, 0);
  recent.model.absorb();
  assertSynced(game, recent, 'client récent');
});

test('versus:delta ne contient que des cases publiques et l’adversaire ne reçoit que la progression', async () => {
  const game = await startGame({ gameType: 'minesweeper', minesweeperConfig: { ...MS_CONFIG, allowLying: true, lyingChance: 50 } });
  unlockStart(game);
  const [host, guest] = game.seats;
  const rng = createRng('invariant');
  for (let i = 0; i < 25 && game.match.status === 'playing'; i += 1) randomAction(game, host, rng);
  const deltas = host.socket.events('versus:delta');
  assert.ok(deltas.length > 5);
  for (const { payload } of deltas) assertDeltaIsPublic(payload);
  const closedSeen = deltas.flatMap(({ payload }) => payload.changes).filter(cell => !cell.isOpen);
  assert.ok(closedSeen.length > 0, 'des marques de cases fermées figurent dans les deltas');
  // Rien de ce qui est caché ne part chez l'adversaire, hormis la progression.
  const forGuest = guest.socket.inbox.map(entry => entry.event);
  assert.ok(forGuest.every(event => event === 'versus:opponent_progress' || event === 'versus:lobby_state'
    || event === 'versus:start_ready' || event === 'versus:start_sync_go' || event === 'versus:match_start'));
  const raw = JSON.stringify(deltas);
  assert.ok(!raw.includes('seed') && !raw.includes('masterSeed') && !raw.includes('startCell'));
});

// --- Resynchronisation ---------------------------------------------------------------------------

test('trou de révision : le client le détecte, redemande l’état complet et repart de sa révision', async () => {
  const clock = { t: 1_000_000 };
  const game = await startGame({ gameType: 'minesweeper', ctxExtra: { now: () => clock.t } });
  unlockStart(game);
  const [host] = game.seats;
  const clickSafe = () => {
    const cell = closedCells(host.player, game.match, { safeOnly: true }).find(c => c.neighborCount > 0);
    host.socket.receive('versus:ms_click', { roomId: game.roomId, x: cell.x, y: cell.y });
  };

  clickSafe();
  host.model.absorb();
  const known = host.model.rev;
  assert.equal(known, host.player.rev);

  clickSafe(); // delta perdu en route
  host.socket.drain();
  clickSafe();
  const [lost] = host.socket.events('versus:delta');
  assert.equal(client.checkRev(known, lost.payload.rev), 'gap');
  assert.equal(client.checkRev(known, known), 'stale');
  assert.equal(client.checkRev(null, 1), 'gap');
  host.socket.drain();

  host.socket.receive('versus:resync', { roomId: game.roomId });
  const [reply, ...others] = host.socket.inbox;
  assert.equal(others.length, 0);
  assert.equal(reply.event, 'versus:state_update');
  assert.equal(reply.payload.rev, host.player.rev);
  host.model.absorb();
  assertSynced(game, host, 'après resync');
  assert.equal(host.model.rev, host.player.rev);

  clickSafe(); // les deltas suivants s'appliquent de nouveau
  host.model.absorb();
  assertSynced(game, host, 'delta après resync');

  // Pas plus d'une resynchronisation par seconde et par socket.
  host.socket.receive('versus:resync', { roomId: game.roomId });
  host.socket.drain();
  clock.t += 100;
  host.socket.receive('versus:resync', { roomId: game.roomId });
  assert.equal(host.socket.inbox.length, 0);
  clock.t += 1500;
  host.socket.receive('versus:resync', { roomId: game.roomId });
  assert.equal(host.socket.inbox.length, 1);

  // Salle inconnue ou socket étrangère : rien.
  const outsider = game.net.connect('outsider', { deltas: true, handlers: [(io, socket) => registerVersusHandlers(io, socket, game.ctx)] });
  outsider.receive('versus:resync', { roomId: game.roomId });
  host.socket.receive('versus:resync', { roomId: 'ZZZZZZ' });
  assert.equal(outsider.inbox.length, 0);
});

test('resync après la fin de partie : le résultat final, pas un plateau recouvert', async () => {
  const clock = { t: 5_000 };
  const game = await startGame({ gameType: 'minesweeper', rounds: 1, ctxExtra: { now: () => clock.t } });
  unlockStart(game);
  const [host, guest] = game.seats;
  host.socket.receive('versus:forfeit', { roomId: game.roomId });
  assert.equal(game.match.status, 'finished');
  host.socket.drain();
  guest.socket.drain();
  guest.socket.receive('versus:resync', { roomId: game.roomId });
  const [reply] = guest.socket.inbox;
  assert.equal(reply.event, 'versus:match_end');
  assert.equal(reply.payload.myRevealState.grid.flat().some(cell => cell.isMine), true);
});

// --- Progression de l'adversaire -----------------------------------------------------------------

test('ProgressThrottle : le premier envoi part, les suivants sont fusionnés, l’envoi final est garanti', () => {
  const timers = [];
  let now = 0;
  const throttle = new ProgressThrottle({
    minIntervalMs: 150,
    now: () => now,
    setTimer: (fn, ms) => { const timer = { fn, at: now + ms, cancelled: false }; timers.push(timer); return timer; },
    clearTimer: (timer) => { timer.cancelled = true; },
  });
  const sent = [];
  const send = (value, signature = 'same') => () => { sent.push(value); return signature; };
  const advance = (ms) => {
    now += ms;
    for (const timer of timers.filter(t => !t.cancelled && t.at <= now)) { timer.cancelled = true; timer.fn(); }
  };

  assert.equal(throttle.push('a', 'same', send(1)), true);
  assert.equal(throttle.push('a', 'same', send(2)), false);
  assert.equal(throttle.push('a', 'same', send(3)), false);
  assert.deepEqual(sent, [1]);
  advance(149);
  assert.deepEqual(sent, [1]);
  advance(1);
  assert.deepEqual(sent, [1, 3], 'un seul envoi différé, avec la dernière valeur');
  advance(1000);
  assert.deepEqual(sent, [1, 3]);

  // Fenêtre écoulée : envoi immédiat. Autre clé : fenêtre indépendante.
  assert.equal(throttle.push('a', 'same', send(4)), true);
  assert.equal(throttle.push('b', 'same', send(5)), true);
  // Changement structurel : immédiat même dans la fenêtre, et l'envoi différé disparaît.
  throttle.push('a', 'same', send(6));
  assert.equal(throttle.push('a', 'autre', send(7, 'autre')), true);
  advance(1000);
  assert.deepEqual(sent, [1, 3, 4, 5, 7]);
  // force : immédiat quoi qu'il arrive.
  assert.equal(throttle.push('a', 'autre', send(8, 'autre')), true, 'fenêtre écoulée');
  assert.equal(throttle.push('a', 'autre', send(9, 'autre')), false, 'dans la fenêtre : différé');
  assert.equal(throttle.push('a', 'autre', send(9, 'autre'), { force: true }), true);
  assert.equal(sent.at(-1), 9);
  // flush et cancel.
  throttle.push('a', 'autre', send(10, 'autre'));
  throttle.flush();
  assert.equal(sent.at(-1), 10);
  throttle.push('a', 'autre', send(11, 'autre'));
  throttle.cancel();
  advance(1000);
  assert.equal(sent.at(-1), 10);
});

function clickCell(game, seat, cell) {
  const { match, roomId } = game;
  return match.gameType === 'hexcells'
    ? seat.socket.receive('versus:hex_reveal', { roomId, col: cell.col, row: cell.row })
    : seat.socket.receive('versus:ms_click', { roomId, x: cell.x, y: cell.y });
}

// Cases sûres fermées dont l'ouverture ne s'étend pas (pas de zéro) et ne gagne pas le plateau.
function modestSafeCells(seat, match) {
  const cells = closedCells(seat.player, match, { safeOnly: true });
  if (cells.length <= 8) return [];
  const single = cells.filter(c => (match.gameType === 'hexcells' ? c.adjacentMines > 0 : c.neighborCount > 0));
  return single.length > 0 ? single : cells;
}

// Plateaux assez grands pour qu'il reste des cases à jouer après la première ouverture.
const BIG_BOARDS = {
  minesweeperConfig: { difficulty: 'custom', rows: 12, cols: 12, mines: 24, hp: 2, scansAvailable: 2, noGuess: false },
  hexSettings: {
    cols: 11, rows: 9, orientation: 'pointy', noGuess: false, holeDensity: 0, mineDensity: 0.25,
    hintsCount: 2, mistakesAllowed: 1,
  },
};

function progressEvents(seat) {
  return seat.socket.events('versus:opponent_progress').map(({ payload }) => payload.opponent);
}

const MODES = [];
for (const gameType of ['minesweeper', 'hexcells']) for (const style of ['full', 'flash']) MODES.push({ gameType, style });

for (const mode of MODES) {
  const label = `${mode.gameType} ${mode.style}`;

  test(`${label} : dès le lancement, chaque joueur voit le plateau et la progression de son adversaire`, async () => {
    const game = await startGame({ ...mode, ...BIG_BOARDS });
    const [host, guest] = game.seats;
    // match_start : l'adversaire est déjà là, avec son numéro de plateau.
    for (const [me, other] of [[host, guest], [guest, host]]) {
      assert.ok(me.model.opponent, 'adversaire présent dès match_start');
      assert.equal(me.model.opponent.pseudo, other.player.pseudo);
      assert.equal(me.model.opponent.boardIndex, 0);
      assert.equal(me.model.opponent.progressPct, 0);
    }
    unlockStart(game);
    for (const [me, other] of [[host, guest], [guest, host]]) {
      assert.deepEqual(me.model.opponent, wire(game.match.getPlayerProgress(other.player.accountKey)));
    }

    clickCell(game, host, modestSafeCells(host, game.match)[0]);
    const [seen] = progressEvents(guest);
    assert.ok(seen, 'le premier clic est annoncé tout de suite à l’adversaire');
    assert.equal(seen.boardIndex, 0);
    assert.equal(seen.progressPct, game.match.getProgressPct(host.player));
    assert.ok(seen.progressPct > 0);
    assert.equal(progressEvents(host).length, 0, 'on ne reçoit pas sa propre progression');
  });

  test(`${label} : la progression est regroupée mais jamais retardée sur un changement de plateau, de vies ou de mort`, async () => {
    mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 2_000_000 });
    try {
      const game = await startGame({ ...mode, ...BIG_BOARDS, rounds: 3 });
      unlockStart(game);
      const [host, guest] = game.seats;
      guest.socket.drain();

      // 1) Avancements successifs : le premier part, les autres sont regroupés, l'état final arrive à 150 ms.
      clickCell(game, host, modestSafeCells(host, game.match)[0]);
      assert.equal(progressEvents(guest).length, 1);
      for (let i = 0; i < 3; i += 1) {
        const [cell] = modestSafeCells(host, game.match);
        assert.ok(cell, 'il reste des cases à jouer');
        clickCell(game, host, cell);
      }
      assert.equal(progressEvents(guest).length, 1, 'les clics suivants sont regroupés');
      guest.socket.drain();
      mock.timers.tick(149);
      assert.equal(progressEvents(guest).length, 0, 'rien avant la fin de la fenêtre');
      mock.timers.tick(1);
      const trailing = progressEvents(guest);
      assert.equal(trailing.length, 1, 'une seule émission finale');
      assert.equal(trailing[0].progressPct, game.match.getProgressPct(host.player), 'avec la progression la plus récente');
      mock.timers.tick(1000);
      assert.equal(progressEvents(guest).length, 1);
      guest.socket.drain();

      // 2) Erreur (vies) dans la fenêtre : immédiat, avec les vies à jour, et plus d'envoi différé derrière.
      const isHex = game.match.gameType === 'hexcells';
      const mineOf = () => host.player.game.grid.flat().find(cell => cell.isMine && !(isHex ? cell.revealed : cell.isOpen));
      const safeOf = () => modestSafeCells(host, game.match)[0];
      clickCell(game, host, safeOf());
      progressEvents(guest);
      guest.socket.drain();
      clickCell(game, host, safeOf()); // regroupé
      assert.equal(progressEvents(guest).length, 0);
      const hpBefore = isHex ? host.player.game.getLivesRemaining() : host.player.game.hp;
      clickCell(game, host, mineOf());
      const afterHit = progressEvents(guest);
      assert.equal(afterHit.length, 1, 'l’erreur est annoncée sans attendre');
      assert.equal(afterHit[0].hp, hpBefore - 1);
      assert.equal(afterHit[0].progressPct, game.match.getProgressPct(host.player));
      guest.socket.drain();
      mock.timers.tick(1000);
      assert.equal(progressEvents(guest).length, 0, 'l’envoi différé a été absorbé par l’envoi immédiat');

      // 3) Changement de plateau dans la fenêtre : immédiat, avec le nouveau numéro et les manches gagnées.
      mock.timers.tick(200);
      const toClear = host.player.game.grid.flat().filter(cell => !cell.isMine && (isHex ? cell.active : true));
      let advanced = null;
      for (const cell of toClear) {
        const current = isHex ? host.player.game.grid[cell.col][cell.row] : host.player.game.grid[cell.y][cell.x];
        if (isHex ? current.revealed || !current.active : current.isOpen) continue;
        guest.socket.drain();
        clickCell(game, host, current);
        if (host.socket.events('versus:board_advance').length > 0) { advanced = progressEvents(guest); break; }
      }
      assert.ok(advanced, 'le plateau a été terminé');
      assert.equal(advanced.length, 1, 'changement de plateau annoncé sans délai, dans la fenêtre');
      assert.equal(advanced[0].boardIndex, 1);
      assert.equal(advanced[0].boardsCleared, 1);
      guest.socket.drain();
      host.socket.drain();

      // 4) Mort dans la fenêtre : immédiat (alive: false), puis fin de partie.
      clickCell(game, host, modestSafeCells(host, game.match)[0]);
      guest.socket.drain();
      while (host.player.alive) clickCell(game, host, mineOf());
      const death = progressEvents(guest).at(-1);
      assert.equal(death.alive, false);
      assert.equal(game.match.status === 'finished' || game.match.overtime !== null, true);
    } finally {
      mock.timers.reset();
    }
  });
}

test('fin de manche décisive : la progression finale part sans délai, avant tout regroupement', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 3_000_000 });
  try {
    const game = await startGame({ gameType: 'minesweeper', rounds: 1 });
    unlockStart(game);
    const [host, guest] = game.seats;
    const cells = closedCells(host.player, game.match, { safeOnly: true });
    clickCell(game, host, cells.find(cell => cell.neighborCount > 0)); // ouvre la fenêtre de regroupement
    guest.socket.drain();
    for (const cell of closedCells(host.player, game.match, { safeOnly: true })) {
      if (!cell.isOpen) clickCell(game, host, cell);
      if (game.match.status === 'finished') break;
    }
    assert.equal(game.match.status, 'finished');
    const last = progressEvents(guest).at(-1);
    assert.equal(last.boardsCleared, 1);
    assert.equal(last.progressPct, 100);
  } finally {
    mock.timers.reset();
  }
});

// --- Taille des messages -------------------------------------------------------------------------

function play(game, seat, rng, { until }) {
  // Joue des cases sûres au hasard jusqu'à la fin du plateau et mesure chaque message de clic.
  const sizes = { delta: [], fullEquivalent: [] };
  while (game.match.status === 'playing' && !until()) {
    const cells = closedCells(seat.player, game.match, { safeOnly: true });
    if (cells.length === 0) break;
    const cell = cells[randInt(cells.length, rng)];
    seat.socket.drain();
    clickCell(game, seat, cell);
    const received = seat.socket.inbox.filter(entry => entry.event !== 'versus:opponent_progress');
    if (received.length === 1 && received[0].event === 'versus:delta') {
      sizes.delta.push(received[0].bytes);
      sizes.fullEquivalent.push(Buffer.byteLength(JSON.stringify({
        roomId: game.roomId, boardIndex: seat.player.boardIndex, state: game.match.getPlayerState(seat.player.accountKey),
      })));
    }
  }
  return sizes;
}

const mean = list => list.reduce((a, b) => a + b, 0) / Math.max(1, list.length);

for (const scenario of [
  { name: 'Démineur hardcore 20x35', gameType: 'minesweeper', minesweeperConfig: { difficulty: 'hardcore', hp: 3 } },
  { name: 'Démineur difficile 16x30', gameType: 'minesweeper', minesweeperConfig: { difficulty: 'hard', hp: 3 } },
  { name: 'Hexcells difficile', gameType: 'hexcells', hexSettings: { preset: 'hard' } },
]) {
  test(`taille d’un message par clic : ${scenario.name}, objectif moyen < 500 o`, async (t) => {
    const { name, ...overrides } = scenario;
    const sizesAll = { delta: [], fullEquivalent: [] };
    for (let n = 0; n < 6; n += 1) {
      const game = await startGame({ ...overrides, seed: `size:${name}:${n}`, rounds: 5 });
      unlockStart(game);
      const [host] = game.seats;
      const sizes = play(game, host, createRng(`size-play:${n}`), { until: () => host.player.boardsCleared >= 1 });
      sizesAll.delta.push(...sizes.delta);
      sizesAll.fullEquivalent.push(...sizes.fullEquivalent);
      for (const { versus } of rooms.values()) versus.cleanup();
      rooms.clear();
    }
    const avgDelta = mean(sizesAll.delta);
    const avgFull = mean(sizesAll.fullEquivalent);
    t.diagnostic(`${name} : ${sizesAll.delta.length} clics, delta moyen ${avgDelta.toFixed(0)} o `
      + `(max ${Math.max(...sizesAll.delta)} o), état complet moyen ${avgFull.toFixed(0)} o, `
      + `gain x${(avgFull / avgDelta).toFixed(0)}`);
    assert.ok(sizesAll.delta.length > 30);
    assert.ok(avgDelta < 500, `taille moyenne d'un delta : ${avgDelta.toFixed(0)} o`);
  });
}
