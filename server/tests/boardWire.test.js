'use strict';
// Format compact d'un plateau (Versus chez le client) : aller-retour fidèle sur les vrais générateurs, aucune
// graine, réception validée.

const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const { VersusMatch } = require('../versus/match');
const { packMs, unpackMs, packHex, unpackHex, packCounters, applyCounters } = require('../engine/boardWire');
const MinesweeperGame = require('../gameLogic');
const { HexcellsGame } = require('../hexGameLogic');
const { toGridView } = require('../views');
const { createRng, randInt } = require('../rng');

const matches = [];
afterEach(() => { for (const match of matches.splice(0)) match.cleanup(); });

function versus(config, seed) {
  const match = new VersusMatch({ roomId: 'W', hostKey: 'a', config, masterSeed: seed, runTask: null });
  matches.push(match);
  return match;
}

// Tout ce qu'un joueur ou le moteur lit d'une case (le nombre d'une mine n'est jamais lu).
const msCells = grid => grid.flat().map(c => [c.x, c.y, c.isMine, c.isOpen, c.flag, c.scanned,
  c.isMine ? null : c.neighborCount, c.lyingNumbers ?? null, Boolean(c.given)]);
const hexCells = grid => grid.flat().map(c => [c.col, c.row, c.active, c.isMine, c.revealed, c.flagged, c.questioned,
  c.autoFlagged, c.isGiven, c.isDistant, c.isDistant ? c.distantMines : 0,
  c.active && !c.isMine ? c.adjacentMines : null, c.active && !c.isMine ? c.adjacentConsecutive : null]);

const wire = value => JSON.parse(JSON.stringify(value));
const sizes = new Map();
function measure(key, packed) {
  const raw = JSON.stringify(packed);
  assert.doesNotMatch(raw, /seed/i, 'aucune graine dans le format compact');
  const best = sizes.get(key) ?? [0, 0];
  sizes.set(key, [Math.max(best[0], raw.length), Math.max(best[1], zlib.deflateRawSync(raw).length)]);
}

// Marques, ouvertures et scans posés au hasard pour que le format porte tous les états.
function scatter(grid, gameType, rng) {
  for (const cell of grid.flat()) {
    const roll = randInt(12, rng);
    if (gameType === 'minesweeper') {
      if (roll === 0) cell.flag = 1;
      else if (roll === 1) cell.flag = 2;
      else if (roll === 2) cell.isOpen = true;
      else if (roll === 3) cell.scanned = cell.isMine ? 'mine' : 'safe';
    } else if (cell.active) {
      if (roll === 0) cell.flagged = true;
      else if (roll === 1) cell.questioned = true;
      else if (roll === 2) cell.revealed = true;
      else if (roll === 3 && cell.isMine) cell.revealed = cell.flagged = cell.autoFlagged = true;
    }
  }
}

const BOARDS = [
  ...['easy', 'medium', 'hard', 'hardcore'].map(difficulty => ['minesweeper', difficulty]),
  ...['easy', 'medium', 'hard'].map(difficulty => ['hexcells', difficulty]),
];

test('aller-retour identique : Démineur et Hexcells × Full/Flash × toutes difficultés, Infini compris', () => {
  let boards = 0, lying = 0;
  for (const [gameType, difficulty] of BOARDS) {
    for (const style of ['full', 'flash']) {
      for (const format of ['rounds', 'infinite']) {
        const match = versus({ gameType, style, format, rounds: 3, minesweeperConfig: { difficulty, lyingChance: 40 },
          hexSettings: { preset: difficulty } }, `wire:${gameType}:${difficulty}:${style}:${format}`);
        const rng = createRng(`scatter:${gameType}:${difficulty}:${style}:${format}`);
        for (const index of [0, 1]) {
          let blueprint;
          try { blueprint = match.getOrCreateBoard(index); } catch { continue; } // échec de génération Flash
          // Tailles mesurées sur le plateau tel qu'il est envoyé ; l'aller-retour, lui, porte tous les états.
          measure(`${gameType === 'minesweeper' ? 'ms' : 'hex'} ${difficulty}`,
            gameType === 'minesweeper' ? packMs(blueprint) : packHex(blueprint));
          const board = structuredClone(blueprint);
          scatter(board.grid, gameType, rng);
          boards += 1;
          if (gameType === 'minesweeper') {
            const packed = packMs(board);
            assert.doesNotMatch(JSON.stringify(packed), /seed/i);
            const back = unpackMs(wire(packed));
            assert.deepEqual([back.rows, back.cols, back.minesCount], [board.rows, board.cols, board.minesCount]);
            assert.deepEqual(msCells(back.grid), msCells(board.grid));
            assert.deepEqual(toGridView(back.grid, { reveal: true }), toGridView(board.grid, { reveal: true }));
            lying += back.grid.flat().filter(c => c.lyingNumbers).length;
          } else {
            const packed = packHex(board);
            assert.doesNotMatch(JSON.stringify(packed), /seed/i);
            const back = unpackHex(wire(packed));
            assert.deepEqual([back.orient, back.rows, back.cols, back.totalMines],
              [board.orient, board.rows, board.cols, board.totalMines]);
            assert.deepEqual(hexCells(back.grid), hexCells(board.grid));
          }
        }
      }
    }
  }
  assert.ok(boards >= 50, `plateaux couverts : ${boards}`);
  assert.ok(lying > 0, 'des nombres menteurs sont passés');
  for (const [key, [raw, deflated]] of sizes) console.log(`MESURE wire ${key} : ${raw} o, ${deflated} o compressés (max)`);
  assert.ok([...sizes.values()].every(([raw, deflated]) => raw <= 2000 && deflated <= 700));
});

