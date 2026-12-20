const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { registerHexcellsHandlers, handleHexJoin } = require('../handlers/hexcells');
const { createRng } = require('../hexGameLogic');
const { rooms } = require('../rooms');

const settings = {
  cols: 6, rows: 5, orientation: 'pointy', noGuess: false,
  holeDensity: 0, mineDensity: 0.15, hintsCount: 1,
};
const infiniteOptions = { restoreTool: true, restoreHeart: false, heartEvery: 3 };

beforeEach(() => rooms.clear());
afterEach(() => rooms.clear());

function setup({ now } = {}) {
  const broadcasts = [];
  // La présence (room_presence) est suivie à part : les autres tests ne regardent que les diffusions de jeu.
  const presence = [];
  const io = {
    to: target => ({
      emit: (event, payload) => (event === 'room_presence' ? presence : broadcasts).push({ target, event, payload }),
    }),
  };
  const ctx = {
    ...(now ? { now } : {}),
    accKey: (pseudo, tag) => `${pseudo}#${tag}`,
    db: {
      select: () => ({ from: () => ({ where: async () => [] }) }),
      update: () => ({ set: () => ({ where: async () => {} }) }),
    },
  };

  function connect(id, tag) {
    const listeners = new Map();
    const emitted = [];
    const peers = [];
    const socket = {
      id,
      userAccount: { pseudo: id, tag },
      rooms: new Set([id]),
      on: (event, handler) => listeners.set(event, handler),
      emit: (event, payload) => emitted.push({ event, payload }),
      join: roomId => socket.rooms.add(roomId),
      leave: roomId => socket.rooms.delete(roomId),
      to: target => ({ emit: (event, payload) => peers.push({ target, event, payload }) }),
    };
    registerHexcellsHandlers(io, socket, ctx);
    return { socket, emitted, peers, receive: (event, ...args) => listeners.get(event)(...args) };
  }

  return { io, ctx, broadcasts, presence, host: connect('hote', 'ABCD'), guest: connect('invite', 'EFGH') };
}

async function createHexRoom(client, mode = 'classic', overrides = {}) {
  await client.receive('hex:create_room', {
    mode, settings: { ...settings, ...overrides }, infiniteOptions,
  });
  const created = client.emitted.find(({ event }) => event === 'hex:room_created');
  assert.ok(created, 'la création doit annoncer la salle');
  const { roomId } = created.payload;
  const room = rooms.get(roomId);
  assert.ok(room);
  // La forme est fixe et la génération des mines utilise une graine connue.
  room.game.rng = createRng(1);
  return { roomId, room, game: room.game };
}

function reveal(client, roomId, { col, row } = { col: 0, row: 0 }) {
  return client.receive('hex:reveal', { roomId, col, row });
}

async function finishBoard(client, roomId, game) {
  const { level } = game;
  const safeCells = game.grid.flat().filter(cell => cell.active && !cell.isMine);
  for (const { col, row } of safeCells) {
    if (game.level !== level || game.state !== 'playing') break;
    if (!game.grid[col][row].revealed) await reveal(client, roomId, { col, row });
  }
}

test('hex:create_room crée une salle Hexcells coop et initialise P1', async () => {
  const { host, broadcasts } = setup();
  const { roomId, room, game } = await createHexRoom(host);

  assert.match(roomId, /^[A-F0-9]{6}$/);
  assert.equal(room.gameType, 'hexcells');
  assert.equal(room.kind, 'coop');
  assert.equal(room.members.get(host.socket.id).role, 'P1');
  assert.ok(host.socket.rooms.has(roomId));
  for (const [key, value] of Object.entries(settings)) assert.equal(game.settings[key], value);
  assert.deepEqual(host.emitted, [
    { event: 'hex:room_created', payload: { roomId } },
    {
      event: 'hex:init_game',
      payload: {
        roomId, role: 'P1', mode: 'classic', settings: game.settings,
        infiniteOptions, level: 1, score: 0, view: game.toClientView(),
      },
    },
  ]);
  assert.equal(game.isGenerated, false);
  assert.deepEqual(broadcasts, []);
});

test('hex:join_room attribue P2 et quitte la salle précédente', async () => {
  const { host, guest } = setup();
  const previous = await createHexRoom(guest);
  const { roomId, room, game } = await createHexRoom(host);
  guest.emitted.length = 0;

  await guest.receive('hex:join_room', roomId);

  assert.equal(previous.room.members.has(guest.socket.id), false);
  assert.deepEqual(guest.socket.rooms, new Set([guest.socket.id, roomId]));
  assert.equal(room.members.get(guest.socket.id).role, 'P2');
  assert.deepEqual(guest.emitted, [{
    event: 'hex:init_game',
    payload: {
      roomId, role: 'P2', mode: 'classic', settings: game.settings,
      infiniteOptions, level: 1, score: 0, view: game.toClientView(),
    },
  }]);
});

