'use strict';

const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { VersusMatch, sanitizeVersusConfig } = require('../versus/match');
const { registerVersusHandlers, handleVersusJoin, handleVersusDisconnect } = require('../handlers/versus');
const { rooms, removeSocketFromAllRooms } = require('../rooms');

const masterSeed = 'versus-tests';
const minesweeperConfig = {
  difficulty: 'custom', rows: 7, cols: 7, mines: 6, hp: 2, scansAvailable: 1, noGuess: false,
};
const hexSettings = {
  cols: 6, rows: 5, orientation: 'pointy', noGuess: false,
  holeDensity: 0, mineDensity: 0.15, hintsCount: 1, mistakesAllowed: 1,
};
const infiniteOptions = { restoreTool: true, restoreHeart: true, heartEvery: 3 };
const matches = new Set();

afterEach(() => {
  for (const { versus } of rooms.values()) {
    if (versus) matches.add(versus);
  }
  const completedMatches = [...matches];
  for (const match of completedMatches) match.cleanup();
  matches.clear();
  rooms.clear();
  for (const match of completedMatches) {
    assert.equal(match.overtimeTimer, null);
    for (const player of match.players.values()) assert.equal(player.disconnectTimer, null);
  }
});

function config(overrides) {
  return { rounds: 4, minesweeperConfig, hexSettings, infiniteOptions, ...overrides };
}

function startMatch(overrides, seed = masterSeed) {
  const match = new VersusMatch({ roomId: 'TEST', hostKey: 'P1', masterSeed: seed, config: config(overrides) });
  matches.add(match);
  for (const accountKey of ['P1', 'P2']) {
    assert.equal(match.addPlayer({ accountKey, socketId: accountKey }).ok, true);
  }
  assert.deepEqual(match.start('P1'), { ok: true });
  return { match, p1: match.players.get('P1'), p2: match.players.get('P2') };
}

function firstCell(player, predicate) {
  const cell = player.game.grid.flat().find(predicate);
  assert.ok(cell, 'le plateau doit contenir une case adaptée à l’action');
  return cell;
}

function click(match, player, cell) {
  return match.gameType === 'hexcells'
    ? match.hexReveal(player.accountKey, cell.col, cell.row)
    : match.msClick(player.accountKey, cell.x, cell.y);
}

function markReady(match, player) {
  return match.config.style === 'flash'
    ? match.markFlashReady(player.accountKey)
    : click(match, player, player.startCell);
}

function unlockStart(match) {
  const [p1, p2] = match.players.values();
  assert.deepEqual(markReady(match, p1), { ok: true, startReady: true, readyKey: p1.accountKey });
  assert.deepEqual(markReady(match, p2), { ok: true, startGo: true });
  assert.equal(match.startSyncDone, true);
}

function loseMinesweeper(match, player, play = cell => click(match, player, cell)) {
  let result;
  for (const cell of player.game.grid.flat()) {
    if (!cell.isMine || cell.isOpen) continue;
    result = play(cell);
    if (result !== undefined) assert.equal(result.exploded, true);
    if (!player.alive) break;
  }
  assert.equal(player.alive, false);
  return result;
}

function revealSafeMinesweeperCell(match, player) {
  const progressBefore = match.getProgressPct(player);
  const cell = firstCell(player, candidate => !candidate.isMine && !candidate.isOpen);
  assert.deepEqual(click(match, player, cell), { ok: true, exploded: false, boardAdvanced: false });
  assert.ok(match.getProgressPct(player) > progressBefore);
}

function clearBoard(match, player, play = cell => click(match, player, cell)) {
  const { game, boardsCleared } = player;
  const isHex = match.gameType === 'hexcells';
  let result;
  for (const cell of game.grid.flat()) {
    if (cell.isMine) continue;
    // Un clic peut ouvrir plusieurs cases et Hexcells peut remplacer sa grille.
    const current = isHex ? game.grid[cell.col][cell.row] : game.grid[cell.y][cell.x];
    if (isHex ? current.active && !current.revealed : !current.isOpen) {
      result = play(current);
      if (player.game !== game || match.status !== 'playing') break;
    }
  }
  assert.equal(player.boardsCleared, boardsCleared + 1);
  return result;
}

function assertMatchEnd(match, winner, loser, reason) {
  assert.equal(match.status, 'finished');
  assert.equal(match.winnerKey, winner.accountKey);
  assert.equal(match.loserKey, loser.accountKey);
  assert.equal(match.endReason, reason);
}

function setupSockets({ disconnectGraceMs, overtimeMsOverride } = {}) {
  const emissions = [];
  const targetEmitter = target => ({
    emit: (event, payload) => emissions.push({ target, event, payload: structuredClone(payload) }),
  });
  const io = { to: targetEmitter, emit: targetEmitter('*').emit };
  const ctx = {
    masterSeed,
    disconnectGraceMs,
    overtimeMsOverride,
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
    return {
      socket,
      receive: (event, ...args) => listeners.get(`versus:${event}`)(...args),
      disconnect() {
        const affected = removeSocketFromAllRooms(id);
        socket.rooms.clear();
        handleVersusDisconnect(io, socket, ctx, affected);
      },
    };
  }

  return {
    io, ctx, emissions, connect,
    host: connect('host', { pseudo: 'Hôte', tag: 'HOST' }),
    guest: connect('guest', { pseudo: 'Invité', tag: 'GUST' }),
    events: event => emissions.filter(entry => entry.event === `versus:${event}`),
  };
}

async function createLobby(sockets, overrides) {
  await sockets.host.receive('create_room', config(overrides));
  assert.equal(rooms.size, 1);
  const [room] = rooms.values();
  assert.ok(room.versus);
  matches.add(room.versus);
  return { room, roomId: room.id, match: room.versus };
}

async function startSocketMatch(sockets, overrides) {
  const lobby = await createLobby(sockets, overrides);
  const { roomId, match } = lobby;
  await sockets.guest.receive('join_room', { roomId });
  sockets.host.receive('start', { roomId });
  assert.equal(match.status, 'playing');
  const [p1, p2] = match.players.values();
  sockets.emissions.length = 0;
  return { ...lobby, p1, p2 };
}

function sendReady(socket, match, player) {
  const roomId = match.roomId;
  if (match.config.style === 'flash') return socket.receive('start_ready', { roomId });
  const event = match.gameType === 'hexcells' ? 'hex_reveal' : 'ms_click';
  return socket.receive(event, { roomId, ...player.startCell });
}

function unlockSocketStart(sockets, match) {
  const [p1, p2] = match.players.values();
  sendReady(sockets.host, match, p1);
  sendReady(sockets.guest, match, p2);
  assert.equal(match.startSyncDone, true);
  sockets.emissions.length = 0;
}

test('la configuration borne les manches de 1 à 20 et les désactive en Infini', () => {
  for (const [rounds, expected] of [[-5, 1], [1, 1], [7, 7], [20, 20], [99, 20]]) {
    assert.equal(sanitizeVersusConfig({ format: 'rounds', rounds }).rounds, expected);
    assert.equal(sanitizeVersusConfig({ format: 'infinite', rounds }).rounds, null);
  }
});

test('la configuration arrondit et borne la durée du sursis entre 30 et 180 secondes', () => {
  for (const [overtimeSeconds, expected] of [
    [undefined, 60], ['invalide', 60], [0, 30], [30, 30], ['60.5', 61], [180, 180], [999, 180],
  ]) {
    assert.equal(sanitizeVersusConfig({ overtimeSeconds }).overtimeSeconds, expected);
  }
});

test('la cadence de récupération des cœurs ne prend que les valeurs 3, 4 et 5', () => {
  for (const [heartEvery, expected] of [[1, 3], [3, 3], [3.8, 4], [4, 4], [5, 5], [99, 5]]) {
    const sanitized = sanitizeVersusConfig({ format: 'infinite', infiniteOptions: { heartEvery } });
    assert.equal(sanitized.infiniteOptions.heartEvery, expected);
  }
});

