'use strict';
// Versus en mode local : versus:play (actions numérotées), `local` au go et à la reprise, versus:board,
// onglet pilote. Le client local est simulé avec le même moteur que le vrai (engine/versusPlayer.js).

const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { setImmediate: tick } = require('node:timers/promises');
const { VersusMatch } = require('../versus/match');
const versusPlayer = require('../engine/versusPlayer');
const { engineVersion } = require('../engine/version');
const { registerVersusHandlers } = require('../handlers/versus');
const { playBatch } = require('../versus/localPlay');
const { rooms } = require('../rooms');
const { createFakeNetwork, wire } = require('./helpers/fakeNetwork');

afterEach(() => {
  for (const { versus } of rooms.values()) versus?.cleanup();
  rooms.clear();
});

const MS_CONFIG = { difficulty: 'custom', rows: 8, cols: 8, mines: 9, hp: 2, scansAvailable: 2, noGuess: false };
const HEX_SETTINGS = {
  cols: 6, rows: 5, orientation: 'pointy', noGuess: false,
  holeDensity: 0, mineDensity: 0.15, hintsCount: 2, mistakesAllowed: 1,
};
const runInProcess = async (type, payload) => structuredClone(VersusMatch.generateBlueprint(structuredClone(payload)));

const only = (messages, event) => messages.filter(m => m.event === event).map(m => m.payload);
const last = (messages, event) => only(messages, event).at(-1);

// Un onglet : `local` annonce la même version de moteur que le serveur, sinon c'est un ancien client.
function setup({ runTask = runInProcess, overtimeMsOverride } = {}) {
  const network = createFakeNetwork();
  const ctx = {
    masterSeed: 'versus-play', runTask, overtimeMsOverride,
    accKey: (pseudo, tag) => `${pseudo}#${tag}`,
    db: { update: () => ({ set: () => ({ where: async () => {} }) }) },
  };
  const connect = (id, pseudo, { local = true, board = engineVersion() } = {}) => {
    const socket = network.connect(id, {
      deltas: true, account: { pseudo, tag: '1111' },
      handlers: [(io, s) => registerVersusHandlers(io, s, ctx)],
    });
    if (local) socket.handshake.auth.board = board;
    return socket;
  };
  return { network, connect };
}

async function startGame(overrides = {}, { guestLocal = false, ...options } = {}) {
  const { network, connect } = setup(options);
  const host = connect('host', 'Alice');
  const guest = connect('guest', 'Bob', { local: guestLocal });
  await host.receive('versus:create_room', {
    rounds: 3, minesweeperConfig: MS_CONFIG, hexSettings: HEX_SETTINGS,
    infiniteOptions: { restoreTool: true, restoreHeart: true, heartEvery: 3 }, ...overrides,
  });
  const roomId = last(host.inbox, 'versus:lobby_state').roomId;
  await guest.receive('versus:join_room', { roomId });
  host.receive('versus:start', { roomId });
  await tick();
  const match = rooms.get(roomId).versus;
  return { network, connect, host, guest, roomId, match };
}

function go({ host, guest, roomId, match }) {
  for (const [socket, key] of [[host, 'Alice#1111'], [guest, 'Bob#1111']]) {
    const { startCell } = match.players.get(key);
    if (match.config.style === 'flash') socket.receive('versus:start_ready', { roomId });
    else if (match.gameType === 'minesweeper') socket.receive('versus:ms_click', { roomId, ...startCell });
    else socket.receive('versus:hex_reveal', { roomId, ...startCell });
  }
  assert.equal(match.startSyncDone, true);
}

async function play(options, overrides) {
  const game = await startGame(overrides, options);
  go(game);
  await tick();
  const received = game.host.drain();
  return { ...game, received, local: last(received, 'versus:start_sync_go').local };
}