test('handleHexJoin accepte un objet et signale une salle inexistante', async () => {
  const { io, ctx, host, guest } = setup();
  const { roomId, room } = await createHexRoom(host);

  assert.equal(await handleHexJoin(io, guest.socket, ctx, { roomId }), true);
  assert.equal(room.members.get(guest.socket.id).role, 'P2');
  assert.equal(guest.emitted[0].event, 'hex:init_game');
  assert.equal(guest.emitted[0].payload.role, 'P2');
  assert.equal(await handleHexJoin(io, guest.socket, ctx, { roomId: 'absente' }), false);
  await guest.receive('hex:join_room', { roomId: 'absente' });
  assert.deepEqual(guest.emitted.slice(1), [
    { event: 'hex:error', payload: { reason: 'Room not found' } },
    { event: 'hex:error', payload: { reason: 'Room not found' } },
  ]);
  assert.deepEqual(guest.socket.rooms, new Set([guest.socket.id, roomId]));
});

test('hex:reveal génère le plateau au premier clic et diffuse la partie en cours', async () => {
  const { host, broadcasts } = setup();
  const { roomId, game } = await createHexRoom(host);

  assert.equal(game.isGenerated, false);
  await reveal(host, roomId);

  assert.equal(game.isGenerated, true);
  assert.equal(game.grid[0][0].revealed, true);
  assert.deepEqual(broadcasts, [{
    target: roomId, event: 'hex:update',
    payload: {
      roomId, view: game.toClientView(), exploded: false, mistakes: 0, hintsLeft: 1,
      gameState: 'playing',
    },
  }]);
});

test('hex:flag fait défiler drapeau, « ? » puis vide et diffuse chaque vue', async () => {
  const { host, broadcasts } = setup();
  const { roomId, game } = await createHexRoom(host);
  await reveal(host, roomId);
  broadcasts.length = 0;
  const { col, row } = game.grid.flat().find(cell => cell.active && !cell.revealed);

  for (const [flagged, questioned] of [[true, false], [false, true], [false, false]]) {
    host.receive('hex:flag', { roomId, col, row });
    assert.equal(game.grid[col][row].flagged, flagged);
    assert.equal(game.grid[col][row].questioned, questioned);
    assert.deepEqual(broadcasts.shift(), {
      target: roomId, event: 'hex:update',
      payload: {
        roomId, view: game.toClientView(), exploded: false, mistakes: 0, hintsLeft: 1,
        gameState: 'playing',
      },
    });
  }
  assert.deepEqual(broadcasts, []);
});

test('hex:flag pose une marque explicite et ignore une marque invalide', async () => {
  const { host, broadcasts } = setup();
  const { roomId, game } = await createHexRoom(host);
  await reveal(host, roomId);
  broadcasts.length = 0;
  const { col, row } = game.grid.flat().find(cell => cell.active && !cell.revealed);

  host.receive('hex:flag', { roomId, col, row, mark: 2 });
  assert.equal(game.grid[col][row].questioned, true);
  assert.equal(broadcasts.length, 1);
  assert.equal(broadcasts[0].payload.view.grid[col][row].questioned, true);

  for (const mark of [7, '1', null]) host.receive('hex:flag', { roomId, col, row, mark });
  assert.equal(broadcasts.length, 1);
  assert.equal(game.grid[col][row].questioned, true);

  host.receive('hex:flag', { roomId, col, row, mark: 0 });
  assert.equal(game.grid[col][row].questioned, false);
  assert.equal(game.grid[col][row].flagged, false);
});

test('hex:hint délivre le dernier indice puis signale que le stock est épuisé', async () => {
  const { host, broadcasts } = setup();
  const { roomId, game } = await createHexRoom(host);
  await reveal(host, roomId);
  assert.equal(game.hintsLeft, 1);
  broadcasts.length = 0;

  host.receive('hex:hint', { roomId });
  host.receive('hex:hint', { roomId });

  assert.equal(game.hintsLeft, 0);
  assert.deepEqual(broadcasts, [
    {
      target: roomId, event: 'hex:hint_result',
      payload: { roomId, col: 0, row: 2, action: 'reveal', hintsLeft: 0 },
    },
    { target: roomId, event: 'hex:hint_result', payload: { roomId, none: true, hintsLeft: 0 } },
  ]);
});