for (const [label, overrides] of [
  ['Démineur Full Manches', { format: 'rounds', style: 'full' }],
  ['Démineur Full Infini', { format: 'infinite', style: 'full' }],
  ['Démineur Flash Manches', { format: 'rounds', style: 'flash' }],
  ['Démineur Flash Infini', { format: 'infinite', style: 'flash' }],
  ['Hexcells Full', { gameType: 'hexcells', style: 'full' }],
  ['Hexcells Flash Manches', { gameType: 'hexcells', format: 'rounds', style: 'flash' }],
  ['Hexcells Flash Infini', { gameType: 'hexcells', format: 'infinite', style: 'flash' }],
]) {
  test(`${label} partage les plateaux 0, 1 et 2 entre P1 et P2`, () => {
    const { match, p1, p2 } = startMatch(overrides);
    const isHex = match.gameType === 'hexcells';
    const isFlash = overrides.style === 'flash';

    for (const index of [0, 1, 2]) {
      const blueprint = match.sharedBoards.get(index);
      assert.ok(blueprint);
      for (const player of [p1, p2]) {
        assert.equal(player.boardIndex, index);
        assert.equal(player.boardsCleared, index);
        assert.deepEqual(player.game.grid, blueprint.grid);
        assert.deepEqual(player.startCell, blueprint.startCell);
      }
      assert.notStrictEqual(p1.game.grid, p2.game.grid);
      assert.notStrictEqual(p1.game.grid[0][0], p2.game.grid[0][0]);

      if (index === 0 && !isFlash) {
        assert.ok(p1.startCell);
        assert.deepEqual(p1.startCell, p2.startCell);
      } else {
        assert.equal(blueprint.startCell, null);
      }

      if (index > 0) {
        for (const player of [p1, p2]) {
          const state = match.getPlayerState(player.accountKey);
          assert.equal(state.startCell, null);
          assert.equal(state.startSync, null);
          if (isFlash || isHex || overrides.format === 'rounds') {
            assert.ok(blueprint.grid.flat().some(cell => isHex ? cell.revealed : cell.isOpen));
            assertVisibleOpening(state, blueprint.grid);
          }
        }
      }

      if (!isFlash && overrides.format === 'infinite' && index > 0) {
        const seam = row => row.map(({ isMine, neighborCount }) => ({ isMine, neighborCount }));
        const previous = match.sharedBoards.get(index - 1);
        assert.deepEqual(seam(blueprint.grid[0]), seam(previous.grid.at(-1)), `couture du plateau ${index}`);
      }

      if (index < 2) {
        if (index === 0) unlockStart(match);
        const p2Grid = structuredClone(p2.game.grid);
        clearBoard(match, p1);
        assert.equal(p2.boardIndex, index);
        assert.deepEqual(p2.game.grid, p2Grid);
        clearBoard(match, p2);
      }
    }
  });
}

function assertVisibleOpening(state, grid) {
  if (state.gameType === 'hexcells') {
    assert.ok(state.view.lineHints);
    assert.equal(state.view.minesPlaced, true);
    const visibleFields = ({ col, row, active, revealed, flagged }) => ({ col, row, active, revealed, flagged });
    assert.deepEqual(state.view.grid.map(column => column.map(visibleFields)),
      grid.map(column => column.map(visibleFields)));
  } else {
    const visibleFields = ({ x, y, isOpen, flag, scanned }) => ({ x, y, isOpen, flag, scanned });
    assert.deepEqual(state.grid.map(row => row.map(visibleFields)), grid.map(row => row.map(visibleFields)));
  }
}

function startSync(mode, myReady = false, opponentReady = false, done = false) {
  return { mode, myReady, opponentReady, done };
}

function assertStartLocked(match, player) {
  const { accountKey, startCell } = player;
  const locked = { ok: false, reason: 'START_LOCKED' };
  if (match.gameType === 'hexcells') {
    const { col, row } = firstCell(player, cell => cell.active && !cell.revealed
      && (cell.col !== startCell?.col || cell.row !== startCell?.row));
    assert.deepEqual(match.hexReveal(accountKey, col, row), locked);
    assert.deepEqual(match.hexFlag(accountKey, col, row), locked);
    assert.deepEqual(match.hexHint(accountKey), locked);
  } else {
    const { x, y } = firstCell(player, cell => !cell.isOpen
      && (cell.x !== startCell?.x || cell.y !== startCell?.y));
    assert.deepEqual(match.msClick(accountKey, x, y), locked);
    assert.deepEqual(match.msFlag(accountKey, x, y), locked);
    assert.deepEqual(match.msScan(accountKey, x, y), locked);
  }
}

function assertWaitingBoard(match, player, mode, myReady, opponentReady) {
  const state = match.getPlayerState(player.accountKey);
  assert.equal(state.boardIndex, 0);
  assert.deepEqual(state.startSync, startSync(mode, myReady, opponentReady));
  assert.equal(state.progressPct, 0);
  if (mode === 'ready_button') {
    assert.equal(state.startCell, null);
    assert.equal(player.startCell, null);
  } else {
    assert.ok(state.startCell);
    assert.equal(player.hasClickedCurrentBoard, false);
  }

  if (match.gameType === 'hexcells') {
    assert.equal(state.view.lineHints, null);
    if (mode === 'ready_button') assert.equal(state.view.minesPlaced, false);
    assert.deepEqual(state.view.grid, player.game.grid.map(column => column.map(({ col, row, active }) => ({
      col, row, active, revealed: false, flagged: false,
    }))));
  } else {
    assert.deepEqual(state.grid, player.game.grid.map(row => row.map(({ x, y }) => ({
      x, y, isOpen: false, flag: 0, scanned: null,
    }))));
  }
}

for (const [label, gameType] of [['Démineur', 'minesweeper'], ['Hexcells', 'hexcells']]) {
  test(`${label} Full choisit une startCell commune qui varie selon masterSeed`, () => {
    const startCells = new Set();
    const overrides = { gameType, style: 'full', hexSettings: { ...hexSettings, holeDensity: 0.2 } };
    for (const seed of ['départ-a', 'départ-b', 'départ-c', 'départ-d', 'départ-e']) {
      const { match, p1, p2 } = startMatch(overrides, seed);
      const { startCell } = match.getPlayerState(p1.accountKey);
      assert.ok(startCell, seed);
      assert.deepEqual(startCell, p1.startCell, seed);
      assert.deepEqual(startCell, p2.startCell, seed);
      assert.deepEqual(match.getPlayerState(p2.accountKey).startCell, startCell, seed);
      assert.deepEqual(startMatch(overrides, seed).p1.startCell, startCell, seed);
      if (gameType === 'hexcells') {
        assert.equal(p1.game.grid[startCell.col][startCell.row].active, true, seed);
      }
      startCells.add(JSON.stringify(startCell));
    }
    assert.ok(startCells.size > 1, 'les graines doivent produire plusieurs coordonnées de départ');
  });

  for (const [style, mode] of [['full', 'cell'], ['flash', 'ready_button']]) {
    for (const firstRole of ['P1', 'P2']) {
      test(`${label} ${style} verrouille le plateau 0 jusqu’au départ commun, ${firstRole} prêt en premier`, () => {
        const { match, p1, p2 } = startMatch({ gameType, style });
        const [first, second] = firstRole === 'P1' ? [p1, p2] : [p2, p1];
        const blueprint = match.sharedBoards.get(0);
        assert.equal(match.startedAt, null);
        assert.equal(match.startSyncDone, false);
        for (const player of [first, second]) {
          assertStartLocked(match, player);
          assertWaitingBoard(match, player, mode, false, false);
          assert.deepEqual(player.game.grid, blueprint.grid);
        }

        assert.deepEqual(markReady(match, first), { ok: true, startReady: true, readyKey: first.accountKey });
        assert.deepEqual(markReady(match, first), style === 'full'
          ? { ok: false, reason: 'START_LOCKED' }
          : { ok: false });
        assert.equal(match.startedAt, null);
        assert.equal(match.startSyncDone, false);
        assertStartLocked(match, first);
        assertStartLocked(match, second);
        assertWaitingBoard(match, first, mode, true, false);
        assertWaitingBoard(match, second, mode, false, true);
        for (const player of [first, second]) assert.deepEqual(player.game.grid, blueprint.grid);

        assert.deepEqual(markReady(match, second), { ok: true, startGo: true });
        assert.equal(match.startSyncDone, true);
        assert.ok(Number.isFinite(match.startedAt));
        for (const player of [first, second]) {
          const state = match.getPlayerState(player.accountKey);
          assert.deepEqual(state.startSync, startSync(mode, true, true, true));
          assert.ok(state.progressPct > 0);
          if (style === 'flash') {
            assert.equal(state.startCell, null);
            assert.deepEqual(player.game.grid, blueprint.grid);
            assertVisibleOpening(state, blueprint.grid);
          } else {
            const start = player.startCell;
            assert.equal(player.hasClickedCurrentBoard, true);
            if (gameType === 'hexcells') {
              assert.equal(player.game.grid[start.col][start.row].revealed, true);
              assert.equal(state.view.grid[start.col][start.row].revealed, true);
            } else {
              assert.equal(player.game.grid[start.y][start.x].isOpen, true);
              assert.equal(state.grid[start.y][start.x].isOpen, true);
            }
          }
        }
      });
    }

    test(`${label} ${style} émet le départ synchronisé aux deux joueurs avec leurs vues respectives`, async () => {
      const sockets = setupSockets();
      const { roomId, match, p1, p2 } = await startSocketMatch(sockets, { gameType, style });

      sendReady(sockets.host, match, p1);
      assert.deepEqual(sockets.emissions, [
        { target: 'host', event: 'versus:start_ready', payload: {
          roomId, readyKey: p1.accountKey, startSync: startSync(mode, true, false),
        } },
        { target: 'guest', event: 'versus:start_ready', payload: {
          roomId, readyKey: p1.accountKey, startSync: startSync(mode, false, true),
        } },
      ]);

      sockets.emissions.length = 0;
      sendReady(sockets.guest, match, p2);
      assert.deepEqual(sockets.emissions, [
        { target: 'host', event: 'versus:start_sync_go', payload: {
          roomId, boardIndex: 0, state: match.getPlayerState(p1.accountKey),
          opponent: match.getPlayerProgress(p2.accountKey),
        } },
        { target: 'guest', event: 'versus:start_sync_go', payload: {
          roomId, boardIndex: 0, state: match.getPlayerState(p2.accountKey),
          opponent: match.getPlayerProgress(p1.accountKey),
        } },
      ]);
      for (const { payload } of sockets.emissions) {
        assert.deepEqual(payload.state.startSync, startSync(mode, true, true, true));
        assert.ok(payload.state.progressPct > 0);
      }
    });
  }
}

