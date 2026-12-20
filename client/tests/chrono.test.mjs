import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CHRONO_IDLE, chronoReduce, chronoElapsedMs, chronoNextTickMs, formatChrono,
  hasOpenCell, gridHasOpenCell, createChrono,
} from '../src/utils/chrono.ts';

const T0 = 1_000_000;
const OPEN = { type: 'open' };
const END = { type: 'end' };
const RESET = { type: 'reset' };
const init = (opened, over = false) => ({ type: 'init', opened, over });

test('avant le premier clic : à zéro et arrêté (rien ne démarre à l\'arrivée sur l\'écran)', () => {
  assert.equal(CHRONO_IDLE.status, 'idle');
  assert.equal(chronoElapsedMs(CHRONO_IDLE, T0), 0);
  assert.equal(chronoReduce(CHRONO_IDLE, init(false), T0), CHRONO_IDLE);
  assert.equal(chronoReduce(CHRONO_IDLE, RESET, T0), CHRONO_IDLE);
});

test('la première ouverture démarre le chrono ; les suivantes ne le relancent pas', () => {
  const running = chronoReduce(CHRONO_IDLE, OPEN, T0);
  assert.equal(running.status, 'running');
  assert.equal(chronoElapsedMs(running, T0), 0);
  assert.equal(chronoElapsedMs(running, T0 + 4_999), 4_999);
  assert.equal(chronoReduce(running, OPEN, T0 + 3_000), running);
});

test('game_over / game_win figent le temps ; plus rien ne le fait bouger', () => {
  const running = chronoReduce(CHRONO_IDLE, OPEN, T0);
  const stopped = chronoReduce(running, END, T0 + 12_345);
  assert.equal(stopped.status, 'stopped');
  assert.equal(chronoElapsedMs(stopped, T0 + 12_345), 12_345);
  assert.equal(chronoElapsedMs(stopped, T0 + 99_999), 12_345);
  assert.equal(chronoReduce(stopped, OPEN, T0 + 20_000), stopped);
  assert.equal(chronoReduce(stopped, END, T0 + 20_000), stopped);
});

test('level_complete n\'a aucun événement : le temps s\'accumule sur toute la partie Infini', () => {
  // Niveau 1 ouvert à T0 ; les ouvertures des niveaux suivants arrivent sans remise à zéro.
  let s = chronoReduce(CHRONO_IDLE, OPEN, T0);
  s = chronoReduce(s, OPEN, T0 + 60_000);
  s = chronoReduce(s, OPEN, T0 + 120_000);
  assert.equal(chronoElapsedMs(s, T0 + 150_000), 150_000);
  assert.equal(chronoElapsedMs(chronoReduce(s, END, T0 + 150_000), T0 + 999_999), 150_000);
});

test('restart / nouvelle partie : remise à zéro, puis le chrono repart au clic suivant', () => {
  const over = chronoReduce(chronoReduce(CHRONO_IDLE, OPEN, T0), END, T0 + 8_000);
  const fresh = chronoReduce(over, RESET, T0 + 9_000);
  assert.equal(fresh, CHRONO_IDLE);
  const again = chronoReduce(fresh, OPEN, T0 + 10_000);
  assert.equal(chronoElapsedMs(again, T0 + 12_000), 2_000);
  // Le reset arrive aussi par init_game quand la grille est vierge (restart d'un partenaire en coop).
  assert.equal(chronoReduce(over, init(false), T0 + 9_000), CHRONO_IDLE);
  assert.equal(chronoReduce(again, init(false), T0 + 9_000), CHRONO_IDLE);
});

test('init_game avec une grille déjà entamée : démarre à la réception, sans prétendre connaître le temps passé', () => {
  const s = chronoReduce(CHRONO_IDLE, init(true), T0);
  assert.equal(s.status, 'running');
  assert.equal(chronoElapsedMs(s, T0), 0);
  assert.equal(chronoElapsedMs(s, T0 + 3_000), 3_000);
});

test('reconnexion (init_game rejoué) : un chrono déjà lancé ou figé n\'est pas touché', () => {
  const running = chronoReduce(CHRONO_IDLE, OPEN, T0);
  assert.equal(chronoReduce(running, init(true), T0 + 5_000), running);
  const stopped = chronoReduce(running, END, T0 + 7_000);
  assert.equal(chronoReduce(stopped, init(true), T0 + 9_000), stopped);
  assert.equal(chronoReduce(stopped, init(true, true), T0 + 9_000), stopped);
});