test('les événements de curseur sont adressés au partenaire avec le rôle P2', async () => {
  const { host, guest, broadcasts } = setup();
  const { roomId } = await createHexRoom(host);
  await guest.receive('hex:join_room', { roomId });

  guest.receive('hex:cursor_move', { roomId, col: 2, row: 3 });
  guest.receive('hex:cursor_leave', { roomId });

  assert.deepEqual(guest.peers, [
    { target: roomId, event: 'hex:partner_cursor', payload: { id: guest.socket.id, col: 2, row: 3, role: 'P2' } },
    { target: roomId, event: 'hex:partner_leave', payload: { id: guest.socket.id } },
  ]);
  assert.deepEqual(broadcasts, []);
});

test('hex:cursor_move relaie le curseur en pourcentage (x, y)', async () => {
  const { host, guest, broadcasts } = setup();
  const { roomId } = await createHexRoom(host);
  await guest.receive('hex:join_room', { roomId });

  guest.receive('hex:cursor_move', { roomId, x: 42.5, y: 71.2 });

  assert.deepEqual(guest.peers, [
    { target: roomId, event: 'hex:partner_cursor', payload: { id: guest.socket.id, x: 42.5, y: 71.2, role: 'P2' } },
  ]);
  assert.deepEqual(broadcasts, []);
});

test('une victoire classique diffuse la vue complète avec les mines', async () => {
  const { host, broadcasts } = setup();
  const { roomId, game } = await createHexRoom(host);
  await reveal(host, roomId);
  await finishBoard(host, roomId, game);

  assert.equal(game.state, 'won');
  assert.deepEqual(broadcasts.at(-1), {
    target: roomId, event: 'hex:game_win',
    payload: { roomId, view: game.toClientView({ revealAll: true }), mistakes: 0 },
  });
  assert.equal(broadcasts.at(-1).payload.view.grid.flat().filter(cell => cell.isMine).length, 5);
  assert.equal(broadcasts.filter(({ event }) => event === 'hex:game_win').length, 1);
});

test('une mine au-delà des erreurs autorisées diffuse une explosion puis la défaite', async () => {
  const { host, broadcasts } = setup();
  const { roomId, game } = await createHexRoom(host, 'classic', { mistakesAllowed: 0 });
  await reveal(host, roomId);
  broadcasts.length = 0;

  await reveal(host, roomId, game.grid.flat().find(cell => cell.isMine));

  assert.equal(game.state, 'lost');
  assert.deepEqual(broadcasts, [
    {
      target: roomId, event: 'hex:update',
      payload: {
        roomId, view: game.toClientView(), exploded: true, mistakes: 1, hintsLeft: 1,
        gameState: 'lost',
      },
    },
    {
      target: roomId, event: 'hex:game_over',
      payload: { roomId, view: game.toClientView({ revealAll: true }), mistakes: 1 },
    },
  ]);
});

test('une victoire en mode infini avance le niveau et restaure un indice consommé', async () => {
  const { host, broadcasts } = setup();
  const { roomId, game } = await createHexRoom(host, 'infinite');
  await reveal(host, roomId);
  host.receive('hex:hint', { roomId });
  assert.equal(game.hintsLeft, 0);
  const previousGrid = game.grid;

  await finishBoard(host, roomId, game);

  assert.equal(game.level, 2);
  assert.equal(game.score, 1);
  assert.equal(game.hintsLeft, 1);
  assert.notStrictEqual(game.grid, previousGrid);
  assert.equal(game.isGenerated, true);
  assert.equal(broadcasts.at(-2).event, 'hex:update');
  assert.equal(broadcasts.at(-2).payload.view.level, 1);
  assert.deepEqual(broadcasts.at(-1), {
    target: roomId, event: 'hex:level_complete',
    payload: {
      roomId, level: 2, score: 1, streak: 1, boardsCleared: 1,
      rewards: { hint: 1, heart: 0 }, view: game.toClientView(),
    },
  });
});

test('hex:restart réinitialise la progression et adresse une nouvelle vue à P1 et P2', async () => {
  const { host, guest, broadcasts } = setup();
  const { roomId, room, game } = await createHexRoom(host, 'infinite');
  await guest.receive('hex:join_room', { roomId });
  await reveal(host, roomId);
  await finishBoard(host, roomId, game);
  assert.equal(game.level, 2);
  assert.equal(game.score, 1);
  broadcasts.length = 0;

  await host.receive('hex:restart', { roomId });

  const restarted = room.game;
  assert.notStrictEqual(restarted, game);
  assert.notStrictEqual(restarted.grid, game.grid);
  assert.equal(restarted.level, 1);
  assert.equal(restarted.score, 0);
  assert.equal(restarted.isGenerated, false);
  assert.deepEqual(broadcasts, [
    {
      target: host.socket.id, event: 'hex:init_game',
      payload: {
        roomId, role: 'P1', mode: 'infinite', settings: game.settings, infiniteOptions,
        level: 1, score: 0, view: restarted.toClientView(),
      },
    },
    {
      target: guest.socket.id, event: 'hex:init_game',
      payload: {
        roomId, role: 'P2', mode: 'infinite', settings: game.settings, infiniteOptions,
        level: 1, score: 0, view: restarted.toClientView(),
      },
    },
  ]);
});