for (const [style, mode] of [['full', 'cell'], ['flash', 'ready_button']]) {
  test(`une reconnexion en ${style} restitue la disponibilité des deux joueurs pendant l’attente`, async () => {
    const sockets = setupSockets();
    const { roomId, match, p1, p2 } = await startSocketMatch(sockets, { style });
    sendReady(sockets.host, match, p1);

    let guestNew;
    for (const [socket, myReady] of [[sockets.host, true], [sockets.guest, false]]) {
      socket.disconnect();
      sockets.emissions.length = 0;
      const target = `${socket.socket.id}-new`;
      const reconnected = sockets.connect(target, socket.socket.userAccount);
      await reconnected.receive('join_room', { roomId });
      assert.deepEqual(sockets.events('match_start').map(entry => [
        entry.target, entry.payload.roomId, entry.payload.boardIndex, entry.payload.state.startSync,
      ]), [[target, roomId, 0, startSync(mode, myReady, !myReady)]]);
      assert.equal(match.startSyncDone, false);
      assert.equal(match.startedAt, null);
      if (!myReady) guestNew = reconnected;
    }

    sendReady(guestNew, match, p2);
    assert.deepEqual(sockets.events('start_sync_go').map(entry => entry.target), ['host-new', 'guest-new']);
  });
}

function assertHiddenFields(cells, fields) {
  assert.ok(cells.length > 0, 'la vue doit contenir des cases masquées');
  for (const cell of cells) {
    for (const field of fields) assert.equal(Object.hasOwn(cell, field), false, field);
  }
}

test('Démineur Infini Full avec noGuess ouvre seulement la couture des plateaux suivants', () => {
  const { match, p1, p2 } = startMatch({
    format: 'infinite', style: 'full', minesweeperConfig: { ...minesweeperConfig, noGuess: true },
  });
  unlockStart(match);

  for (const index of [1, 2, 3]) {
    for (const player of [p1, p2]) {
      clearBoard(match, player);
      assert.equal(player.boardIndex, index);
      for (const cell of player.game.grid.slice(1).flat()) {
        assert.equal(cell.isOpen, false, `plateau ${index}, case (${cell.x}, ${cell.y})`);
        assert.ok(!cell.given, `plateau ${index}, indice préouvert en (${cell.x}, ${cell.y})`);
      }
    }
  }
});

test('Démineur isole les clics, les drapeaux et les scans de P1', () => {
  const { match, p1, p2 } = startMatch();
  unlockStart(match);
  const gridBefore = structuredClone(p2.game.grid);
  const stateBefore = match.getPlayerState(p2.accountKey);
  const assertP2Unchanged = () => {
    assert.deepEqual(p2.game.grid, gridBefore);
    assert.deepEqual(match.getPlayerState(p2.accountKey), stateBefore);
  };

  const start = p1.startCell;
  const safe = firstCell(p1, cell => !cell.isMine && !cell.isOpen);
  assert.equal(click(match, p1, safe).ok, true);
  assert.equal(p1.game.grid[safe.y][safe.x].isOpen, true);
  assertP2Unchanged();

  const { x, y } = firstCell(p1, cell => !cell.isOpen && cell.isMine);
  assert.equal(match.msFlag(p1.accountKey, x, y).ok, true);
  assert.equal(p1.game.grid[y][x].flag, 1);
  assertP2Unchanged();

  assert.equal(match.msScan(p1.accountKey, x, y).ok, true);
  assert.equal(p1.game.grid[y][x].scanned, 'mine');
  assert.equal(p1.game.scansAvailable, 0);
  assertP2Unchanged();

  const view = match.getPlayerState(p1.accountKey).grid;
  assert.equal(view[y][x].isOpen, false);
  assert.equal(view[start.y][start.x].neighborCount, 0);
  assertHiddenFields(view.flat().filter(cell => !cell.isOpen), ['isMine', 'neighborCount']);
});

test('Hexcells isole les révélations, les drapeaux et les indices de P1', () => {
  const { match, p1, p2 } = startMatch({ gameType: 'hexcells' });
  unlockStart(match);
  const gridBefore = structuredClone(p2.game.grid);
  const stateBefore = match.getPlayerState(p2.accountKey);
  const assertP2Unchanged = () => {
    assert.deepEqual(p2.game.grid, gridBefore);
    assert.deepEqual(match.getPlayerState(p2.accountKey), stateBefore);
  };

  const start = p1.startCell;
  const safe = firstCell(p1, cell => cell.active && !cell.isMine && !cell.revealed);
  assert.equal(click(match, p1, safe).ok, true);
  assert.equal(p1.game.grid[safe.col][safe.row].revealed, true);
  assertP2Unchanged();

  assert.equal(match.hexHint(p1.accountKey).ok, true);
  assert.equal(p1.game.hintsLeft, 0);
  assertP2Unchanged();

  const { col, row } = firstCell(p1, cell => cell.active && !cell.revealed && cell.isMine);
  assert.equal(match.hexFlag(p1.accountKey, col, row).ok, true);
  assert.equal(p1.game.grid[col][row].flagged, true);
  assertP2Unchanged();

  const { view } = match.getPlayerState(p1.accountKey);
  assert.equal(view.cells, undefined);
  assert.equal(view.minesPlaced, true);
  assert.equal(view.gameState, 'playing');
  assert.equal(view.grid.length, p1.game.cols);
  const revealed = view.grid[start.col][start.row];
  const internal = p1.game.grid[start.col][start.row];
  assert.equal(revealed.revealed, true);
  assert.ok(Number.isInteger(revealed.adjacentMines));
  assert.ok(Number.isInteger(revealed.distantMines));
  assert.equal(revealed.adjacentMines, internal.isDistant ? 0 : internal.adjacentMines);
  assert.equal(revealed.distantMines, internal.isDistant ? internal.distantMines : 0);
  assert.equal(view.grid[col][row].flagged, true);
  for (const [c, column] of view.grid.entries()) {
    assert.equal(column.length, p1.game.rows);
    for (const [r, cell] of column.entries()) {
      assert.equal(cell.col, c);
      assert.equal(cell.row, r);
      const current = p1.game.grid[c][r];
      if (!current.revealed) {
        assert.deepEqual(cell, {
          col: c, row: r, active: current.active, revealed: false, flagged: current.flagged,
        });
      }
    }
  }
});

for (const gameType of ['minesweeper', 'hexcells']) {
  test(`${gameType} adresse chaque état à son joueur et la progression à son adversaire`, async () => {
    const sockets = setupSockets();
    const { roomId, match, p1, p2 } = await startSocketMatch(sockets, { gameType });
    unlockSocketStart(sockets, match);
    const isHex = gameType === 'hexcells';
    const play = cell => sockets.host.receive(isHex ? 'hex_reveal' : 'ms_click', { roomId, ...cell });
    const opponentProgress = () => ({
      target: sockets.guest.socket.id,
      event: 'versus:opponent_progress',
      payload: { roomId, opponent: match.getPlayerProgress(p1.accountKey) },
    });

    const safe = firstCell(p1, cell => !cell.isMine && (isHex ? cell.active && !cell.revealed : !cell.isOpen));
    play(isHex ? { col: safe.col, row: safe.row } : { x: safe.x, y: safe.y });

    assert.deepEqual(sockets.emissions, [
      {
        target: sockets.host.socket.id,
        event: 'versus:state_update',
        payload: { roomId, boardIndex: 0, exploded: false, state: match.getPlayerState(p1.accountKey) },
      },
      opponentProgress(),
    ]);

    clearBoard(match, p1, cell => {
      sockets.emissions.length = 0;
      const coords = isHex ? { col: cell.col, row: cell.row } : { x: cell.x, y: cell.y };
      play(coords);
    });

    assert.deepEqual(sockets.emissions, [
      {
        target: sockets.host.socket.id,
        event: 'versus:board_advance',
        payload: {
          roomId, boardIndex: 1, boardsCleared: 1, rewards: null, state: match.getPlayerState(p1.accountKey),
        },
      },
      opponentProgress(),
    ]);
    assert.equal(p2.boardIndex, 0);
  });

  for (const style of ['full', 'flash']) {
    test(`${gameType} ${style} Infini envoie la progression du plateau courant après chaque action`, async () => {
      const sockets = setupSockets();
      const { roomId, match, p1 } = await startSocketMatch(sockets, { gameType, style, format: 'infinite' });
      unlockSocketStart(sockets, match);
      const isHex = gameType === 'hexcells';
      const coords = cell => (isHex ? { col: cell.col, row: cell.row } : { x: cell.x, y: cell.y });
      const play = cell => sockets.host.receive(isHex ? 'hex_reveal' : 'ms_click', { roomId, ...coords(cell) });
      const progressSent = () => sockets.events('opponent_progress').map(({ target, payload }) => {
        assert.equal(target, 'guest');
        return payload.opponent;
      });

      play(firstCell(p1, cell => !cell.isMine && (isHex ? cell.active && !cell.revealed : !cell.isOpen)));
      const [afterClick] = progressSent();
      assert.equal(afterClick.boardIndex, 0);
      assert.equal(afterClick.progressPct, match.getProgressPct(p1));
      assert.ok(afterClick.progressPct > 0);

      clearBoard(match, p1, cell => {
        sockets.emissions.length = 0;
        play(cell);
      });
      const [afterAdvance] = progressSent();
      assert.equal(sockets.events('board_advance').length, 1);
      assert.equal(afterAdvance.boardIndex, 1);
      assert.equal(afterAdvance.boardsCleared, 1);
      assert.equal(afterAdvance.progressPct, match.getProgressPct(p1));
      assert.ok(afterAdvance.progressPct < 100);
    });
  }

  test(`${gameType} donne la victoire à l’adversaire quand le dernier cœur est perdu`, () => {
    const { match, p1, p2 } = startMatch({ gameType });
    unlockStart(match);
    const isHex = gameType === 'hexcells';
    const mine = () => firstCell(p1, cell => cell.isMine && !(isHex ? cell.revealed : cell.isOpen));

    assert.deepEqual(click(match, p1, mine()), { ok: true, exploded: true, boardAdvanced: false });
    assert.equal(match.status, 'playing');
    assert.equal(p1.alive, true);
    assert.equal(isHex ? p1.game.mistakes : p1.game.hp, 1);

    assert.deepEqual(click(match, p1, mine()), {
      ok: true, exploded: true,
      matchEnd: { winnerKey: p2.accountKey, loserKey: p1.accountKey, reason: 'opponent_died' },
    });
    assert.equal(isHex ? p1.game.mistakes : p1.game.hp, isHex ? hexSettings.mistakesAllowed + 1 : 0);
    assert.equal(p1.alive, false);
    assertMatchEnd(match, p2, p1, 'opponent_died');
  });
}

