import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LocalRoom } from '../src/engine/localRoom.ts';
import { LocalStore, recover, newGame, append } from '../src/engine/localStore.ts';
import { stateHash } from '../src/engine/engine/stateHash.js';
import { createGame } from '../src/engine/engine/msJournal.js';

const config = { difficulty: 'easy', hp: 3, mode: 'classic' };
const click = { type: 'click_cell', x: 4, y: 4 };

test('Worker absent, repli immédiat, journal explicite et reprise localStorage', async () => {
  const events = [];
  const room = new LocalRoom(newGame(config, 'tab'), (n) => events.push(n));
  await room.play(click);
  assert.deepEqual(events, ['board_generating', 'board_fallback', 'update_mines', 'update_grid']);
  assert.ok(room.game.grid[4][4].isOpen);
  const { x, y } = room.game.grid.flat().find((c) => c.isMine);
  for (let i = 0; i < 3; i++) await room.play({ type: 'flag_cell', x, y });
  assert.deepEqual(
    room.data.log.slice(1).map((a) => a.m),
    [1, 2, 0],
  );
  await room.play({ type: 'scan_cell', x, y });
  await room.play({ type: 'click_cell', x, y });
  let raw;
  const store = new LocalStore('a#b', {
    setItem(k, v) {
      raw = v;
    },
    getItem() {
      return raw;
    },
  });
  store.save(room.data, room.game);
  assert.equal(store.key, 'deminor:local:v1:a#b');
  assert.equal(stateHash(await recover(store.read())), stateHash(room.game));
  const incompatible = { ...store.read(), engine: 'old', hash: 0 };
  await assert.rejects(recover(incompatible));
  // Coop d'un client d'avant : son empreinte est celle de l'écran, pas du journal (arrêté au transfert).
  assert.equal(stateHash(await recover({ ...incompatible, coop: true })), stateHash(room.game));
  for (let i = 0; i < 5000; i++) append(room.data, room.game, { k: 'f', x, y, m: 0 });
  assert.ok(room.data.log.length < 10);
  assert.equal(stateHash(await recover(room.data)), stateHash(room.game));
});

test('la génération spéculative est réutilisée uniquement pour la même case', async () => {
  for (const x of [3, 4]) {
    const room = new LocalRoom(newGame(config, 'tab'), () => {});
    let count = 0;
    room.generate = async (_, { start }) => {
      count++;
      const g = createGame(config);
      const meta = g.generateNoGuess(start.x, start.y, { seed: 1 });
      return { grid: g.grid, minesCount: g.minesCount, meta };
    };
    room.speculate(x, 4);
    await room.play(click);
    assert.equal(count, x === 4 ? 1 : 2);
    assert.equal(stateHash(await recover(room.data)), stateHash(room.game));
  }
});

test('Worker bloqué : expiration à 5 s et repli jouable', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const original = globalThis.Worker;
  let terminated = false;
  globalThis.Worker = class {
    postMessage() {}
    terminate() {
      terminated = true;
    }
  };
  t.after(() => {
    globalThis.Worker = original;
  });
  const events = [];
  const room = new LocalRoom(newGame(config, 'tab'), (n) => events.push(n));
  const pending = room.play(click);
  t.mock.timers.tick(4999);
  assert.equal(terminated, false);
  t.mock.timers.tick(1);
  await pending;
  assert.ok(terminated);
  assert.ok(events.includes('board_fallback'));
  assert.ok(room.game.grid[4][4].isOpen);
});

test('victoire classique, restart avec configuration et rejeu', async () => {
  const events = [];
  const room = new LocalRoom(
    newGame(
      {
        ...config,
        difficulty: 'custom',
        rows: 12,
        cols: 13,
        mines: 20,
        allowLying: true,
        lyingChance: 25,
        scansAvailable: 4,
      },
      'tab',
    ),
    (n) => events.push(n),
  );
  await room.play(click);
  for (const cell of room.game.grid.flat()) {
    if (!cell.isMine && !cell.isOpen) await room.play({ type: 'click_cell', x: cell.x, y: cell.y });
  }
  assert.equal(events.at(-1), 'game_win');
  assert.equal(stateHash(await recover(room.data)), stateHash(room.game));
  room.restart();
  assert.equal(room.game.scansAvailable, 4);
  assert.equal(room.game.isGenerated, false);
  assert.equal(stateHash(await recover(room.data)), stateHash(room.game));
});

test('Infini : marque et scan refusés pendant le chargement du niveau suivant, rejeu identique', async () => {
  const infinite = { ...config, mode: 'infinite' };
  const room = new LocalRoom(newGame(infinite, 'tab'), () => {});
  let release;
  room.generate = async (_, { start, lastRow }) => {
    const g = createGame(infinite);
    if (start) {
      const meta = g.generateNoGuess(start.x, start.y, { seed: 1 });
      return { grid: g.grid, minesCount: g.minesCount, meta };
    }
    await new Promise((r) => (release = r));
    const meta = g.initializeNextLevel(lastRow, { seed: 2 });
    return { grid: g.grid, minesCount: g.minesCount, meta };
  };
  await room.play(click);
  const mine = room.game.grid.flat().find((c) => c.isMine);
  let winning;
  for (const c of room.game.grid.flat()) {
    if (c.isMine || c.isOpen) continue;
    winning = room.play({ type: 'click_cell', x: c.x, y: c.y });
    if (room.game.pending) break;
    await winning;
  }
  assert.ok(room.game.pending);
  const scans = room.game.scansAvailable;
  await room.play({ type: 'scan_cell', x: mine.x, y: mine.y });
  await room.play({ type: 'flag_cell', x: mine.x, y: mine.y });
  assert.equal(room.game.scansAvailable, scans);
  release();
  await winning;
  assert.equal(room.game.level, 2);
  assert.equal(stateHash(await recover(room.data)), stateHash(room.game));
});
