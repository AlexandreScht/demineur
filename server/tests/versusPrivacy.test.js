'use strict';
// Confidentialité du Versus (plan 6.6) : TOUTES les trames reçues par les deux joueurs, clients locaux et anciens,
// sont contrôlées au moment de leur envoi.

const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { setImmediate: tick } = require('node:timers/promises');
const { VersusMatch } = require('../versus/match');
const { engineVersion } = require('../engine/version');
const { registerVersusHandlers } = require('../handlers/versus');
const { rooms } = require('../rooms');
const { createFakeNetwork } = require('./helpers/fakeNetwork');

afterEach(() => {
  for (const { versus } of rooms.values()) versus?.cleanup();
  rooms.clear();
});

const SEED = 'graine-secrete-4217';
const MS_CONFIG = { difficulty: 'custom', rows: 8, cols: 8, mines: 9, hp: 3, scansAvailable: 2, noGuess: false };
const HEX_SETTINGS = {
  cols: 6, rows: 5, orientation: 'pointy', noGuess: false,
  holeDensity: 0, mineDensity: 0.15, hintsCount: 2, mistakesAllowed: 3,
};
const runInProcess = async (type, payload) => structuredClone(VersusMatch.generateBlueprint(structuredClone(payload)));
const PLAYERS = { host: 'Alice#1111', guest: 'Bob#1111' };
// Résumé de l'adversaire (getPlayerProgress) : rien d'autre ne doit y entrer.
const OPPONENT_KEYS = new Set(['pseudo', 'tag', 'boardIndex', 'boardsCleared', 'totalRounds', 'progressPct', 'hp',
  'maxHp', 'alive', 'connected']);

// Visite chaque couple clé/valeur d'une trame.
function walk(value, visit) {
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    visit(key, child);
    walk(child, visit);
  }
}

async function record({ overrides, guestLocal, runTask }) {
  const network = createFakeNetwork();
  const ctx = {
    masterSeed: SEED, runTask, accKey: (pseudo, tag) => `${pseudo}#${tag}`,
    db: { update: () => ({ set: () => ({ where: async () => {} }) }) },
  };
  const frames = [];
  let match = null;
  const sockets = {};
  const owner = new Map(); // id de socket -> compte
  const note = (id, event, payload) => {
    const key = owner.get(id);
    if (!key) return;
    frames.push({
      key, event, payload: payload === undefined ? undefined : JSON.parse(JSON.stringify(payload)),
      boardIndex: match?.players.get(key)?.boardIndex ?? 0, go: Boolean(match?.startSyncDone),
    });
  };
  const to = network.io.to;
  network.io.to = (target) => {
    const channel = to(target);
    return { emit: (event, payload) => {
      for (const name of [target].flat()) for (const id of network.rooms.get(name) ?? []) note(id, event, payload);
      channel.emit(event, payload);
    } };
  };
  const connect = (id, pseudo, local) => {
    const socket = network.connect(id, {
      deltas: true, account: { pseudo, tag: '1111' }, handlers: [(io, s) => registerVersusHandlers(io, s, ctx)],
    });
    if (local) socket.handshake.auth.board = engineVersion();
    owner.set(id, `${pseudo}#1111`);
    const emit = socket.emit;
    socket.emit = (event, payload) => { note(id, event, payload); emit(event, payload); };
    return socket;
  };
  sockets.host = connect('host', 'Alice', true);
  sockets.guest = connect('guest', 'Bob', guestLocal);
  await sockets.host.receive('versus:create_room', {
    rounds: 3, minesweeperConfig: MS_CONFIG, hexSettings: HEX_SETTINGS,
    infiniteOptions: { restoreTool: true, restoreHeart: true, heartEvery: 3 }, ...overrides,
  });
  const roomId = frames.find(f => f.event === 'versus:lobby_state').payload.roomId;
  await sockets.guest.receive('versus:join_room', { roomId });
  match = rooms.get(roomId).versus;
  sockets.host.receive('versus:start', { roomId });
  await tick();

  const hex = match.gameType === 'hexcells';
  for (const side of ['host', 'guest']) {
    const { startCell } = match.players.get(PLAYERS[side]);
    if (match.config.style === 'flash') sockets[side].receive('versus:start_ready', { roomId });
    else sockets[side].receive(hex ? 'versus:hex_reveal' : 'versus:ms_click', { roomId, ...startCell });
  }
  await tick();

  const sent = { host: 0, guest: 0 };
  const local = { host: true, guest: guestLocal };
  function play(side) {
    const player = match.players.get(PLAYERS[side]);
    const cell = player.game.grid.flat().find(c => (hex
      ? c.active && !c.revealed && !c.isMine && !c.flagged : !c.isOpen && !c.isMine && c.flag !== 1));
    if (!cell) return;
    const [x, y] = hex ? [cell.col, cell.row] : [cell.x, cell.y];
    if (local[side]) {
      const action = { n: ++sent[side], b: player.boardIndex, k: 'o', x, y };
      sockets[side].receive('versus:play', { roomId, m: match.matchNo, actions: [action] }, () => {});
    } else {
      sockets[side].receive(hex ? 'versus:hex_reveal' : 'versus:ms_click',
        hex ? { roomId, col: x, row: y } : { roomId, x, y });
    }
  }
  // Deux plateaux passés par l'hôte, un par l'invité, avec une resynchronisation et une reprise en route.
  const playUntil = async (side, board) => {
    for (let i = 0; i < 300 && match.status === 'playing' && match.players.get(PLAYERS[side]).boardIndex < board; i += 1) {
      play(side);
      await tick();
    }
  };
  await playUntil('host', 1);
  await sockets.host.receive('versus:join_room', { roomId });
  sockets.host.receive('versus:resync', { roomId });
  sockets.guest.receive('versus:resync', { roomId });
  await playUntil('guest', 1);
  await playUntil('host', 2);
  assert.ok(match.players.get(PLAYERS.host).boardIndex >= 2, 'l’hôte a avancé');
  assert.ok(match.players.get(PLAYERS.guest).boardIndex >= 1, 'l’invité a avancé');
  return { frames, match };
}