test('le premier à finir les N manches gagne immédiatement', () => {
  const { match, p1, p2 } = startMatch({ rounds: 2 });
  unlockStart(match);

  clearBoard(match, p2);
  assert.equal(match.status, 'playing');
  clearBoard(match, p1);
  assert.equal(match.status, 'playing');

  assert.deepEqual(clearBoard(match, p2), {
    ok: true, exploded: false, boardAdvanced: false,
    matchEnd: { winnerKey: p2.accountKey, loserKey: p1.accountKey, reason: 'rounds_completed' },
  });
  assertMatchEnd(match, p2, p1, 'rounds_completed');
  assert.equal(p2.boardsCleared, 2);
  assert.equal(p2.boardIndex, 1);
  assert.equal(p1.boardsCleared, 1);
  assert.deepEqual([...match.sharedBoards.keys()], [0, 1]);
});

test('en Infini, le premier joueur éliminé gagne si le survivant meurt moins loin', () => {
  const { match, p1, p2 } = startMatch({ format: 'infinite', overtimeSeconds: 45 });
  unlockStart(match);
  for (let index = 0; index < 3; index++) clearBoard(match, p1);
  clearBoard(match, p2);

  const progress = match.computeProgressPct(p1);
  const result = loseMinesweeper(match, p1);
  assert.deepEqual(result, {
    ok: true, exploded: true, boardAdvanced: false, overtimeStarted: match.getOvertimePublic(),
  });
  assert.equal(result.overtimeStarted.targetBoardsCleared, 3);
  assert.equal(result.overtimeStarted.targetProgressPct, progress);
  assert.equal(result.overtimeStarted.durationMs, 45000);
  assert.equal(match.status, 'playing');
  assert.ok(match.overtimeTimer);
  assert.equal(click(match, p1, firstCell(p1, cell => !cell.isOpen)).ok, false);

  assert.deepEqual(loseMinesweeper(match, p2), {
    ok: true, exploded: true,
    matchEnd: { winnerKey: p1.accountKey, loserKey: p2.accountKey, reason: 'opponent_died' },
  });
  assertMatchEnd(match, p1, p2, 'opponent_died');
  assert.equal(p2.finalBoardsCleared, 1);
  assert.equal(match.getMatchEndPayloadFor(p1.accountKey).stats.myProgressPct, progress);
  assert.equal(match.overtimeTimer, null);
});

test('en Infini, le sursis réserve la progression du joueur tombé à ce joueur', () => {
  const { match, p1, p2 } = startMatch({ format: 'infinite' });
  unlockStart(match);
  clearBoard(match, p1);
  revealSafeMinesweeperCell(match, p1);
  const progress = match.getProgressPct(p1);
  assert.ok(progress > 0);
  assert.equal(match.getPlayerProgress(p1.accountKey).progressPct, progress);

  loseMinesweeper(match, p1);
  const overtime = match.getOvertimePublic();
  const { targetProgressPct, ...survivorOvertime } = overtime;
  assert.equal(targetProgressPct, progress);
  assert.deepEqual(match.getOvertimeFor(p1.accountKey), overtime);
  assert.deepEqual(match.getOvertimeFor(p2.accountKey), survivorOvertime);
  assert.equal(match.getPlayerProgress(p1.accountKey).progressPct, 0);

  revealSafeMinesweeperCell(match, p2);
  assert.equal(match.getPlayerProgress(p2.accountKey).progressPct, match.getProgressPct(p2));
  assert.equal(p1.finalProgressPct, progress);
});

test('en Infini, le survivant déjà devant gagne dès la première élimination', () => {
  const { match, p1, p2 } = startMatch({ format: 'infinite' });
  unlockStart(match);
  clearBoard(match, p2);

  assert.deepEqual(loseMinesweeper(match, p1), {
    ok: true, exploded: true,
    matchEnd: { winnerKey: p2.accountKey, loserKey: p1.accountKey, reason: 'surpassed_opponent' },
  });
  assertMatchEnd(match, p2, p1, 'surpassed_opponent');
  assert.equal(match.getOvertimePublic(), null);
  assert.equal(match.overtimeTimer, null);
});

// Règle du sursis : il ne démarre que si le joueur éliminé en premier est strictement devant
// (plateaux d'abord, puis % de progression). Sinon la partie se termine immédiatement.
function loseAny(match, player) {
  const isHex = match.gameType === 'hexcells';
  for (const cell of player.game.grid.flat()) {
    if (!cell.isMine || (isHex ? cell.revealed : cell.isOpen)) continue;
    const result = click(match, player, cell);
    if (!player.alive) return result;
  }
  assert.fail('le joueur aurait dû être éliminé');
}

function revealSafeAny(match, player) {
  const isHex = match.gameType === 'hexcells';
  const progressBefore = match.getProgressPct(player);
  const cell = firstCell(player, candidate => !candidate.isMine && (isHex ? candidate.active && !candidate.revealed : !candidate.isOpen));
  assert.equal(click(match, player, cell).ok, true);
  assert.ok(match.getProgressPct(player) > progressBefore);
}

for (const [label, overrides] of [
  ['Démineur Full', { gameType: 'minesweeper', style: 'full' }],
  ['Démineur Flash', { gameType: 'minesweeper', style: 'flash' }],
  ['Hexcells Full', { gameType: 'hexcells', style: 'full' }],
  ['Hexcells Flash', { gameType: 'hexcells', style: 'flash' }],
]) {
  const setup = () => {
    const started = startMatch({ ...overrides, format: 'infinite', overtimeSeconds: 45 });
    unlockStart(started.match);
    return started;
  };
  const assertImmediateWin = (match, result, winner, loser) => {
    assert.deepEqual(result, {
      ok: true, exploded: true,
      matchEnd: { winnerKey: winner.accountKey, loserKey: loser.accountKey, reason: 'surpassed_opponent' },
    });
    assertMatchEnd(match, winner, loser, 'surpassed_opponent');
    assert.equal(match.getOvertimePublic(), null);
    assert.equal(match.overtimeTimer, null);
  };

  test(`${label} Infini : mort derrière aux plateaux, victoire immédiate de l’autre sans sursis`, () => {
    const { match, p1, p2 } = setup();
    clearBoard(match, p2);
    assertImmediateWin(match, loseAny(match, p1), p2, p1);
  });

  test(`${label} Infini : mort derrière au % à plateaux égaux, victoire immédiate de l’autre sans sursis`, () => {
    const { match, p1, p2 } = setup();
    revealSafeAny(match, p2);
    assertImmediateWin(match, loseAny(match, p1), p2, p1);
  });

  test(`${label} Infini : mort devant aux plateaux, le sursis démarre`, () => {
    const { match, p1, p2 } = setup();
    clearBoard(match, p1);
    const result = loseAny(match, p1);
    assert.deepEqual(result, {
      ok: true, exploded: true, boardAdvanced: false, overtimeStarted: match.getOvertimePublic(),
    });
    assert.deepEqual(
      [result.overtimeStarted.fallenKey, result.overtimeStarted.survivorKey, result.overtimeStarted.targetBoardsCleared],
      [p1.accountKey, p2.accountKey, 1],
    );
    assert.equal(match.status, 'playing');
    assert.ok(match.overtimeTimer);
  });

  test(`${label} Infini : mort devant au % à plateaux égaux, le sursis démarre`, () => {
    const { match, p1, p2 } = setup();
    revealSafeAny(match, p1);
    const progress = match.getProgressPct(p1);
    const result = loseAny(match, p1);
    assert.deepEqual(result, {
      ok: true, exploded: true, boardAdvanced: false, overtimeStarted: match.getOvertimePublic(),
    });
    assert.equal(result.overtimeStarted.targetBoardsCleared, 0);
    assert.equal(result.overtimeStarted.targetProgressPct, progress);
    assert.equal(result.overtimeStarted.survivorKey, p2.accountKey);
    assert.equal(match.status, 'playing');
    assert.ok(match.overtimeTimer);
  });

  test(`${label} Infini : les plateaux priment sur le % pour décider du sursis`, () => {
    const { match, p1, p2 } = setup();
    clearBoard(match, p1);
    while (match.getProgressPct(p2) <= match.getProgressPct(p1)) revealSafeAny(match, p2);
    assert.equal(p2.boardsCleared, 0);
    assert.equal(loseAny(match, p1).overtimeStarted.targetBoardsCleared, 1);
    assert.equal(match.status, 'playing');
  });

  test(`${label} Infini : égalité parfaite à la mort, le sursis démarre (nul seulement si toujours égaux à la fin)`, () => {
    const { match, p1, p2 } = setup();
    assert.equal(match.getProgressPct(p1), match.getProgressPct(p2));
    const result = loseAny(match, p1);
    assert.deepEqual(result, {
      ok: true, exploded: true, boardAdvanced: false, overtimeStarted: match.getOvertimePublic(),
    });
    assert.deepEqual(
      [result.overtimeStarted.fallenKey, result.overtimeStarted.survivorKey, result.overtimeStarted.targetBoardsCleared],
      [p1.accountKey, p2.accountKey, 0],
    );
    assert.equal(result.overtimeStarted.targetProgressPct, match.getProgressPct(p2));
    assert.equal(match.status, 'playing');
    assert.ok(match.overtimeTimer);

    // Le survivant meurt à égalité parfaite : match nul.
    assert.deepEqual(loseAny(match, p2).matchEnd, { winnerKey: null, loserKey: null, reason: 'opponent_died' });
    assert.equal(match.status, 'finished');
    assert.equal(match.overtimeTimer, null);
    for (const player of [p1, p2]) assert.equal(match.getMatchEndPayloadFor(player.accountKey).myResult, 'draw');
  });
}

