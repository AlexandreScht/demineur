import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MOBILE_CELL, PC_MIN_CELL, boardMaxWidth, gridHeight, mineBoardStyle } from '../src/utils/boardFit.ts';

// Plateau Démineur : sur PC les cases rétrécissent (comme avant Astra) pour que le plateau tienne dans la zone
// libre ; sur mobile elles restent fixes à 30 px et le plateau défile. Présentation seule.

test('largeur maximale : cases de 40 px, écart de 4 px, marge interne de 40 px', () => {
  assert.equal(boardMaxWidth(10), 476);
  assert.equal(boardMaxWidth(35), 1576);
  assert.equal(boardMaxWidth(0), 340); // avant l'arrivée de la grille
});

test('variables lues par le CSS : largeur, colonnes, lignes, plancher des cases', () => {
  const style = mineBoardStyle(30, 16);
  assert.equal(style['--board-w'], `${boardMaxWidth(30)}px`);
  assert.equal(style['--cols'], 30);
  assert.equal(style['--rows'], 16);
  assert.equal(style['--cell-min'], `${PC_MIN_CELL}px`);
  assert.equal(style.touchAction, 'pan-x pan-y');
});

test('grille vide : 1 × 1 pour que la largeur reste celle du plateau de chargement', () => {
  const style = mineBoardStyle(0, 0);
  assert.equal(style['--cols'], 1);
  assert.equal(style['--rows'], 1);
  assert.equal(style['--board-w'], '340px');
});

test('le plancher des cases est bien sous les 28 px d’Astra', () => {
  assert.ok(PC_MIN_CELL < 28);
  assert.equal(MOBILE_CELL, 30);
});

test('hauteur de grille mobile : cases fixes de 30 px, écart de 2 px, quelle que soit la largeur', () => {
  assert.equal(gridHeight(344, 30, 16, true), 16 * 30 + 15 * 2);
  assert.equal(gridHeight(1000, 30, 16, true), 16 * 30 + 15 * 2);
});

test('hauteur de grille PC : pistes 1fr, comme avant Astra (case carrée de largeur de piste)', () => {
  // 10 × 10 à 40 px max : clientWidth 474 = 476 - 2 de bordure ; case 39,8 px, écart 4 px.
  assert.ok(Math.abs(gridHeight(474, 10, 10, false) - 434) < 1e-9);
  // 35 × 20 sur 933 px de plateau : case de 21,57 px (plus petite que les 28 px d'Astra).
  const h = gridHeight(931, 35, 20, false);
  assert.ok(Math.abs(h - (20 * ((931 - 40 - 34 * 4) / 35) + 19 * 4)) < 1e-9);
  assert.ok(h < 20 * 28 + 19 * 4);
});

test('hauteur de grille PC : plancher à PC_MIN_CELL, le plateau défile en deçà', () => {
  assert.equal(gridHeight(300, 35, 20, false), 20 * PC_MIN_CELL + 19 * 4);
});

test('couleurs des cases du Démineur : celles d’avant Astra', () => {
  const grid = readFileSync(new URL('../src/components/Grid.tsx', import.meta.url), 'utf8');
  assert.ok(grid.includes('"bg-slate-700/80 hover:bg-slate-600/80 border-slate-500/40 '), 'case fermée');
  assert.ok(grid.includes('"bg-slate-800/70 border-slate-600/60 '), 'case ouverte');
  assert.ok(grid.includes('text-xs md:text-sm font-bold ${colors[cell.neighborCount ?? 0]}'), 'chiffres');
  assert.ok(!grid.includes('bg-(--tile)'), 'les variables --tile d’Astra ne servent plus au Démineur');
});