test('init_game d\'une partie déjà perdue : figé ; temps inconnu si rien n\'a été mesuré', () => {
  const running = chronoReduce(CHRONO_IDLE, OPEN, T0);
  const stoppedKnown = chronoReduce(running, init(true, true), T0 + 4_000);
  assert.equal(chronoElapsedMs(stoppedKnown, T0 + 50_000), 4_000);

  const unknown = chronoReduce(CHRONO_IDLE, init(true, true), T0);
  assert.equal(unknown.status, 'stopped');
  assert.equal(chronoElapsedMs(unknown, T0 + 50_000), null);
  assert.equal(formatChrono(chronoElapsedMs(unknown, T0)), '--:--');
  // game_over reçu sans jamais avoir démarré : même chose.
  assert.equal(chronoElapsedMs(chronoReduce(CHRONO_IDLE, END, T0), T0), null);
  // Le restart suivant repart de zéro.
  assert.equal(chronoReduce(unknown, init(false), T0), CHRONO_IDLE);
});

test('une horloge qui recule ne produit jamais un temps négatif', () => {
  const running = chronoReduce(CHRONO_IDLE, OPEN, T0);
  assert.equal(chronoElapsedMs(running, T0 - 500), 0);
  assert.equal(chronoElapsedMs(chronoReduce(running, END, T0 - 500), T0), 0);
});

test('formatChrono : mm:ss comme Hexcells, h:mm:ss au-delà d\'une heure, arrondi à la seconde inférieure', () => {
  assert.equal(formatChrono(0), '00:00');
  assert.equal(formatChrono(999), '00:00');
  assert.equal(formatChrono(1_000), '00:01');
  assert.equal(formatChrono(59_999), '00:59');
  assert.equal(formatChrono(60_000), '01:00');
  assert.equal(formatChrono(754_000), '12:34');
  assert.equal(formatChrono(3_599_999), '59:59');
  assert.equal(formatChrono(3_600_000), '1:00:00');
  assert.equal(formatChrono(3_723_000), '1:02:03');
  assert.equal(formatChrono(-5), '00:00');
  assert.equal(formatChrono(null), '--:--');
});

test('chronoNextTickMs : prochain changement d\'affichage, aligné sur la seconde du chrono', () => {
  const running = chronoReduce(CHRONO_IDLE, OPEN, T0);
  assert.equal(chronoNextTickMs(running, T0), 1_000);
  assert.equal(chronoNextTickMs(running, T0 + 250), 750);
  assert.equal(chronoNextTickMs(running, T0 + 1_000), 1_000);
  assert.equal(chronoNextTickMs(running, T0 + 61_990), 10);
  // Chrono qui ne tourne pas : rien à planifier.
  assert.equal(chronoNextTickMs(CHRONO_IDLE, T0), null);
  assert.equal(chronoNextTickMs(chronoReduce(running, END, T0 + 10), T0 + 20), null);
});

test('hasOpenCell / gridHasOpenCell : seule une cellule ouverte compte (drapeau et scan ne démarrent pas)', () => {
  const closed = { x: 0, y: 0, isOpen: false, flag: 1 };
  const scanned = { x: 1, y: 0, isOpen: false, flag: 0, scanned: 'mine' };
  const open = { x: 2, y: 0, isOpen: true, flag: 0, neighborCount: 1 };
  assert.equal(hasOpenCell([]), false);
  assert.equal(hasOpenCell([closed]), false);
  assert.equal(hasOpenCell([scanned]), false);
  assert.equal(hasOpenCell([closed, open]), true);
  assert.equal(gridHasOpenCell([]), false);
  assert.equal(gridHasOpenCell([[closed, scanned], [closed]]), false);
  assert.equal(gridHasOpenCell([[closed, scanned], [closed, open]]), true);
});

test('createChrono : horloge injectée, abonnés prévenus uniquement quand l\'état change', () => {
  let now = T0;
  const chrono = createChrono(() => now);
  const seen = [];
  const unsubscribe = chrono.subscribe(() => seen.push(chrono.getState().status));

  chrono.dispatch(init(false));   // déjà à zéro : aucun changement
  chrono.dispatch(RESET);
  assert.deepEqual(seen, []);

  chrono.dispatch(OPEN);
  now = T0 + 2_000;
  chrono.dispatch(OPEN);          // déjà lancé : aucun changement
  assert.deepEqual(seen, ['running']);
  assert.equal(chronoElapsedMs(chrono.getState(), now), 2_000);

  now = T0 + 5_000;
  chrono.dispatch(END);
  assert.deepEqual(seen, ['running', 'stopped']);
  assert.equal(chronoElapsedMs(chrono.getState(), T0 + 60_000), 5_000);

  chrono.dispatch(RESET);
  assert.deepEqual(seen, ['running', 'stopped', 'idle']);
  assert.equal(chrono.getState(), CHRONO_IDLE);

  unsubscribe();
  chrono.dispatch(OPEN);
  assert.equal(seen.length, 3);
  assert.equal(chrono.getState().status, 'running');
});

test('createChrono : le snapshot est stable entre deux lectures (requis par useSyncExternalStore)', () => {
  const chrono = createChrono(() => T0);
  chrono.dispatch(OPEN);
  assert.equal(chrono.getState(), chrono.getState());
});