test('en Infini, la mort derrière termine le match pour les deux joueurs sans annoncer de sursis', async () => {
  const sockets = setupSockets({ overtimeMsOverride: 20 });
  const { roomId, match, p1, p2 } = await startSocketMatch(sockets, { format: 'infinite' });
  unlockSocketStart(sockets, match);
  clearBoard(match, p2);
  loseMinesweeper(match, p1, ({ x, y }) => sockets.host.receive('ms_click', { roomId, x, y }));

  assertMatchEnd(match, p2, p1, 'surpassed_opponent');
  assert.deepEqual(sockets.events('overtime_started'), []);
  assert.deepEqual(sockets.events('match_end').map(({ target, payload }) => [target, payload.reason, payload.myResult]), [
    ['host', 'surpassed_opponent', 'loss'], ['guest', 'surpassed_opponent', 'win'],
  ]);
  await delay(40);
  assert.equal(sockets.events('match_end').length, 2);
});

test('en Infini, une égalité parfaite à la première mort lance le sursis puis finit nul s’ils sont toujours égaux', async () => {
  const sockets = setupSockets({ overtimeMsOverride: 20 });
  const { roomId, match, p1 } = await startSocketMatch(sockets, { format: 'infinite' });
  unlockSocketStart(sockets, match);
  loseMinesweeper(match, p1, ({ x, y }) => sockets.host.receive('ms_click', { roomId, x, y }));

  assert.equal(match.status, 'playing');
  assert.equal(sockets.events('overtime_started').length, 2);
  assert.deepEqual(sockets.events('match_end'), []);
  await delay(40);

  assert.deepEqual([match.status, match.winnerKey, match.loserKey, match.endReason], ['finished', null, null, 'overtime_expired']);
  assert.deepEqual(sockets.events('match_end').map(({ target, payload }) => [target, payload.reason, payload.myResult]), [
    ['host', 'overtime_expired', 'draw'], ['guest', 'overtime_expired', 'draw'],
  ]);
});

test('le sursis est annoncé aux deux joueurs, repris à la reconnexion et écourté par le dépassement', async () => {
  const sockets = setupSockets({ overtimeMsOverride: 10000, disconnectGraceMs: 20000 });
  const { roomId, match, p1, p2 } = await startSocketMatch(sockets, { format: 'infinite' });
  unlockSocketStart(sockets, match);
  clearBoard(match, p1);
  const play = (socket, { x, y }) => socket.receive('ms_click', { roomId, x, y });
  loseMinesweeper(match, p1, cell => {
    sockets.emissions.length = 0;
    play(sockets.host, cell);
  });

  const overtime = match.getOvertimePublic();
  assert.deepEqual(overtime, {
    fallenKey: p1.accountKey, survivorKey: p2.accountKey, targetBoardsCleared: 1,
    targetProgressPct: p1.finalProgressPct, startedAt: overtime.startedAt,
    endsAt: overtime.startedAt + 10000, durationMs: 10000,
  });
  // Le survivant ne reçoit jamais la progression figée à battre.
  const { targetProgressPct, ...survivorOvertime } = overtime;
  assert.ok(targetProgressPct > 0);
  assert.deepEqual(sockets.emissions, [
    { target: 'host', event: 'versus:state_update', payload: {
      roomId, boardIndex: 1, exploded: true, state: match.getPlayerState(p1.accountKey),
    } },
    { target: 'guest', event: 'versus:opponent_progress', payload: {
      roomId, opponent: { ...match.getPlayerProgress(p1.accountKey), progressPct: 0 },
    } },
    { target: 'host', event: 'versus:overtime_started', payload: { roomId, ...overtime } },
    { target: 'guest', event: 'versus:overtime_started', payload: { roomId, ...survivorOvertime } },
  ]);

  sockets.guest.disconnect();
  const reconnected = sockets.connect('guest-new', sockets.guest.socket.userAccount);
  await reconnected.receive('join_room', { roomId });
  assert.deepEqual(sockets.events('match_start').map(({ target, payload }) => [target, payload.overtime]), [
    ['guest-new', survivorOvertime],
  ]);
  assert.equal(sockets.events('match_start')[0].payload.opponent.progressPct, 0);

  clearBoard(match, p2, cell => play(reconnected, cell));
  assert.equal(match.status, 'playing');
  assert.deepEqual(match.getOvertimePublic(), overtime);
  clearBoard(match, p2, cell => play(reconnected, cell));
  assertMatchEnd(match, p2, p1, 'surpassed_opponent');
  assert.equal(p2.game.boardsCleared, 2);
  assert.equal(p2.boardIndex, 1);
  assert.equal(match.sharedBoards.has(2), false);
  assert.equal(match.overtimeTimer, null);
  assert.deepEqual(sockets.events('match_end').map(({ target, payload }) => [target, payload.reason, payload.myResult]), [
    ['host', 'surpassed_opponent', 'loss'], ['guest-new', 'surpassed_opponent', 'win'],
  ]);

  sockets.emissions.length = 0;
  sockets.host.receive('rematch', { roomId });
  reconnected.receive('rematch', { roomId });
  assert.equal(match.status, 'playing');
  assert.equal(match.getOvertimePublic(), null);
  assert.equal(match.overtimeTimer, null);
  for (const player of [p1, p2]) {
    assert.equal(player.finalBoardsCleared, null);
    assert.equal(player.finalProgressPct, null);
  }
  assert.deepEqual(sockets.events('match_start').map(({ payload }) => Object.hasOwn(payload, 'overtime')), [false, false]);
});

// Le joueur tombé est devant ou à égalité à sa mort ; le survivant peut le rattraper pendant le sursis.
for (const [label, prepare, catchUp, winnerIndex] of [
  ['départage au nombre de plateaux', (match, p1) => clearBoard(match, p1), () => {}, 0],
  ['départage à la progression du joueur tombé', (match, p1) => revealSafeMinesweeperCell(match, p1), () => {}, 0],
  ['départage à la progression du survivant', (match, p1) => revealSafeMinesweeperCell(match, p1), (match, p2) => {
    revealSafeMinesweeperCell(match, p2);
    revealSafeMinesweeperCell(match, p2);
  }, 1],
  ['égalité de plateaux et de progression dès la mort', () => {}, () => {}, null],
  ['égalité de plateaux et de progression après rattrapage', (match, p1) => revealSafeMinesweeperCell(match, p1),
    (match, p2) => revealSafeMinesweeperCell(match, p2), null],
]) {
  test(`expiration du sursis avec ${label}`, async () => {
    const sockets = setupSockets({ overtimeMsOverride: 20 });
    const { roomId, match, p1, p2 } = await startSocketMatch(sockets, { format: 'infinite' });
    unlockSocketStart(sockets, match);
    prepare(match, p1, p2);
    loseMinesweeper(match, p1, ({ x, y }) => sockets.host.receive('ms_click', { roomId, x, y }));

    assert.equal(match.status, 'playing');
    assert.deepEqual(sockets.events('match_end'), []);
    catchUp(match, p2);
    const progress = [p1, p2].map(player => match.getProgressPct(player));
    await delay(35);

    const players = [p1, p2];
    const winnerKey = winnerIndex === null ? null : players[winnerIndex].accountKey;
    const loserKey = winnerIndex === null ? null : players[1 - winnerIndex].accountKey;
    assert.equal(match.status, 'finished');
    assert.equal(match.overtimeTimer, null);
    assert.deepEqual(sockets.events('match_end').map(({ target, payload }, index) => {
      assert.deepEqual(payload.stats, {
        myBoards: players[index].boardsCleared, opponentBoards: players[1 - index].boardsCleared,
        myProgressPct: progress[index], opponentProgressPct: progress[1 - index],
        durationMs: match.finishedAt - match.startedAt,
      });
      return [target, payload.reason, payload.winnerKey, payload.loserKey, payload.myResult];
    }), [
      ['host', 'overtime_expired', winnerKey, loserKey, winnerIndex === null ? 'draw' : winnerIndex === 0 ? 'win' : 'loss'],
      ['guest', 'overtime_expired', winnerKey, loserKey, winnerIndex === null ? 'draw' : winnerIndex === 1 ? 'win' : 'loss'],
    ]);
  });
}

