'use strict';

const { test, afterEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const { setImmediate: tick } = require('node:timers/promises');
const { VersusMatch, sanitizeVersusConfig } = require('../versus/match');
const { registerVersusHandlers } = require('../handlers/versus');
const { WorkerPool } = require('../workers/pool');
const { rooms } = require('../rooms');

const masterSeed = 'versus-prefetch';
const minesweeperConfig = {
  difficulty: 'custom', rows: 7, cols: 7, mines: 6, hp: 2, scansAvailable: 1, noGuess: false,
};
const hexSettings = {
  cols: 6, rows: 5, orientation: 'pointy', noGuess: false,
  holeDensity: 0, mineDensity: 0.15, hintsCount: 1, mistakesAllowed: 1,
};
const infiniteOptions = { restoreTool: true, restoreHeart: true, heartEvery: 3 };

const VARIANTS = [
  ['Démineur Full Manches', { format: 'rounds', style: 'full' }],
  ['Démineur Full Infini', { format: 'infinite', style: 'full' }],
  ['Démineur Flash', { format: 'rounds', style: 'flash' }],
  ['Hexcells Full Manches', { gameType: 'hexcells', format: 'rounds', style: 'full' }],
  ['Hexcells Full Infini', { gameType: 'hexcells', format: 'infinite', style: 'full' }],
  ['Hexcells Flash', { gameType: 'hexcells', format: 'rounds', style: 'flash' }],
];

const matches = new Set();

afterEach(() => {
  mock.restoreAll();
  for (const { versus } of rooms.values()) {
    if (versus) matches.add(versus);
  }
  for (const match of matches) match.cleanup();
  matches.clear();
  rooms.clear();
});

function config(overrides) {
  return { rounds: 4, minesweeperConfig, hexSettings, infiniteOptions, ...overrides };
}

function newMatch(overrides, options = {}) {
  const match = new VersusMatch({
    roomId: 'PREFETCH', hostKey: 'P1', masterSeed, config: config(overrides), ...options,
  });
  matches.add(match);
  for (const accountKey of ['P1', 'P2']) {
    assert.equal(match.addPlayer({ accountKey, socketId: accountKey }).ok, true);
  }
  return match;
}

function startedMatch(overrides, options) {
  const match = newMatch(overrides, options);
  assert.deepEqual(match.start('P1'), { ok: true });
  return match;
}

// Simule le worker : même charge utile, même génération, mais dans le processus et avec les copies
// structurées qu'imposerait postMessage.
function inProcessRunner() {
  const calls = [];
  const runTask = async (type, payload, opts) => {
    calls.push({ type, payload: structuredClone(payload), opts });
    return structuredClone(VersusMatch.generateBlueprint(structuredClone(payload)));
  };
  return { runTask, calls };
}

function deferredRunner() {
  const pending = [];
  const runTask = (type, payload) => new Promise((resolve, reject) => {
    pending.push({ payload, resolve, reject });
  });
  return { runTask, pending };
}

// Plateau de référence : même graine, génération synchrone classique.
function referenceBoard(overrides, boardIndex) {
  const reference = startedMatch(overrides, { runTask: null });
  return reference.getOrCreateBoard(boardIndex);
}

test('la config assainie est stable : le worker régénère avec la config déjà assainie', () => {
  const inputs = [
    {}, { format: 'infinite' }, { style: 'flash' }, { gameType: 'hexcells', style: 'flash' },
    { minesweeperConfig: { difficulty: 'hardcore' } }, { minesweeperConfig: { difficulty: 'hard', mines: 12 } },
    { minesweeperConfig: { difficulty: 'custom', rows: 9, cols: 11, mines: 30, noGuess: false } },
    { gameType: 'hexcells', hexSettings: { preset: 'hard' } },
    { gameType: 'hexcells', format: 'infinite', infiniteOptions: { heartEvery: 5, restoreHeart: true } },
    config({}),
  ];
  for (const input of inputs) {
    const once = sanitizeVersusConfig(input);
    assert.deepEqual(sanitizeVersusConfig(once), once);
  }
});

for (const [label, overrides] of VARIANTS) {
  test(`${label} : plateau 1 préchargé, getOrCreateBoard ne régénère pas et rend le même plateau`, async () => {
    const { runTask, calls } = inProcessRunner();
    const match = startedMatch(overrides, { runTask });
    const expected = referenceBoard(overrides, 1);
    const build = mock.method(match, '_buildBlueprint');
    const requestedBefore = [...match.sharedBoards.keys()];

    assert.equal(await match.prefetchBoard(1), true);

    assert.equal(calls.length, 1);
    assert.equal(calls[0].type, 'versus:board');
    assert.equal(calls[0].payload.boardIndex, 1);
    assert.ok(calls[0].opts.timeoutMs > 4000, 'le délai doit dépasser la deadline Flash de 4 s');
    assert.ok(calls[0].opts.priority < 0, 'le préchargement ne doit pas passer devant une génération interactive');
    assert.deepEqual([...match.sharedBoards.keys()], requestedBefore, 'sharedBoards ne liste que les plateaux demandés');

    assert.deepEqual(match.getOrCreateBoard(1), expected);
    assert.equal(build.mock.callCount(), 0, 'aucune régénération synchrone');
    assert.equal(match.getOrCreateBoard(1), match.sharedBoards.get(1));
    assert.equal(match.prefetchedBoards.size, 0);
  });
}

test('Infini : le plateau N+2 se précharge à partir de la dernière ligne de N+1', async () => {
  const { runTask, calls } = inProcessRunner();
  const match = startedMatch({ format: 'infinite', style: 'full' }, { runTask });
  const expected = referenceBoard({ format: 'infinite', style: 'full' }, 2);

  assert.equal(await match.prefetchBoard(2), false, 'le plateau 1 n’existe pas encore : pas de précalcul');
  assert.equal(calls.length, 0);

  match.getOrCreateBoard(1);
  assert.equal(await match.prefetchBoard(2), true);
  assert.equal(calls[0].payload.previousLastRow.length, minesweeperConfig.cols);

  const build = mock.method(match, '_buildBlueprint');
  assert.deepEqual(match.getOrCreateBoard(2), expected);
  assert.equal(build.mock.callCount(), 0);
});

test('Infini : N+2 peut se précharger tant que N+1 n’est que dans le cache de préchargement', async () => {
  const { runTask } = inProcessRunner();
  const match = startedMatch({ format: 'infinite', style: 'full' }, { runTask });
  const expected = referenceBoard({ format: 'infinite', style: 'full' }, 2);

  assert.equal(await match.prefetchBoard(1), true);
  assert.equal(await match.prefetchBoard(2), true);
  assert.deepEqual(match.getOrCreateBoard(2), expected);
});

for (const [label, failing] of [
  ['rejet du worker (timeout)', () => Promise.reject(new Error('Worker task timeout'))],
  ['exception synchrone du pool', () => { throw new Error('Worker pool is shut down'); }],
  ['résultat vide', () => Promise.resolve(null)],
  ['plateau d’un autre type de jeu', () => Promise.resolve({ gameType: 'hexcells', grid: [[]] })],
]) {
  test(`repli synchrone si le préchargement échoue : ${label}`, async () => {
    const warn = mock.method(console, 'warn', () => {});
    const match = startedMatch({ format: 'rounds', style: 'full' }, { runTask: failing });
    const expected = referenceBoard({ format: 'rounds', style: 'full' }, 1);
    const build = mock.method(match, '_buildBlueprint');

    assert.equal(await match.prefetchBoard(1), false);
    assert.equal(warn.mock.callCount(), 1);
    assert.equal(match.prefetchedBoards.size, 0);

    assert.deepEqual(match.getOrCreateBoard(1), expected);
    assert.equal(build.mock.callCount(), 1, 'le plateau est alors généré en synchrone');
  });
}

test('deux joueurs reçoivent le même plateau, généré une seule fois', async () => {
  const { runTask, calls } = inProcessRunner();
  const match = startedMatch({ format: 'rounds', style: 'full' }, { runTask });
  const expected = referenceBoard({ format: 'rounds', style: 'full' }, 1);
  const [p1, p2] = match.players.values();
  const build = mock.method(match, '_buildBlueprint');

  const results = await Promise.all([match.prefetchBoard(1), match.prefetchBoard(1)]);
  assert.deepEqual(results, [true, true]);
  assert.equal(calls.length, 1, 'deux demandes simultanées = un seul calcul');

  match.loadBoardForPlayer(p1, 1);
  match.loadBoardForPlayer(p2, 1);

  assert.equal(build.mock.callCount(), 0);
  assert.deepEqual(p1.game.grid, expected.grid);
  assert.deepEqual(p2.game.grid, p1.game.grid);
  assert.notEqual(p2.game.grid, p1.game.grid, 'chaque joueur joue sur sa propre copie');
  assert.deepEqual(p1.startCell, p2.startCell);
  assert.equal(match.sharedBoards.size, 2);
});

test('un plateau demandé avant la fin du préchargement reste le plateau commun', async () => {
  const { runTask, pending } = deferredRunner();
  const match = startedMatch({ format: 'rounds', style: 'full' }, { runTask });
  const [p1, p2] = match.players.values();

  const prefetch = match.prefetchBoard(1);
  assert.equal(pending.length, 1);
  match.loadBoardForPlayer(p1, 1); // un joueur est déjà là : repli synchrone
  const shared = match.sharedBoards.get(1);

  pending[0].resolve({ ...structuredClone(shared), minesCount: -1 }); // résultat tardif et différent
  assert.equal(await prefetch, true, 'le plateau est disponible sans nouvelle génération');

  match.loadBoardForPlayer(p2, 1);
  assert.equal(match.sharedBoards.get(1), shared);
  assert.equal(match.prefetchedBoards.size, 0);
  assert.deepEqual(p2.game.grid, p1.game.grid);
  assert.notEqual(p2.game.minesCount, -1);
});

test('cleanup annule les préchargements en vol et vide le cache', async () => {
  const { runTask, pending } = deferredRunner();
  const match = startedMatch({ format: 'rounds', style: 'full' }, { runTask });

  const prefetch = match.prefetchBoard(1);
  match.cleanup();
  pending[0].resolve(structuredClone(VersusMatch.generateBlueprint(pending[0].payload)));
  assert.equal(await prefetch, false);
  assert.equal(match.prefetchedBoards.size, 0);
  assert.equal(match._inflight.size, 0);

  const { runTask: ready } = inProcessRunner();
  match.runTask = ready;
  assert.equal(await match.prefetchBoard(1), true);
  assert.equal(match.prefetchedBoards.size, 1);
  match.cleanup();
  assert.equal(match.prefetchedBoards.size, 0);
});

test('un échec tardif après cleanup ne journalise rien et ne rejette pas', async () => {
  const warn = mock.method(console, 'warn', () => {});
  const { runTask, pending } = deferredRunner();
  const match = startedMatch({ format: 'rounds', style: 'full' }, { runTask });

  const prefetch = match.prefetchBoard(1);
  match.cleanup();
  pending[0].reject(new Error('Worker pool shut down'));
  assert.equal(await prefetch, false);
  assert.equal(warn.mock.callCount(), 0);
});

test('le préchargement ne dépasse pas la dernière manche et refuse les index invalides', async () => {
  const { runTask, calls } = inProcessRunner();
  const match = startedMatch({ format: 'rounds', rounds: 2 }, { runTask });

  assert.equal(await match.prefetchBoard(1), true);
  for (const index of [2, 3, -1, 1.5, 'x', undefined, null]) {
    assert.equal(await match.prefetchBoard(index), false, String(index));
  }
  assert.equal(calls.length, 1);
});

test('sans pool (runTask: null) le préchargement est inactif et la génération reste synchrone', async () => {
  const match = startedMatch({ format: 'rounds', style: 'full' }, { runTask: null });
  assert.equal(await match.prefetchBoard(1), false);
  assert.ok(match.getOrCreateBoard(1));
});

test('le plateau initial se précharge dans le salon : start() ne génère rien', async () => {
  const { runTask, calls } = inProcessRunner();
  const match = newMatch({ format: 'rounds', style: 'flash' }, { runTask });
  const expected = referenceBoard({ format: 'rounds', style: 'flash' }, 0);
  const build = mock.method(match, '_buildBlueprint');

  assert.equal(await match.prefetchBoard(0), true);
  assert.equal(match.sharedBoards.size, 0);
  assert.deepEqual(match.start('P1'), { ok: true });

  assert.equal(calls.length, 1);
  assert.equal(build.mock.callCount(), 0);
  assert.deepEqual(match.sharedBoards.get(0), expected);
  assert.equal(match.prefetchedBoards.size, 0);
});

test('revanche : le plateau 0 de la nouvelle graine est préchargé dès la première demande', async () => {
  const { runTask, calls } = inProcessRunner();
  const match = startedMatch({ format: 'rounds', style: 'flash' }, { runTask });
  const previousSeed = match.masterSeed;

  assert.equal(await match.prefetchRematch(), false, 'pas de revanche tant que le match n’est pas fini');
  assert.deepEqual(match.forfeit('P2').ok, true);
  assert.deepEqual(match.requestRematch('P1'), { ok: true, restarted: false });
  assert.equal(await match.prefetchRematch(), true);
  assert.equal(await match.prefetchRematch(), true, 'idempotent');
  assert.equal(calls.length, 1);
  const { masterSeed: nextSeed, boardIndex } = calls[0].payload;
  assert.notEqual(nextSeed, previousSeed);
  assert.equal(boardIndex, 0);
  assert.equal(match.masterSeed, previousSeed, 'la graine courante ne change qu’à l’accord des deux joueurs');

  const build = mock.method(match, '_buildBlueprint');
  assert.deepEqual(match.requestRematch('P2'), { ok: true, restarted: true });
  assert.equal(match.masterSeed, nextSeed);
  assert.equal(build.mock.callCount(), 0);
  const expected = new VersusMatch({
    roomId: 'REF', hostKey: 'P1', masterSeed: nextSeed, config: config({ format: 'rounds', style: 'flash' }), runTask: null,
  }).getOrCreateBoard(0);
  assert.deepEqual(match.sharedBoards.get(0), expected);
  assert.deepEqual([...match.sharedBoards.keys()], [0]);
});

test('revanche sans préchargement : nouvelle graine aléatoire comme avant', () => {
  const match = startedMatch({ format: 'rounds', style: 'full' }, { runTask: null });
  const previousSeed = match.masterSeed;
  match.forfeit('P2');
  match.requestRematch('P1');
  assert.deepEqual(match.requestRematch('P2'), { ok: true, restarted: true });
  assert.notEqual(match.masterSeed, previousSeed);
  assert.deepEqual([...match.sharedBoards.keys()], [0]);
});

test('worker réel : mêmes plateaux que la génération synchrone, toutes variantes', async (t) => {
  const pool = new WorkerPool({ size: 1, timeoutMs: 20000 });
  t.after(() => pool.shutdown());
  const runTask = (type, payload, opts) => pool.runTask(type, payload, opts);

  for (const [label, overrides] of VARIANTS) {
    const initial = newMatch(overrides, { runTask });
    assert.equal(await initial.prefetchBoard(0), true, `${label} : plateau 0`);
    assert.deepEqual(initial.start('P1'), { ok: true });
    assert.deepEqual(initial.sharedBoards.get(0), referenceBoard(overrides, 0), `${label} : plateau 0`);

    assert.equal(await initial.prefetchBoard(1), true, `${label} : plateau 1`);
    assert.equal(await initial.prefetchBoard(2), true, `${label} : plateau 2`);
    const reference = startedMatch(overrides, { runTask: null });
    assert.deepEqual(initial.getOrCreateBoard(1), reference.getOrCreateBoard(1), `${label} : plateau 1`);
    assert.deepEqual(initial.getOrCreateBoard(2), reference.getOrCreateBoard(2), `${label} : plateau 2`);
  }
});

test('worker réel : graine numérique (celle de randomSeed en production), même plateau', async (t) => {
  const pool = new WorkerPool({ size: 1, timeoutMs: 20000 });
  t.after(() => pool.shutdown());
  const runTask = (type, payload, opts) => pool.runTask(type, payload, opts);

  for (const overrides of [{ style: 'full' }, { style: 'flash' }, { gameType: 'hexcells', style: 'full' }]) {
    const match = startedMatch(overrides, { runTask, masterSeed: 2891336453 });
    const reference = startedMatch(overrides, { runTask: null, masterSeed: 2891336453 });
    assert.equal(await match.prefetchBoard(1), true);
    assert.deepEqual(match.getOrCreateBoard(1), reference.getOrCreateBoard(1));
  }
});

test('worker réel : une tâche versus:board invalide échoue sans bloquer le pool', async (t) => {
  const pool = new WorkerPool({ size: 1, timeoutMs: 20000 });
  t.after(() => pool.shutdown());
  await assert.rejects(pool.runTask('versus:board', { config: {}, masterSeed: 'x', boardIndex: -1, previousLastRow: 'oups' }));
  const match = newMatch({ format: 'rounds' }, { runTask: (...args) => pool.runTask(...args) });
  assert.equal(await match.prefetchBoard(1), true, 'le worker est toujours disponible');
});

test('pool : une tâche de priorité basse passe après les tâches normales en attente', async (t) => {
  const pool = new WorkerPool({ size: 1, timeoutMs: 20000 });
  t.after(() => pool.shutdown());
  const payload = (boardIndex) => ({
    config: config({ format: 'rounds', style: 'full' }), masterSeed, boardIndex, previousLastRow: null,
  });
  const order = [];
  const run = (name, boardIndex, opts) => pool.runTask('versus:board', payload(boardIndex), opts)
    .then(() => order.push(name));

  const all = [
    run('premier', 0), // occupe l'unique worker
    run('fond', 1, { priority: -1 }),
    run('normal', 2),
    run('urgent', 3, { priority: 5 }),
  ];
  await Promise.all(all);
  assert.deepEqual(order, ['premier', 'urgent', 'normal', 'fond']);
});

// --- Handlers : déclenchement du préchargement, jamais de fuite de la vue N+1 ---

function setupSockets(runTask) {
  const emissions = [];
  const targetEmitter = target => ({
    emit: (event, payload) => emissions.push({ target, event, payload: structuredClone(payload) }),
  });
  const io = { to: targetEmitter, emit: targetEmitter('*').emit };
  const ctx = {
    masterSeed,
    runTask,
    accKey: (pseudo, tag) => `${pseudo}#${tag}`,
    db: { update: () => ({ set: () => ({ where: async () => {} }) }) },
  };
  function connect(id, userAccount) {
    const listeners = new Map();
    const socket = {
      id,
      userAccount,
      rooms: new Set([id]),
      on: (event, handler) => listeners.set(event, handler),
      emit: targetEmitter(id).emit,
      to: targetEmitter,
      broadcast: { to: targetEmitter, emit: targetEmitter('*').emit },
      join: roomId => socket.rooms.add(roomId),
      leave: roomId => socket.rooms.delete(roomId),
    };
    registerVersusHandlers(io, socket, ctx);
    return { socket, receive: (event, ...args) => listeners.get(`versus:${event}`)(...args) };
  }
  return {
    emissions,
    host: connect('host', { pseudo: 'Hôte', tag: 'HOST' }),
    guest: connect('guest', { pseudo: 'Invité', tag: 'GUST' }),
    events: event => emissions.filter(entry => entry.event === `versus:${event}`),
  };
}

function boardIndexesOf(emissions) {
  return emissions.flatMap(({ payload }) => [payload?.boardIndex, payload?.state?.boardIndex])
    .filter(index => index !== undefined);
}

test('handlers : le plateau initial, N+1 puis N+2 sont préchargés sans jamais être envoyés avant d’être joués', async () => {
  const { runTask, calls } = inProcessRunner();
  const sockets = setupSockets(runTask);
  await sockets.host.receive('create_room', config({ format: 'rounds', rounds: 4, style: 'full' }));
  const [room] = rooms.values();
  const match = room.versus;
  const roomId = room.id;
  matches.add(match);
  assert.deepEqual(calls.map(call => call.payload.boardIndex), [], 'rien tant que le salon n’est pas complet');

  await sockets.guest.receive('join_room', { roomId });
  assert.deepEqual(calls.map(call => call.payload.boardIndex), [0], 'le salon complet précharge le plateau initial');
  await tick();
  assert.equal(match.prefetchedBoards.size, 1);

  const build = mock.method(match, '_buildBlueprint');
  sockets.host.receive('start', { roomId });
  assert.equal(match.status, 'playing');
  assert.equal(build.mock.callCount(), 0, 'start() réutilise le plateau préchargé');
  assert.deepEqual(calls.map(call => call.payload.boardIndex), [0, 1], 'N+1 est lancé dès que N est chargé');
  await tick();
  assert.ok(boardIndexesOf(sockets.emissions).length > 0);
  assert.ok(boardIndexesOf(sockets.emissions).every(index => index === 0), 'aucune vue de N+1 avant la fin de N');

  const [p1, p2] = match.players.values();
  sockets.host.receive('ms_click', { roomId, ...p1.startCell });
  sockets.guest.receive('ms_click', { roomId, ...p2.startCell });
  assert.equal(match.startSyncDone, true);

  for (const cell of p1.game.grid.flat()) {
    if (cell.isMine || p1.game.grid[cell.y][cell.x].isOpen) continue;
    sockets.host.receive('ms_click', { roomId, x: cell.x, y: cell.y });
    if (p1.boardIndex === 1) break;
  }
  assert.equal(p1.boardIndex, 1);
  assert.equal(sockets.events('board_advance').length, 1);
  assert.equal(sockets.events('board_advance')[0].payload.boardIndex, 1);
  assert.deepEqual(calls.map(call => call.payload.boardIndex), [0, 1, 2], 'N+2 est lancé quand un joueur charge N+1');
  assert.equal(p2.boardIndex, 0, 'l’adversaire reste sur N');
  assert.equal(build.mock.callCount(), 0, 'toujours aucune génération synchrone');
});

test('handlers : la revanche précharge le plateau 0 de la nouvelle graine puis le plateau 1', async () => {
  const { runTask, calls } = inProcessRunner();
  const sockets = setupSockets(runTask);
  await sockets.host.receive('create_room', config({ format: 'rounds', style: 'flash' }));
  const [room] = rooms.values();
  const match = room.versus;
  const roomId = room.id;
  await sockets.guest.receive('join_room', { roomId });
  sockets.host.receive('start', { roomId });
  await sockets.guest.receive('forfeit', { roomId });
  calls.length = 0;

  sockets.host.receive('rematch', { roomId });
  assert.deepEqual(calls.map(call => call.payload.boardIndex), [0]);
  const nextSeed = calls[0].payload.masterSeed;
  await tick();

  const build = mock.method(match, '_buildBlueprint');
  sockets.guest.receive('rematch', { roomId });
  assert.equal(match.status, 'playing');
  assert.equal(match.masterSeed, nextSeed);
  assert.equal(build.mock.callCount(), 0);
  assert.deepEqual(calls.map(call => call.payload.boardIndex), [0, 1]);
});

test('handlers : un runTask défaillant n’empêche ni le démarrage ni le jeu', async () => {
  mock.method(console, 'warn', () => {});
  const sockets = setupSockets(() => Promise.reject(new Error('Worker task timeout')));
  await sockets.host.receive('create_room', config({ format: 'rounds', style: 'full' }));
  const [room] = rooms.values();
  const match = room.versus;
  await sockets.guest.receive('join_room', { roomId: room.id });
  sockets.host.receive('start', { roomId: room.id });
  await tick();

  assert.equal(match.status, 'playing');
  assert.equal(sockets.events('error').length, 0);
  assert.equal(sockets.events('match_start').length, 2);
  assert.ok(match.getOrCreateBoard(1));
});