for (const [label, overrides] of [
  ['Démineur Full Manches', {}],
  ['Démineur Flash Infini', { style: 'flash', format: 'infinite' }],
  ['Démineur Full Infini', { format: 'infinite' }],
  ['Hexcells Full Manches', { gameType: 'hexcells' }],
  ['Hexcells Flash Infini', { gameType: 'hexcells', style: 'flash', format: 'infinite' }],
]) {
  for (const guestLocal of [false, true]) {
    for (const [prefetch, runTask] of [['préchargé', runInProcess], ['sans préchargement', null]]) {
      test(`${label}, invité ${guestLocal ? 'local' : 'ancien'}, ${prefetch} : rien de caché ne fuit`, async () => {
        const { frames, match } = await record({ overrides, guestLocal, runTask });

        for (const { key, event, payload, boardIndex, go } of frames) {
          const json = JSON.stringify(payload) ?? '';
          assert.ok(!json.includes(SEED), `${event} : la graine`);
          walk(payload, (name) => assert.doesNotMatch(name, /seed/i, `${event} : clé ${name}`));

          if (!go) {
            assert.ok(!json.includes('"wire"') && event !== 'versus:board', `${event} avant le go : un plateau`);
            assert.ok(!json.includes('"isMine":true'), `${event} avant le go : une mine`);
            if (match.config.style === 'flash') {
              assert.doesNotMatch(json, /"(isOpen|revealed)":true|"(neighborCount|adjacentMines|lineHints)":[^n]/,
                `${event} avant le go : grille Flash visible`);
            }
          }

          // Jamais au-delà du plateau suivant, ni au-delà de la dernière manche.
          const boards = [];
          walk(payload, (name, value) => {
            if (name === 'local' && value) boards.push(value.b, ...(value.next ? [value.next.b] : []));
          });
          if (event === 'versus:board') boards.push(payload.b);
          for (const b of boards) {
            assert.ok(b <= boardIndex + 1 && match.hasBoard(b), `${event} : plateau ${b} pour un joueur au ${boardIndex}`);
          }

          // De l'adversaire : sa progression, rien de son plateau ni de sa case de départ.
          walk(payload, (name, value) => {
            if (name !== 'opponent' || !value) return;
            for (const field of Object.keys(value)) assert.ok(OPPONENT_KEYS.has(field), `${event} : opponent.${field}`);
          });

          // Un client ancien ne reçoit jamais de plateau au format compact.
          if (key === PLAYERS.guest && !guestLocal) assert.ok(!json.includes('"wire"'), `${event} : ancien client`);
        }

        // Progression et numéro de plateau adverses : dès le lancement, puis à chaque changement de plateau.
        for (const key of Object.values(PLAYERS)) {
          const seen = frames.filter(f => f.key === key && f.payload?.opponent)
            .map(f => ({ event: f.event, ...f.payload.opponent }));
          assert.equal(seen[0]?.event, 'versus:match_start', `${key} : dès le lancement`);
          assert.ok(seen.every(o => Number.isInteger(o.boardIndex) && Number.isFinite(o.progressPct)), key);
          const reached = Math.max(...seen.map(o => o.boardIndex));
          assert.ok(reached >= (key === PLAYERS.host ? 1 : 2), `${key} : plateau adverse annoncé ${reached}`);
        }
      });
    }
  }
}