test('un nombre menteur et une case offerte reviennent tels quels', () => {
  const game = new MinesweeperGame(5, 5, 3);
  game.initializeEmptyGrid();
  game.grid[0][0].isMine = game.grid[4][4].isMine = game.grid[2][2].isMine = true;
  game.calculateNumbers();
  game.grid[0][1].lyingNumbers = [1, 3];
  Object.assign(game.grid[3][0], { given: true, isOpen: true });
  const back = unpackMs(wire(packMs(game)));
  assert.deepEqual(msCells(back.grid), msCells(game.grid));
});

test('compteurs : les récompenses suivantes tombent au même plateau après reconstruction', () => {
  const make = () => new MinesweeperGame(8, 8, 9, 'infinite', 3, 'medium', 0, false, 0,
    { infiniteOptions: { restoreTool: true, restoreHeart: true, heartEvery: 3 } });
  const server = make();
  const client = make();
  server.hp = 1;
  server.scansAvailable = 0;
  server.minesCount = 11;
  // Au moins 4 plateaux : un boardsCleared oublié rend le cœur au mauvais plateau.
  for (let board = 0; board < 7; board += 1) {
    applyCounters(client, wire(packCounters(server)));
    assert.equal(client.boardsCleared, server.boardsCleared);
    assert.equal(client.minesCount, 11);
    assert.deepEqual(client.applyBoardRewards(), server.applyBoardRewards(), `plateau ${board + 1}`);
  }

  const hex = new HexcellsGame({ mode: 'infinite', preset: 'easy' });
  Object.assign(hex, { mistakes: 2, hintsLeft: 1, boardsCleared: 5, minesLeft: 9, totalMines: 12, level: 3,
    state: 'playing', score: 4, streak: 2, isGenerated: true });
  const copy = new HexcellsGame({ mode: 'infinite', preset: 'easy' });
  applyCounters(copy, wire(packCounters(hex)));
  assert.deepEqual(packCounters(copy), packCounters(hex));
});

test('réception : dimensions, longueurs et bornes refusées', () => {
  const match = versus({ gameType: 'minesweeper', minesweeperConfig: { difficulty: 'easy' } }, 'refus');
  const ms = wire(packMs(match.getOrCreateBoard(0)));
  assert.doesNotThrow(() => unpackMs(ms));
  for (const bad of [
    null, { ...ms, rows: 0 }, { ...ms, rows: 1e6 }, { ...ms, cols: 9.5 }, { ...ms, rows: 11 },
    { ...ms, minesCount: -1 }, { ...ms, mines: 'AA==' }, { ...ms, mines: '***' }, { ...ms, cells: ms.cells.slice(1) },
    { ...ms, cells: `${ms.cells.slice(1)}z` }, { ...ms, cells: `3${ms.cells.slice(1)}` }, { ...ms, given: [100] },
    { ...ms, given: 'x' }, { ...ms, lying: [[0, 9, 1]] }, { ...ms, lying: [[0, 1]] },
  ]) assert.throws(() => unpackMs(bad), undefined, JSON.stringify(bad)?.slice(0, 80));

  const hexMatch = versus({ gameType: 'hexcells', hexSettings: { preset: 'easy' } }, 'refus-hex');
  const hex = wire(packHex(hexMatch.getOrCreateBoard(0)));
  assert.doesNotThrow(() => unpackHex(hex));
  for (const bad of [
    null, { ...hex, orient: 'round' }, { ...hex, cols: 0 }, { ...hex, totalMines: 1e6 }, { ...hex, active: 'AA==' },
    { ...hex, mines: undefined }, { ...hex, cells: `${hex.cells}0` }, { ...hex, cells: `@${hex.cells.slice(1)}` },
  ]) assert.throws(() => unpackHex(bad), undefined, JSON.stringify(bad)?.slice(0, 80));

  const game = new MinesweeperGame(5, 5, 3);
  for (const bad of [{ hp: -1 }, { boardsCleared: 1.5 }, { isGenerated: 'oui' }]) {
    assert.throws(() => applyCounters(game, bad), undefined, JSON.stringify(bad));
  }
});