test('le sursis expire avant la grâce de déconnexion et libère la salle vide', async () => {
  const sockets = setupSockets({ overtimeMsOverride: 25, disconnectGraceMs: 1000 });
  const { roomId, match, p1, p2 } = await startSocketMatch(sockets, { format: 'infinite' });
  unlockSocketStart(sockets, match);
  clearBoard(match, p1);
  loseMinesweeper(match, p1, ({ x, y }) => sockets.host.receive('ms_click', { roomId, x, y }));
  sockets.host.disconnect();
  sockets.guest.disconnect();

  assert.equal(p1.disconnectTimer, null);
  assert.equal(p2.disconnectTimer, null);
  assert.equal(match.status, 'playing');
  assert.ok(rooms.has(roomId));
  await delay(40);

  assertMatchEnd(match, p1, p2, 'overtime_expired');
  assert.equal(match.overtimeTimer, null);
  assert.equal(rooms.has(roomId), false);
});

test('la grâce de déconnexion peut expirer avant le sursis du survivant', async () => {
  const sockets = setupSockets({ overtimeMsOverride: 1000, disconnectGraceMs: 20 });
  const { roomId, match, p1, p2 } = await startSocketMatch(sockets, { format: 'infinite' });
  unlockSocketStart(sockets, match);
  loseMinesweeper(match, p1, ({ x, y }) => sockets.host.receive('ms_click', { roomId, x, y }));
  sockets.host.disconnect();
  sockets.guest.disconnect();

  assert.equal(p1.disconnectTimer, null);
  assert.ok(p2.disconnectTimer);
  assert.ok(match.overtimeTimer);
  await delay(35);

  assertMatchEnd(match, p1, p2, 'disconnect_timeout');
  assert.equal(p2.disconnectTimer, null);
  assert.equal(match.overtimeTimer, null);
  assert.equal(rooms.has(roomId), false);
});

for (const event of ['forfeit', 'leave_room']) {
  test(`versus:${event} donne la victoire à l’autre joueur en cours de match`, async () => {
    const sockets = setupSockets();
    const { room, roomId, match, p1, p2 } = await startSocketMatch(sockets);
    unlockSocketStart(sockets, match);

    await sockets.guest.receive(event, { roomId });

    assertMatchEnd(match, p1, p2, 'forfeit');
    assert.deepEqual(sockets.events('match_end').map(({ target, payload }) => [
      target, payload.reason, payload.myResult,
    ]), [['host', 'forfeit', 'win'], ['guest', 'forfeit', 'loss']]);
    if (event === 'leave_room') {
      assert.equal(room.members.has('guest'), false);
      assert.equal(sockets.guest.socket.rooms.has(roomId), false);
    }
  });
}

test('une reconnexion dans les 120 ms annule le timer et restitue l’état du joueur', async () => {
  const sockets = setupSockets({ disconnectGraceMs: 120 });
  const { room, roomId, match, p1, p2 } = await startSocketMatch(sockets);
  unlockSocketStart(sockets, match);
  clearBoard(match, p2);
  const { x, y } = firstCell(p2, cell => !cell.isOpen);
  sockets.guest.receive('ms_flag', { roomId, x, y });
  const state = match.getPlayerState(p2.accountKey);
  assert.equal(state.grid[y][x].flag, 1);
  assert.equal(state.boardIndex, 1);

  sockets.guest.disconnect();
  assert.ok(p2.disconnectTimer);
  assert.equal(p2.connected, false);
  assert.equal(room.members.has('guest'), false);
  assert.equal(match.status, 'playing');
  sockets.emissions.length = 0;

  const reconnected = sockets.connect('guest-new', sockets.guest.socket.userAccount);
  await reconnected.receive('join_room', { roomId });

  assert.equal(p2.disconnectTimer, null);
  assert.equal(p2.connected, true);
  assert.deepEqual([...p2.socketIds], ['guest-new']);
  assert.deepEqual(sockets.events('match_start'), [{
    target: 'guest-new',
    event: 'versus:match_start',
    payload: {
      roomId, config: match.config, myRole: 'P2', boardIndex: 1, totalRounds: 4,
      state, opponent: match.getPlayerProgress(p1.accountKey),
    },
  }]);
  await delay(140);
  assert.equal(match.status, 'playing');
  assert.deepEqual(sockets.events('match_end'), []);
});

test('après 35 ms de déconnexion, l’adversaire gagne par expiration du délai', async () => {
  const sockets = setupSockets({ disconnectGraceMs: 35 });
  const { roomId, match, p1, p2 } = await startSocketMatch(sockets);
  unlockSocketStart(sockets, match);

  sockets.guest.disconnect();
  assert.ok(p2.disconnectTimer);
  assert.equal(match.status, 'playing');
  assert.deepEqual(sockets.events('match_end'), []);
  await delay(55);

  assertMatchEnd(match, p1, p2, 'disconnect_timeout');
  assert.equal(p2.disconnectTimer, null);
  assert.deepEqual(sockets.events('match_end').map(({ target, payload }) => [
    target, payload.roomId, payload.reason, payload.myResult,
  ]), [['host', roomId, 'disconnect_timeout', 'win']]);
});

test('la revanche attend les deux joueurs puis renouvelle la graine et les plateaux', async () => {
  const sockets = setupSockets();
  const { roomId, match, p1, p2 } = await startSocketMatch(sockets);
  unlockSocketStart(sockets, match);
  clearBoard(match, p1);
  const previousSeed = match.masterSeed;
  const previousBoards = [...match.sharedBoards];
  assert.deepEqual(previousBoards.map(([index]) => index), [0, 1]);
  await sockets.guest.receive('forfeit', { roomId });
  sockets.emissions.length = 0;

  sockets.host.receive('rematch', { roomId });

  assert.equal(match.status, 'finished');
  assert.equal(p1.rematchWanted, true);
  assert.equal(p2.rematchWanted, false);
  assert.equal(sockets.events('lobby_state').at(-1).payload.players[0].rematchWanted, true);
  assert.equal(match.masterSeed, previousSeed);
  assert.deepEqual([...match.sharedBoards], previousBoards);
  assert.deepEqual(sockets.events('match_start'), []);

  sockets.guest.receive('rematch', { roomId });

  assert.equal(match.status, 'playing');
  assert.equal(match.startSyncDone, false);
  assert.equal(match.startedAt, null);
  for (const player of [p1, p2]) {
    assert.equal(player.startReady, false);
    assert.deepEqual(match.getPlayerState(player.accountKey).startSync, startSync('cell'));
  }
  assert.notEqual(match.masterSeed, previousSeed);
  assert.deepEqual([...match.sharedBoards.keys()], [0]);
  assert.notStrictEqual(match.sharedBoards.get(0), previousBoards[0][1]);
  assert.deepEqual([p1.rematchWanted, p2.rematchWanted], [false, false]);
  assert.deepEqual([p1.boardsCleared, p2.boardsCleared], [0, 0]);
  assert.deepEqual(sockets.events('match_start').map(({ target, payload }) => [
    target, payload.myRole, payload.boardIndex, payload.state,
  ]), [
    ['host', 'P1', 0, match.getPlayerState(p1.accountKey)],
    ['guest', 'P2', 0, match.getPlayerState(p2.accountKey)],
  ]);
});

test('Démineur Infini restaure le scanner puis le cœur de P1 à leurs plafonds', () => {
  const { match, p1, p2 } = startMatch({ format: 'infinite' });
  unlockStart(match);
  const otherState = match.getPlayerState(p2.accountKey);
  const mine = firstCell(p1, cell => cell.isMine);
  assert.equal(match.msScan(p1.accountKey, mine.x, mine.y).ok, true);
  assert.equal(click(match, p1, mine).exploded, true);
  assert.equal(p1.game.scansAvailable, 0);
  assert.equal(p1.game.hp, 1);

  for (const count of [1, 2, 3]) {
    const result = clearBoard(match, p1);
    const state = match.getPlayerState(p1.accountKey);
    assert.deepEqual(result.rewards, {
      toolRestored: count === 1,
      heartRestored: count === 3,
      scansAvailable: 1,
      hp: count === 3 ? 2 : 1,
    });
    assert.equal(state.boardIndex, count);
    assert.equal(state.scansAvailable, state.maxScans);
    assert.equal(state.hp, state.maxHp - (count === 3 ? 0 : 1));
    assert.deepEqual(match.getPlayerState(p2.accountKey), otherState);
  }
});