// Client local minimal : une réplique, des numéros d'action, le plateau suivant mis de côté.
function localClient({ host, roomId, match }, local) {
  const config = match.config;
  const replica = versusPlayer.restore({}, wire(local), config);
  let n = local.n;
  let next = local.next?.wire;
  let waiting = false; // plateau terminé, le suivant n'est pas arrivé
  const advance = (data) => versusPlayer.advance(replica, versusPlayer.unpackBoard(data, config), config);
  return {
    replica,
    board({ b, wire: data }) {
      if (b !== replica.boardIndex + 1) return;
      if (!waiting) { next = data; return; }
      waiting = false;
      advance(data);
    },
    action(fields) { n += 1; return { n, b: replica.boardIndex, x: 0, y: 0, mark: 0, ...fields }; },
    send(actions, extra = {}) {
      let reply;
      host.receive('versus:play', { roomId, m: local.m, actions, ...extra }, value => { reply = value; });
      return reply;
    },
    // Applique localement puis envoie une action.
    do(fields) {
      const action = this.action(fields);
      const result = versusPlayer.act(replica, action);
      if (result.cleared && next) {
        advance(next);
        next = null;
      } else if (result.cleared) waiting = true;
      return this.send([action]);
    },
    safeCell() {
      const ms = config.gameType === 'minesweeper';
      const cell = replica.game.grid.flat().find(c => (ms
        ? !c.isOpen && !c.isMine && c.flag !== 1 : c.active && !c.revealed && !c.isMine && !c.flagged && !c.questioned));
      return cell && { k: 'o', x: ms ? cell.x : cell.col, y: ms ? cell.y : cell.row };
    },
    mineCell() {
      const cell = replica.game.grid.flat().find(c => c.isMine && !c.isOpen && c.flag !== 1);
      return cell && { k: 'o', x: cell.x, y: cell.y };
    },
  };
}

const serverSummary = (match) => match.getSummary('Alice#1111');

for (const [label, overrides] of [
  ['Démineur Full', {}], ['Démineur Flash', { style: 'flash' }], ['Hexcells', { gameType: 'hexcells' }],
]) {
  test(`${label} : rien avant le go, puis le plateau et le suivant au pilote seulement`, async () => {
    const game = await startGame(overrides, {});
    const before = [...game.host.inbox, ...game.guest.inbox];
    assert.ok(before.every(m => !m.payload?.local && m.event !== 'versus:board'));
    go(game);
    await tick();
    const host = game.host.drain();
    const local = last(host, 'versus:start_sync_go').local;
    assert.deepEqual([local.m, local.n, local.b, local.next.b], [1, 0, 0, 1]);
    assert.ok(Math.abs(local.now - Date.now()) < 5000);
    assert.ok(game.guest.inbox.every(m => !m.payload?.local), 'un ancien client ne reçoit pas `local`');
    assert.ok(!JSON.stringify(host).includes('versus-play'), 'jamais la graine');
    const { replica } = localClient(game, local);
    const { startSync, ...expected } = wire(game.match.getPlayerState('Alice#1111'));
    const { startSync: ignored, ...actual } = wire(versusPlayer.view(replica, game.match.config));
    assert.deepEqual(actual, expected);
  });
}

test('un client d’un autre moteur reste sur le protocole actuel', async () => {
  const { connect } = setup();
  const host = connect('host', 'Alice', { board: 'ancien' });
  const guest = connect('guest', 'Bob', { local: false });
  await host.receive('versus:create_room', { minesweeperConfig: MS_CONFIG });
  const roomId = last(host.inbox, 'versus:lobby_state').roomId;
  await guest.receive('versus:join_room', { roomId });
  host.receive('versus:start', { roomId });
  go({ host, guest, roomId, match: rooms.get(roomId).versus });
  assert.ok(host.inbox.every(m => !m.payload?.local && m.event !== 'versus:board'));
});

test('versus:play applique dans l’ordre, sans renvoyer au pilote ses propres actions', async () => {
  const game = await play({});
  const client = localClient(game, game.local);
  game.guest.drain();
  let reply;
  for (let i = 0; i < 3; i += 1) reply = client.do(client.safeCell() ?? { k: 's', x: 0, y: 0 });
  assert.deepEqual(reply, { ok: true, m: 1, n: 3, sum: versusPlayer.summary(client.replica) });
  assert.deepEqual(reply.sum, serverSummary(game.match));
  const own = game.host.drain().map(m => m.event);
  assert.ok(!own.some(e => ['versus:delta', 'versus:state_update', 'versus:board_advance'].includes(e)), String(own));
  assert.ok(only(game.guest.drain(), 'versus:opponent_progress').length > 0);
});

