'use strict';
// Versus chez le client : une réplique construite SEULEMENT depuis le format compact (jamais de graine, jamais de
// génération) suit le serveur à l'identique, action par action, avec les mêmes règles (engine/versusPlayer.js).

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { VersusMatch } = require('../versus/match');
const versusPlayer = require('../engine/versusPlayer');
const { packMs, unpackMs, packHex, unpackHex } = require('../engine/boardWire');
const { createRng, randInt } = require('../rng');

const wire = value => JSON.parse(JSON.stringify(value));
// Nombre de parties par combinaison : REPLICA_RUNS=n pour fouiller davantage.
const RUNS = Number(process.env.REPLICA_RUNS) || 4;

// Plateau tel que le client le reçoit (versus:board).
function received(gameType, config, blueprint) {
  if (gameType === 'minesweeper') return unpackMs(wire(packMs(blueprint)));
  return { ...unpackHex(wire(packHex(blueprint))), settings: config.hexSettings };
}

function createServer(config, seed) {
  const match = new VersusMatch({ roomId: 'R', hostKey: 'a', config, masterSeed: seed, runTask: null });
  match.addPlayer({ accountKey: 'a', pseudo: 'a', tag: '1111' });
  match.addPlayer({ accountKey: 'b', pseudo: 'b', tag: '2222' });
  match.start('a');
  for (const key of ['a', 'b']) {
    const { startCell } = match.players.get(key);
    if (match.config.style === 'flash') match.markFlashReady(key);
    else if (match.gameType === 'minesweeper') match.msClick(key, startCell.x, startCell.y);
    else match.hexReveal(key, startCell.col, startCell.row);
  }
  return match;
}

// Ce que le serveur fait d'une action du protocole.
function onServer(match, { k, x, y, mark }) {
  if (match.gameType === 'minesweeper') {
    if (k === 'o') return match.msClick('a', x, y);
    if (k === 'f') return match.msFlag('a', x, y, mark);
    return match.msScan('a', x, y);
  }
  if (k === 'o') return match.hexReveal('a', x, y);
  if (k === 'f') return match.hexFlag('a', x, y, mark);
  return match.hexHint('a');
}

function randomAction(player, gameType, rng) {
  const ms = gameType === 'minesweeper';
  const cells = player.game.grid.flat().filter(c => (ms ? !c.isOpen : c.active && !c.revealed));
  if (!cells.length) return null;
  const safe = cells.filter(c => !c.isMine);
  const cell = rng() < 0.9 && safe.length ? safe[randInt(safe.length, rng)] : cells[randInt(cells.length, rng)];
  const marked = cell.flag === 1 || cell.flagged || cell.questioned;
  const roll = rng();
  const tool = ms ? 's' : 'h';
  const k = roll < 0.12 || (marked && roll >= 0.16) ? 'f' : roll < 0.16 ? tool : 'o';
  const mark = k === 'f' && marked && roll >= 0.16 ? 0 : randInt(3, rng);
  return { k, x: ms ? cell.x : cell.col, y: ms ? cell.y : cell.row, mark };
}

const COMBOS = [];
for (const gameType of ['minesweeper', 'hexcells']) {
  for (const style of ['full', 'flash']) {
    for (const format of ['rounds', 'infinite']) {
      for (const difficulty of ['easy', 'medium', 'hard', 'hardcore']) {
        if (gameType !== 'hexcells' || difficulty !== 'hardcore') COMBOS.push({ gameType, style, format, difficulty });
      }
    }
  }
}

test('la réplique construite depuis boardWire suit getPlayerState après chaque action (tous styles)', (t) => {
  const stats = { actions: 0, boards: 0, deaths: 0, hints: 0, hearts: 0, longRuns: 0, failures: 0 };
  for (const { gameType, style, format, difficulty } of COMBOS) {
    for (let run = 0; run < RUNS; run += 1) {
      const seed = `replica:${gameType}:${style}:${format}:${difficulty}:${run}`;
      const rng = createRng(seed);
      const config = { gameType, style, format, rounds: 4, minesweeperConfig: { difficulty, hp: 10 },
        hexSettings: { preset: difficulty, mistakesAllowed: 8 },
        infiniteOptions: { restoreTool: true, restoreHeart: true, heartEvery: 3 } };
      let server;
      try { server = createServer(config, seed); } catch { stats.failures += 1; continue; } // génération Flash
      const sanitized = server.config;
      const own = server.players.get('a');
      const hasBoard = index => format === 'infinite' || index < sanitized.rounds;
      const nextBoard = index => (hasBoard(index) ? received(gameType, sanitized, server.getOrCreateBoard(index)) : null);
      const replica = { boardIndex: 0, boardsCleared: 0, alive: true, game: null };
      versusPlayer.restore(replica, wire(versusPlayer.snapshot(own)), sanitized);
      let next;
      try { next = nextBoard(1); } catch { stats.failures += 1; server.cleanup(); continue; }

      const same = (context) => {
        const { startSync, ...expected } = wire(server.getPlayerState('a'));
        const { startSync: ignored, ...actual } = wire(versusPlayer.view(replica, sanitized));
        assert.deepEqual(actual, expected, context);
        assert.deepEqual(versusPlayer.summary(replica), versusPlayer.summary(own), context);
      };
      same(`${seed} au go`);
      const cleared = replica.boardsCleared;
      let step = 0;
      for (; step < 4000 && server.status === 'playing' && own.alive; step += 1) {
        const action = randomAction(replica, gameType, rng);
        if (!action) break;
        const before = own.boardIndex;
        let expected;
        try { expected = onServer(server, action); } catch { stats.failures += 1; break; }
        const result = versusPlayer.act(replica, action);
        assert.equal(Boolean(result.ok), Boolean(expected.ok), `${seed} étape ${step} ${JSON.stringify(action)}`);
        assert.deepEqual(result.lastHint, expected.lastHint);
        if (action.k === 'h' && result.ok) stats.hints += 1;
        stats.actions += 1;
        if (result.died) { stats.deaths += 1; break; }
        if (server.status !== 'playing') break;
        if (result.cleared) {
          assert.equal(own.boardIndex, before + 1, 'le serveur a chargé le plateau suivant');
          assert.ok(next, 'le plateau suivant est arrivé');
          const { rewards } = versusPlayer.advance(replica, next, sanitized);
          if (rewards?.heartRestored || rewards?.heart) stats.hearts += 1;
          assert.deepEqual(rewards, expected.rewards);
          stats.boards += 1;
          if (replica.boardIndex > 6) break;
          try { next = nextBoard(replica.boardIndex + 1); } catch { stats.failures += 1; break; }
        }
        same(`${seed} étape ${step}`);
      }
      if (format === 'infinite' && replica.boardsCleared - cleared >= 4) stats.longRuns += 1;
      server.cleanup();
    }
  }
  t.diagnostic(JSON.stringify(stats));
  console.log(`MESURE réplique : ${JSON.stringify(stats)}`);
  assert.ok(stats.actions >= 20000, `actions : ${stats.actions}`);
  assert.ok(stats.boards > 150, `changements de plateau : ${stats.boards}`);
  assert.ok(stats.longRuns > 0 && stats.hearts > 0, 'Infini : au moins 4 plateaux et un cœur rendu');
  assert.ok(stats.failures < 10, `échecs de génération : ${stats.failures}`);
});