test('Hexcells Infini restaure l’indice puis efface une erreur de P1', () => {
  const { match, p1, p2 } = startMatch({ gameType: 'hexcells', format: 'infinite' });
  unlockStart(match);
  const otherState = match.getPlayerState(p2.accountKey);
  assert.equal(match.hexHint(p1.accountKey).ok, true);
  assert.equal(click(match, p1, firstCell(p1, cell => cell.isMine)).exploded, true);
  assert.equal(p1.game.hintsLeft, 0);
  assert.equal(p1.game.mistakes, 1);

  for (const count of [1, 2, 3]) {
    const result = clearBoard(match, p1);
    const state = match.getPlayerState(p1.accountKey);
    assert.deepEqual(result.rewards, { hint: Number(count === 1), heart: Number(count === 3) });
    assert.equal(state.boardIndex, count);
    assert.equal(state.hintsLeft, state.maxHints);
    assert.equal(state.mistakes, count === 3 ? 0 : 1);
    assert.deepEqual(match.getPlayerState(p2.accountKey), otherState);
  }
});

test('le lobby renvoie NOT_FOUND, NOT_HOST, NOT_ENOUGH_PLAYERS, FULL et STARTED', async () => {
  const sockets = setupSockets();
  const { host, guest, ctx, io } = sockets;
  const outsider = sockets.connect('outsider');
  const { room, roomId, match } = await createLobby(sockets);

  assert.equal(await handleVersusJoin(io, outsider.socket, ctx, { roomId: 'ABSENTE' }), false);
  assert.deepEqual(sockets.events('error').at(-1), {
    target: 'outsider', event: 'versus:error', payload: { reason: 'NOT_FOUND' },
  });
  host.receive('start', { roomId });
  await guest.receive('join_room', { roomId });
  guest.receive('start', { roomId });
  await outsider.receive('join_room', roomId);
  assert.equal(match.status, 'waiting');

  host.receive('start', { roomId });
  assert.equal(match.status, 'playing');
  await outsider.receive('join_room', roomId);

  assert.deepEqual(sockets.events('error').map(({ target, payload }) => [target, payload.reason]), [
    ['outsider', 'NOT_FOUND'],
    ['host', 'NOT_ENOUGH_PLAYERS'],
    ['guest', 'NOT_HOST'],
    ['outsider', 'FULL'],
    ['outsider', 'STARTED'],
  ]);
  assert.equal(match.players.size, 2);
  assert.equal(room.members.has('outsider'), false);
  assert.deepEqual([...outsider.socket.rooms], ['outsider']);
});

for (const form of ['objet', 'positionnelle']) {
  test(`handleVersusJoin accepte la forme ${form}`, async () => {
    const sockets = setupSockets();
    const { room, roomId, match } = await createLobby(sockets);
    const isObject = form === 'objet';
    const guest = isObject ? sockets.guest : sockets.connect('legacy');
    const args = isObject ? { roomId } : [roomId, 'Historique', 'LEGA'];
    const accountKey = isObject ? 'Invité#GUST' : 'Historique#LEGA';

    assert.equal(await handleVersusJoin(sockets.io, guest.socket, sockets.ctx, args), true);

    assert.equal(guest.socket.rooms.has(roomId), true);
    assert.equal(room.members.get(guest.socket.id).accountKey, accountKey);
    assert.equal(room.members.get(guest.socket.id).role, 'P2');
    assert.deepEqual([...match.players.get(accountKey).socketIds], [guest.socket.id]);
    assert.deepEqual(sockets.events('error'), []);
  });
}

for (const gameType of ['minesweeper', 'hexcells']) {
  test(`${gameType} expose progressPct dans chaque état personnel émis`, async () => {
    const sockets = setupSockets({ disconnectGraceMs: 5000 });
    const { roomId, match, p1, p2 } = await startSocketMatch(sockets, { gameType });
    const isHex = gameType === 'hexcells';
    const play = cell => sockets.host.receive(isHex ? 'hex_reveal' : 'ms_click', {
      roomId, ...(isHex ? { col: cell.col, row: cell.row } : { x: cell.x, y: cell.y }),
    });
    const assertPct = (state, player) => {
      assert.ok(Number.isInteger(state.progressPct) && state.progressPct >= 0 && state.progressPct <= 100);
      assert.equal(state.progressPct, match.getProgressPct(player));
    };

    assert.equal(match.getPlayerState(p1.accountKey).progressPct, 0);
    sendReady(sockets.host, match, p1);
    sendReady(sockets.guest, match, p2);
    const startsByPlayer = sockets.events('start_sync_go');
    assert.equal(startsByPlayer.length, 2);
    assertPct(startsByPlayer[0].payload.state, p1);
    assertPct(startsByPlayer[1].payload.state, p2);
    assert.ok(startsByPlayer[0].payload.state.progressPct > 0);

    const safe = firstCell(p1, cell => !cell.isMine && (isHex ? cell.active && !cell.revealed : !cell.isOpen));
    play(safe);
    assertPct(sockets.events('state_update')[0].payload.state, p1);

    clearBoard(match, p1, cell => { sockets.emissions.length = 0; play(cell); });
    assertPct(sockets.events('board_advance')[0].payload.state, p1);

    sockets.guest.disconnect();
    const reconnected = sockets.connect('guest-new', sockets.guest.socket.userAccount);
    await reconnected.receive('join_room', { roomId });
    assertPct(sockets.events('match_start').at(-1).payload.state, p2);

    reconnected.receive('forfeit', { roomId });
    const ended = sockets.events('match_end').map(({ payload }) => payload);
    for (const payload of ended) assert.equal(payload.myRevealState.progressPct, payload.stats.myProgressPct);

    sockets.emissions.length = 0;
    sockets.host.receive('rematch', { roomId });
    reconnected.receive('rematch', { roomId });
    const starts = sockets.events('match_start');
    assert.equal(starts.length, 2);
    for (const { payload } of starts) assert.equal(payload.state.progressPct, 0);
  });
}

// Le joueur tombé est devant ou à égalité à sa mort (sinon il n'y a pas de sursis) ; le survivant peut rattraper puis mourir.
for (const [label, prepare, catchUp, expected] of [
  ['le survivant meurt moins avancé', match => revealSafeMinesweeperCell(match, match.players.get('P1')), () => {}, 'p1'],
  ['le survivant meurt plus avancé', match => revealSafeMinesweeperCell(match, match.players.get('P1')), (match, p2) => {
    revealSafeMinesweeperCell(match, p2);
    revealSafeMinesweeperCell(match, p2);
  }, 'p2'],
  ['le survivant meurt à égalité parfaite après rattrapage',
    match => revealSafeMinesweeperCell(match, match.players.get('P1')),
    (match, p2) => revealSafeMinesweeperCell(match, p2), null],
  ['le survivant meurt à égalité parfaite dès la première mort', () => {}, () => {}, null],
]) {
  test(`sursis à plateaux égaux : ${label}`, () => {
    const { match, p1, p2 } = startMatch({ format: 'infinite' });
    unlockStart(match);
    prepare(match);
    loseMinesweeper(match, p1);
    assert.equal(match.status, 'playing');
    catchUp(match, p2);
    assert.deepEqual(loseMinesweeper(match, p2).matchEnd, {
      winnerKey: expected ? { p1, p2 }[expected].accountKey : null,
      loserKey: expected ? { p1: p2, p2: p1 }[expected].accountKey : null,
      reason: 'opponent_died',
    });
    assert.equal(match.getMatchEndPayloadFor('P1').myResult, expected === 'p1' ? 'win' : expected ? 'loss' : 'draw');
    assert.equal(match.overtimeTimer, null);
  });
}

for (const [label, event, actor, winner] of [
  ['le joueur tombé déclare forfait', 'forfeit', 'host', 'guest'],
  ['le survivant déclare forfait', 'forfeit', 'guest', 'host'],
  ['le survivant quitte la salle', 'leave_room', 'guest', 'host'],
  ['le joueur tombé quitte la salle', 'leave_room', 'host', 'guest'],
]) {
  test(`sursis : ${label} annule le timer sans seconde fin de match`, async () => {
    const sockets = setupSockets({ overtimeMsOverride: 40, disconnectGraceMs: 10 });
    const { roomId, match, p1, p2 } = await startSocketMatch(sockets, { format: 'infinite' });
    unlockSocketStart(sockets, match);
    loseMinesweeper(match, p1, ({ x, y }) => sockets.host.receive('ms_click', { roomId, x, y }));
    assert.ok(match.overtimeTimer);
    assert.equal(sockets.events('overtime_started').length, 2);

    await sockets[actor].receive(event, { roomId });

    assert.equal(match.status, 'finished');
    assert.equal(match.endReason, 'forfeit');
    assert.equal(match.winnerKey, { host: p1, guest: p2 }[winner].accountKey);
    assert.equal(match.overtimeTimer, null);
    for (const player of [p1, p2]) assert.equal(player.disconnectTimer, null);
    await delay(70);
    assert.equal(match.endReason, 'forfeit');
    assert.equal(sockets.events('match_end').length > 0, true);
    assert.equal(sockets.events('match_end').every(({ payload }) => payload.reason === 'forfeit'), true);
  });
}