test('doublon ignoré, trou signalé sans rien appliquer, lot de 65 refusé', async () => {
  const game = await play({});
  const client = localClient(game, game.local);
  const action = client.action({ k: 'f', ...(({ x, y }) => ({ x, y }))(client.mineCell()), mark: 1 });
  const first = client.send([action]);
  assert.equal(first.n, 1);
  // Le même drapeau renvoyé, puis un « retrait » réutilisant le numéro : rien ne bouge.
  assert.deepEqual(client.send([action]), first);
  assert.deepEqual(client.send([{ ...action, mark: 0 }]), first);
  const cell = () => game.match.players.get('Alice#1111').game.grid[action.y][action.x].flag;
  assert.equal(cell(), 1);

  const remove = { ...action, mark: 0 };
  assert.deepEqual(client.send([{ ...remove, n: 3 }]), { need: 2 });
  assert.deepEqual(client.send([{ ...remove, n: 2 }, { ...remove, n: 4 }]), { need: 2 });
  assert.equal(cell(), 1, 'rien n’est appliqué avec un trou');

  const batch = Array.from({ length: 65 }, (_, i) => ({ ...remove, n: 2 + i }));
  assert.deepEqual(client.send(batch), { error: 'BAD_REQUEST' });
  assert.equal(cell(), 1);
  assert.equal(client.send(batch.slice(0, 64)).n, 65);
  assert.equal(cell(), 0);
});

test('action sans effet, marque implicite ou autre plateau : le numéro est consommé', async () => {
  const game = await play({});
  const client = localClient(game, game.local);
  const sum = serverSummary(game.match);
  const { x, y } = client.safeCell();
  const actions = [
    client.action({ k: 'o', ...game.match.players.get('Alice#1111').startCell }), // déjà ouverte
    client.action({ k: 'o', x, y, b: 1 }),
    client.action({ k: 'f', x, y, mark: undefined }),
    client.action({ k: '?', x, y }),
  ];
  assert.deepEqual(client.send(actions), { ok: true, m: 1, n: 4, sum });
});

test('playBatch applique les actions même sans rappel `onResult`', async () => {
  const game = await play({});
  const client = localClient(game, game.local);
  const action = client.action({ k: 'f', ...(({ x, y }) => ({ x, y }))(client.mineCell()), mark: 1 });
  playBatch(game.match, 'Alice#1111', 'host', { m: game.local.m, actions: [action] });
  assert.equal(game.match.players.get('Alice#1111').game.grid[action.y][action.x].flag, 1);
});

test('mauvais match : STALE_MATCH, puis la revanche repart à n = 0', async () => {
  const game = await play({});
  const client = localClient(game, game.local);
  assert.deepEqual(client.send([client.action(client.safeCell())], { m: 0 }), { error: 'STALE_MATCH' });
  game.guest.receive('versus:forfeit', { roomId: game.roomId });
  game.host.receive('versus:rematch', { roomId: game.roomId });
  game.guest.receive('versus:rematch', { roomId: game.roomId });
  await tick();
  assert.equal(game.match.matchNo, 2);
  assert.deepEqual(client.send([client.action(client.safeCell())]), { error: 'STALE_MATCH' });
  go(game);
  const local = last(game.host.drain(), 'versus:start_sync_go').local;
  assert.deepEqual([local.m, local.n], [2, 0]);
});

test('action après la fin : consommée, sans effet', async () => {
  const game = await play({});
  const client = localClient(game, game.local);
  const sum = serverSummary(game.match);
  game.guest.receive('versus:forfeit', { roomId: game.roomId });
  assert.deepEqual(client.send([client.action(client.safeCell())]), { ok: true, m: 1, n: 1, sum });
});

test('second onglet : il devient pilote, l’ancien est prévenu puis refusé, et peut reprendre la main', async () => {
  const game = await play({});
  const client = localClient(game, game.local);
  assert.equal(client.do(client.safeCell()).n, 1);
  game.host.drain();

  const other = game.connect('tab2', 'Alice');
  await other.receive('versus:join_room', { roomId: game.roomId });
  assert.deepEqual(only(game.host.inbox, 'versus:superseded'), [{ roomId: game.roomId }]);
  assert.equal(only(game.host.inbox, 'versus:match_start').length, 0);
  assert.equal(last(other.inbox, 'versus:match_start').local.n, 1, 'reprise au numéro reçu');
  assert.deepEqual(client.send([client.action(client.safeCell())]), { error: 'NOT_PILOT' });

  other.drain();
  game.host.drain();
  await game.host.receive('versus:join_room', { roomId: game.roomId });
  assert.equal(only(other.inbox, 'versus:superseded').length, 1);
  assert.equal(last(game.host.inbox, 'versus:match_start').local.n, 1);
});

