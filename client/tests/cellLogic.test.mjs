import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lockOf, leftClickAction, sameCell } from '../src/utils/cellLogic.ts';

test('sans verrou, aucune case n’est verrouillée', () => {
  assert.equal(lockOf({}, 3, 4), undefined);
  assert.equal(lockOf({ lockToCell: null, lockReady: true }, 3, 4), undefined);
});

test('verrou Versus : cible tant que le joueur n’est pas prêt, puis prête ; les autres cases sont hors cible', () => {
  const lock = { x: 2, y: 5 };
  assert.equal(lockOf({ lockToCell: lock, lockReady: false }, 2, 5), 'target');
  assert.equal(lockOf({ lockToCell: lock }, 2, 5), 'target');
  assert.equal(lockOf({ lockToCell: lock, lockReady: true }, 2, 5), 'ready');
  assert.equal(lockOf({ lockToCell: lock, lockReady: true }, 5, 2), 'out');
  assert.equal(lockOf({ lockToCell: lock, lockReady: false }, 0, 0), 'out');
});

const plain = { isScanning: false, isMobile: false, mobileFlagMode: false };

test('clic gauche : ouvrir par défaut', () => {
  assert.equal(leftClickAction(undefined, plain), 'reveal');
  assert.equal(leftClickAction(undefined, { ...plain, mobileFlagMode: true }), 'reveal'); // hors mobile, le mode drapeau ne compte pas
  assert.equal(leftClickAction(undefined, { ...plain, isMobile: true }), 'reveal');
});

test('clic gauche : le mode drapeau ne vaut que sur mobile, et le scan l’emporte', () => {
  assert.equal(leftClickAction(undefined, { ...plain, isMobile: true, mobileFlagMode: true }), 'flag');
  assert.equal(leftClickAction(undefined, { ...plain, isScanning: true }), 'scan');
  assert.equal(leftClickAction(undefined, { isScanning: true, isMobile: true, mobileFlagMode: true }), 'scan');
});

test('clic gauche et verrou : seule la cible réagit, et toujours en ouvrant', () => {
  assert.equal(leftClickAction('out', plain), 'ignore');
  assert.equal(leftClickAction('ready', plain), 'ignore');
  assert.equal(leftClickAction('target', plain), 'reveal');
  assert.equal(leftClickAction('target', { isScanning: true, isMobile: true, mobileFlagMode: true }), 'reveal');
});

test('sameCell : même objet ou mêmes valeurs', () => {
  const a = { x: 1, y: 2, isOpen: true, flag: 0, neighborCount: 3 };
  assert.equal(sameCell(a, a), true);
  assert.equal(sameCell(a, { ...a }), true);
});

test('sameCell : tout champ qui change est vu (ouverture, marque, scan, mine, chiffre)', () => {
  const a = { x: 1, y: 2, isOpen: false, flag: 0 };
  assert.equal(sameCell(a, { ...a, isOpen: true }), false);
  assert.equal(sameCell(a, { ...a, flag: 1 }), false);
  assert.equal(sameCell(a, { ...a, flag: 2 }), false);
  assert.equal(sameCell(a, { ...a, scanned: 'mine' }), false);
  assert.equal(sameCell(a, { ...a, scanned: 'safe' }), false);
  assert.equal(sameCell(a, { ...a, isMine: true }), false);
  assert.equal(sameCell(a, { ...a, neighborCount: 1 }), false);
  assert.equal(sameCell({ ...a, neighborCount: 1 }, { ...a, neighborCount: 2 }), false);
  assert.equal(sameCell(a, { ...a, given: true }), false); // champ inconnu du rendu aujourd'hui : prudence
});

test('sameCell : un champ retiré ou ajouté compte, même valant undefined', () => {
  const a = { x: 0, y: 0, isOpen: true, flag: 0, neighborCount: 1 };
  const { neighborCount, ...without } = a;
  assert.equal(neighborCount, 1);
  assert.equal(sameCell(a, without), false);
  assert.equal(sameCell(without, a), false);
  assert.equal(sameCell({ ...without, scanned: undefined }, without), false);
});

test('sameCell : les chiffres menteurs se comparent élément par élément', () => {
  const a = { x: 0, y: 0, isOpen: true, flag: 0, lyingNumbers: [1, 2] };
  assert.equal(sameCell(a, { ...a, lyingNumbers: [1, 2] }), true);
  assert.equal(sameCell(a, { ...a, lyingNumbers: [2, 1] }), false);
  assert.equal(sameCell(a, { ...a, lyingNumbers: [1, 2, 3] }), false);
  assert.equal(sameCell(a, { ...a, lyingNumbers: null }), false);
  assert.equal(sameCell({ ...a, lyingNumbers: null }, { ...a, lyingNumbers: null }), true);
});