test('reconnexion pendant le sursis : grâce annulée, sursis et progression restitués aux deux joueurs', async () => {
  const sockets = setupSockets({ overtimeMsOverride: 5000, disconnectGraceMs: 60 });
  const { roomId, match, p1, p2 } = await startSocketMatch(sockets, { format: 'infinite' });
  unlockSocketStart(sockets, match);
  loseMinesweeper(match, p1, ({ x, y }) => sockets.host.receive('ms_click', { roomId, x, y }));
  const overtime = match.getOvertimePublic();
  const { targetProgressPct, ...survivorOvertime } = overtime;

  sockets.host.disconnect();
  sockets.guest.disconnect();
  assert.equal(p1.disconnectTimer, null);
  assert.ok(p2.disconnectTimer);
  sockets.emissions.length = 0;

  const guestNew = sockets.connect('guest-new', sockets.guest.socket.userAccount);
  const hostNew = sockets.connect('host-new', sockets.host.socket.userAccount);
  await guestNew.receive('join_room', { roomId });
  await hostNew.receive('join_room', { roomId });

  assert.equal(p2.disconnectTimer, null);
  assert.deepEqual(sockets.events('match_start').map(({ target, payload }) => [
    target, payload.overtime, payload.state.progressPct, payload.opponent.progressPct,
  ]), [
    ['guest-new', survivorOvertime, match.getProgressPct(p2), 0],
    ['host-new', overtime, p1.finalProgressPct, match.getProgressPct(p2)],
  ]);
  assert.ok(match.getProgressPct(p2) > 0);
  await delay(100);
  assert.equal(match.status, 'playing');
  assert.deepEqual(match.getOvertimePublic(), overtime);
  assert.ok(match.overtimeTimer);
});

test('la grâce de déconnexion du survivant n’est pas armée si elle dépasserait endsAt', async () => {
  const sockets = setupSockets({ overtimeMsOverride: 30, disconnectGraceMs: 60 });
  const { roomId, match, p1, p2 } = await startSocketMatch(sockets, { format: 'infinite' });
  unlockSocketStart(sockets, match);
  loseMinesweeper(match, p1, ({ x, y }) => sockets.host.receive('ms_click', { roomId, x, y }));
  sockets.guest.disconnect();
  assert.equal(p2.disconnectTimer, null);
  await delay(50);
  assert.equal(match.endReason, 'overtime_expired');
  assert.equal(sockets.events('match_end').length, 1);
});

test('la revanche après un sursis expiré remet tout à zéro (état, scores, sursis, timers, plateaux)', async () => {
  const sockets = setupSockets({ overtimeMsOverride: 20 });
  const { roomId, match, p1, p2 } = await startSocketMatch(sockets, { format: 'infinite' });
  unlockSocketStart(sockets, match);
  clearBoard(match, p1);
  const previousSeed = match.masterSeed;
  loseMinesweeper(match, p1, ({ x, y }) => sockets.host.receive('ms_click', { roomId, x, y }));
  await delay(40);
  assert.equal(match.endReason, 'overtime_expired');
  sockets.emissions.length = 0;

  sockets.host.receive('rematch', { roomId });
  sockets.guest.receive('rematch', { roomId });

  assert.equal(match.status, 'playing');
  assert.notEqual(match.masterSeed, previousSeed);
  assert.deepEqual([...match.sharedBoards.keys()], [0]);
  assert.deepEqual([match.winnerKey, match.loserKey, match.endReason, match.finishedAt, match.overtime], [null, null, null, null, null]);
  assert.equal(match.overtimeTimer, null);
  for (const player of [p1, p2]) {
    assert.deepEqual(
      [player.alive, player.boardIndex, player.boardsCleared, player.finalBoardsCleared, player.finalProgressPct,
        player.rematchWanted, player.disconnectTimer],
      [true, 0, 0, null, null, false, null],
    );
    assert.equal(player.game.hp, 2);
    assert.equal(match.getPlayerState(player.accountKey).progressPct, 0);
  }
  assert.equal(sockets.events('match_start').length, 2);
  await delay(40);
  assert.equal(match.status, 'playing');
  assert.deepEqual(sockets.events('match_end'), []);
});

test('une demande de revanche est annulée si le joueur se déconnecte ou quitte avant l’accord', async () => {
  const sockets = setupSockets();
  const { roomId, match, p1, p2 } = await startSocketMatch(sockets);
  unlockSocketStart(sockets, match);
  await sockets.host.receive('forfeit', { roomId });
  sockets.guest.receive('rematch', { roomId });
  assert.equal(p2.rematchWanted, true);

  sockets.guest.disconnect();
  assert.equal(p2.rematchWanted, false);
  sockets.host.receive('rematch', { roomId });
  assert.equal(match.status, 'finished');
  assert.equal(p1.rematchWanted, true);

  const guestNew = sockets.connect('guest-new', sockets.guest.socket.userAccount);
  await guestNew.receive('join_room', { roomId });
  assert.equal(match.status, 'finished');
  await guestNew.receive('leave_room', { roomId });
  assert.equal(p2.rematchWanted, false);
  assert.equal(p2.socketIds.size, 0);
  sockets.host.receive('rematch', { roomId });
  assert.equal(match.status, 'finished');
  for (const player of [p1, p2]) assert.equal(player.disconnectTimer, null);
});

for (const gameType of ['minesweeper', 'hexcells']) {
  test(`${gameType} versus pose la marque explicite validée sans toucher à l’adversaire ni à la progression`, async () => {
    const sockets = setupSockets();
    const { roomId, match, p1, p2 } = await startSocketMatch(sockets, { gameType });
    unlockSocketStart(sockets, match);
    const isHex = gameType === 'hexcells';
    const target = firstCell(p1, cell => (isHex ? cell.active && !cell.revealed : !cell.isOpen));
    const at = isHex ? { col: target.col, row: target.row } : { x: target.x, y: target.y };
    const current = player => (isHex ? player.game.grid[at.col][at.row] : player.game.grid[at.y][at.x]);
    const markOf = cell => (isHex ? (cell.flagged ? 1 : cell.questioned ? 2 : 0) : cell.flag);
    const flag = mark => sockets.host.receive(isHex ? 'hex_flag' : 'ms_flag', { roomId, ...at, mark });
    const progress = match.getProgressPct(p1);

    for (const mark of [2, 2, 1, 0, 2]) {
      flag(mark);
      assert.equal(markOf(current(p1)), mark);
    }
    sockets.emissions.length = 0;
    for (const mark of [3, -1, '1', null]) flag(mark);
    assert.equal(markOf(current(p1)), 2);
    assert.deepEqual(sockets.events('state_update'), []);
    assert.deepEqual(match[isHex ? 'hexFlag' : 'msFlag'](p1.accountKey, ...Object.values(at), 9),
      { ok: false, ignored: true });

    assert.equal(markOf(current(p2)), 0);
    assert.equal(match.getProgressPct(p1), progress);

    // Sans valeur : le cycle vide, drapeau, « ? ».
    for (const mark of [0, 1, 2]) {
      flag(undefined);
      assert.equal(markOf(current(p1)), mark);
    }

    if (isHex) {
      assert.deepEqual(match.hexReveal(p1.accountKey, at.col, at.row), { ok: false, ignored: true });
      assert.equal(match.getPlayerState(p1.accountKey).view.grid[at.col][at.row].questioned, true);
    }
  });
}

test('rejoindre un Versus depuis une salle coop met à jour la présence de la salle quittée', async () => {
  const { createRoom, addMember } = require('../rooms');
  const sockets = setupSockets();
  const { roomId } = await createLobby(sockets);
  createRoom({ id: 'COOP01', gameType: 'minesweeper', kind: 'coop', game: {} });
  addMember('COOP01', 'partner', { accountKey: 'Partenaire#PART', role: 'P1' });
  addMember('COOP01', 'guest', { accountKey: 'Invité#GUST', role: 'P2' });
  sockets.guest.socket.rooms.add('COOP01');

  await sockets.guest.receive('join_room', { roomId });

  const presence = sockets.emissions.filter(({ event }) => event === 'room_presence');
  assert.deepEqual(presence.map(({ target, payload }) => [target, payload]), [
    ['COOP01', { roomId: 'COOP01', count: 1 }],
  ]);
});

test('une progression adverse différée dont le joueur a disparu n’est pas envoyée et ne lève rien', async () => {
  const sockets = setupSockets();
  const { roomId, match, p2 } = await startSocketMatch(sockets);
  unlockSocketStart(sockets, match);
  const closed = p2.game.grid.flat().filter(cell => !cell.isOpen).slice(0, 2);
  assert.equal(closed.length, 2);
  // Premier envoi immédiat, le second (même signature, dans la fenêtre de 150 ms) est différé.
  for (const { x, y } of closed) sockets.guest.receive('ms_flag', { roomId, x, y, mark: 1 });
  const progressCount = () => sockets.events('opponent_progress').filter(({ target }) => target === 'host').length;
  assert.equal(progressCount(), 1);

  match.players.delete(p2.accountKey);
  await delay(200);
  assert.equal(progressCount(), 1);
  match.players.set(p2.accountKey, p2);
});