test('hex:leave_room retire P2 de la salle et de ses abonnements Socket.IO', async () => {
  const { host, guest } = setup();
  const { roomId, room } = await createHexRoom(host);
  await guest.receive('hex:join_room', { roomId });

  await guest.receive('hex:leave_room', { roomId });

  assert.deepEqual([...room.members.keys()], [host.socket.id]);
  assert.deepEqual(guest.socket.rooms, new Set([guest.socket.id]));
  assert.ok(host.socket.rooms.has(roomId));
});

test('room_presence annonce le nombre de membres à chaque création, adhésion et départ', async () => {
  const { host, guest, presence } = setup();
  const { roomId } = await createHexRoom(host);
  assert.deepEqual(presence, [{ target: roomId, event: 'room_presence', payload: { roomId, count: 1 } }]);

  presence.length = 0;
  await guest.receive('hex:join_room', { roomId });
  assert.deepEqual(presence, [{ target: roomId, event: 'room_presence', payload: { roomId, count: 2 } }]);

  presence.length = 0;
  await guest.receive('hex:leave_room', { roomId });
  assert.deepEqual(presence, [{ target: roomId, event: 'room_presence', payload: { roomId, count: 1 } }]);
});

test('rejoindre une autre salle met aussi à jour la présence de la salle quittée', async () => {
  const { host, guest, presence } = setup();
  const first = await createHexRoom(guest);
  const second = await createHexRoom(host);
  presence.length = 0;

  await guest.receive('hex:join_room', { roomId: second.roomId });

  assert.deepEqual(presence, [
    { target: first.roomId, event: 'room_presence', payload: { roomId: first.roomId, count: 0 } },
    { target: second.roomId, event: 'room_presence', payload: { roomId: second.roomId, count: 2 } },
  ]);
});

test('une reconnexion reprend le rôle P1 du membre fantôme avec le même compte', async () => {
  const { io, ctx, host, presence } = setup();
  const { roomId, room } = await createHexRoom(host);
  assert.equal(room.members.get(host.socket.id).role, 'P1');

  // Même compte, nouvelle socket : l'ancienne n'a pas encore été détectée comme perdue.
  const reconnected = {
    id: 'hote-bis', userAccount: { pseudo: 'hote', tag: 'ABCD' }, rooms: new Set(['hote-bis']),
    emit: () => {}, join: () => {}, leave: () => {},
  };
  presence.length = 0;
  assert.equal(await handleHexJoin(io, reconnected, ctx, { roomId }), true);

  assert.deepEqual([...room.members.keys()], ['hote-bis']);
  assert.equal(room.members.get('hote-bis').role, 'P1');
  assert.deepEqual(presence, [{ target: roomId, event: 'room_presence', payload: { roomId, count: 1 } }]);
});

test('hex:cursor_move ignore les rafales sous 25 ms', async () => {
  let t = 5000;
  const { host, guest } = setup({ now: () => t });
  const { roomId } = await createHexRoom(host);
  await guest.receive('hex:join_room', { roomId });

  guest.receive('hex:cursor_move', { roomId, x: 1, y: 1 });
  t += 10;
  guest.receive('hex:cursor_move', { roomId, x: 2, y: 2 });
  t += 14;
  guest.receive('hex:cursor_move', { roomId, x: 3, y: 3 });
  t += 1;
  guest.receive('hex:cursor_move', { roomId, x: 4, y: 4 });

  assert.deepEqual(guest.peers.map(p => [p.payload.x, p.payload.y]), [[1, 1], [4, 4]]);
});

test('hex:resync ignore un payload null ou non objet sans lever d’exception', async () => {
  const { host } = setup();
  const { roomId } = await createHexRoom(host);
  host.emitted.length = 0;
  for (const payload of [null, undefined, 42, 'ABCDEF']) {
    assert.doesNotThrow(() => host.receive('hex:resync', payload));
  }
  assert.deepEqual(host.emitted, []);
  host.receive('hex:resync', { roomId });
  assert.equal(host.emitted.at(-1).event, 'hex:update');
});