test('onglet écarté qui quitte la salle : le match continue dans l’autre', async () => {
  const game = await play({});
  const other = game.connect('tab2', 'Alice');
  await other.receive('versus:join_room', { roomId: game.roomId });
  await game.host.receive('versus:leave_room', { roomId: game.roomId });
  assert.equal(game.match.status, 'playing');
  assert.equal(game.match.players.get('Alice#1111').pilot, 'tab2');
  await other.receive('versus:leave_room', { roomId: game.roomId });
  assert.equal(game.match.status, 'finished', 'le pilote qui part abandonne');
});

test('versus:resync du pilote rend aussi `local`', async () => {
  const game = await play({});
  game.host.receive('versus:resync', { roomId: game.roomId });
  const update = last(game.host.drain(), 'versus:state_update');
  assert.equal(update.local.m, 1);
  game.guest.receive('versus:resync', { roomId: game.roomId });
  assert.equal(last(game.guest.drain(), 'versus:state_update').local, undefined);
});

for (const [label, runTask] of [['préchargé', runInProcess], ['sans préchargement', null]]) {
  for (const [name, overrides] of [['Démineur Manches', {}], ['Démineur Infini', { format: 'infinite' }],
    ['Hexcells Manches', { gameType: 'hexcells' }]]) {
    test(`${name}, ${label} : ancien et local dans le même match, jamais plus d’un plateau d’avance`, async () => {
      const game = await play({ runTask }, overrides);
      const client = localClient(game, game.local);
      const sent = [];
      let steps = 0;
      const rounds = game.match.format === 'infinite' ? 4 : 3;
      let done = false;
      while (!done && game.match.status === 'playing') {
        assert.ok(steps++ < 500);
        const cell = client.safeCell();
        if (!cell) break;
        const reply = client.do(cell);
        await tick();
        const messages = game.host.drain();
        for (const board of only(messages, 'versus:board')) {
          const player = game.match.players.get('Alice#1111');
          assert.equal(board.m, 1);
          assert.ok(board.b <= player.boardIndex + 1 && game.match.hasBoard(board.b), `plateau ${board.b} en avance`);
          sent.push(board.b);
          client.board(board);
        }
        if (game.match.status === 'playing') assert.deepEqual(reply.sum, versusPlayer.summary(client.replica));
        done = client.replica.boardIndex >= rounds - 1 && game.match.format === 'infinite';
      }
      assert.deepEqual(sent, [...new Set(sent)].sort((a, b) => a - b), 'chaque plateau une seule fois, dans l’ordre');
      assert.ok(client.replica.boardIndex >= 2, `plateau atteint : ${client.replica.boardIndex}`);
      if (game.match.format === 'rounds') assert.equal(game.match.endReason, 'rounds_completed');
      const maxAsked = Math.max(...game.match.sharedBoards.keys());
      assert.ok(maxAsked <= client.replica.boardIndex, 'sharedBoards ne liste que les plateaux joués');
    });
  }
}

test('mort en local : le sursis part à l’adversaire avec l’heure du serveur', async () => {
  const game = await play({ overtimeMsOverride: 30000 }, { format: 'infinite' });
  const client = localClient(game, game.local);
  // Le survivant n'est pas déjà devant : la mort ouvre un sursis.
  client.do(client.safeCell());
  client.do(client.mineCell());
  client.do(client.mineCell());
  assert.equal(client.replica.alive, false);
  assert.ok(game.match.overtime, 'sursis ouvert');
  const overtime = last(game.host.drain(), 'versus:overtime_started');
  assert.ok(Math.abs(overtime.now - Date.now()) < 5000 && overtime.endsAt > overtime.now);
  assert.equal(last(game.guest.drain(), 'versus:overtime_started').now, undefined, 'ancien client : inchangé');
});
