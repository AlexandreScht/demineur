import { test, mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  DOUBLE_TAP_MS, LONG_PRESS_MS, MOVE_TOLERANCE_PX,
  closedCellGesture, createGestureController, parseCellKey, placeMenu,
} from '../src/utils/gestures.ts';

beforeEach(() => mock.timers.enable({ apis: ['setTimeout'] }));
afterEach(() => mock.timers.reset());

const wait = ms => mock.timers.tick(ms);
const finger = (id = 2, extra = {}) => ({ id, type: 'touch', isPrimary: true, x: 100, y: 100, ...extra });

function setup() {
  const log = [];
  const gestures = createGestureController();
  // An unrevealed cell: tap, double tap and long press all have a meaning.
  const closed = key => ({
    key,
    tap: () => log.push(`tap ${key}`),
    doubleTap: () => log.push(`double ${key}`),
    longPress: () => log.push(`long ${key}`),
  });
  // A revealed cell (or flag mode without menu): nothing to wait for.
  const plain = key => ({ key, tap: () => log.push(`tap ${key}`) });
  const tap = (target, id = 2) => {
    gestures.down(finger(id), target);
    gestures.up(finger(id));
  };
  return { log, gestures, closed, plain, tap };
}

test('les seuils sont ceux demandés', () => {
  assert.equal(DOUBLE_TAP_MS, 300);
  assert.equal(LONG_PRESS_MS, 500);
  assert.equal(MOVE_TOLERANCE_PX, 10);
});

test('un tap sur une case non révélée attend la fenêtre de double tap puis s’exécute une fois', () => {
  const { log, closed, tap } = setup();
  tap(closed('a'));
  wait(DOUBLE_TAP_MS - 1);
  assert.deepEqual(log, []);
  wait(1);
  assert.deepEqual(log, ['tap a']);
  wait(5000);
  assert.deepEqual(log, ['tap a']);
});

test('deux taps espacés de 290 ms font encore un clic droit', () => {
  const { log, closed, tap } = setup();
  tap(closed('a'));
  wait(290);
  assert.deepEqual(log, []);
  tap(closed('a'));
  wait(5000);
  assert.deepEqual(log, ['double a']);
});

test('un tap sans double tap possible est immédiat', () => {
  const { log, plain, tap } = setup();
  tap(plain('a'));
  tap(plain('a'));
  assert.deepEqual(log, ['tap a', 'tap a']);
});

test('deux taps rapides sur la même case font un clic droit et jamais le tap simple', () => {
  const { log, closed, tap } = setup();
  tap(closed('a'));
  wait(150);
  tap(closed('a'));
  assert.deepEqual(log, ['double a']);
  wait(5000);
  assert.deepEqual(log, ['double a']);
});

test('un second appui posé dans la fenêtre mais relâché après reste un double tap', () => {
  const { log, gestures, closed, tap } = setup();
  tap(closed('a'));
  wait(DOUBLE_TAP_MS - 10);
  gestures.down(finger(), closed('a'));
  wait(200);
  assert.deepEqual(log, []);
  gestures.up(finger());
  assert.deepEqual(log, ['double a']);
});

test('un double tap sur une case devenue révélée entre les deux n’exécute pas le tap simple', () => {
  const { log, closed, plain, tap } = setup();
  tap(closed('a'));
  tap(plain('a'));
  wait(5000);
  assert.deepEqual(log, ['double a']);
});

test('un tap sur une autre case exécute immédiatement le tap en attente', () => {
  const { log, closed, tap } = setup();
  tap(closed('a'));
  wait(50);
  tap(closed('b'));
  assert.deepEqual(log, ['tap a']);
  wait(DOUBLE_TAP_MS);
  assert.deepEqual(log, ['tap a', 'tap b']);
});

test('le tap en attente part avant le tap immédiat qui le suit', () => {
  const { log, closed, plain, tap } = setup();
  tap(closed('a'));
  tap(plain('b'));
  assert.deepEqual(log, ['tap a', 'tap b']);
});

test('deux taps espacés au-delà de la fenêtre sont deux taps simples', () => {
  const { log, closed, tap } = setup();
  tap(closed('a'));
  wait(DOUBLE_TAP_MS);
  tap(closed('a'));
  wait(DOUBLE_TAP_MS);
  assert.deepEqual(log, ['tap a', 'tap a']);
});

test('un triple tap ne laisse jamais passer un tap simple', () => {
  const { log, gestures, closed, tap } = setup();
  tap(closed('a'));
  tap(closed('a'));
  wait(100);
  // Pressed inside the window, released after it.
  gestures.down(finger(), closed('a'));
  wait(DOUBLE_TAP_MS);
  gestures.up(finger());
  wait(5000);
  assert.deepEqual(log, ['double a']);
});

test('quatre taps rapides font deux clics droits', () => {
  const { log, closed, tap } = setup();
  for (let i = 0; i < 4; i++) tap(closed('a'));
  wait(5000);
  assert.deepEqual(log, ['double a', 'double a']);
});

test('un tap isolé après la fenêtre qui suit un double tap redevient un tap simple', () => {
  const { log, closed, tap } = setup();
  tap(closed('a'));
  tap(closed('a'));
  wait(DOUBLE_TAP_MS);
  tap(closed('a'));
  wait(DOUBLE_TAP_MS);
  assert.deepEqual(log, ['double a', 'tap a']);
});

test('l’appui long se déclenche à 500 ms et le relâchement ne fait rien', () => {
  const { log, gestures, closed } = setup();
  gestures.down(finger(), closed('a'));
  wait(LONG_PRESS_MS - 1);
  assert.deepEqual(log, []);
  assert.equal(gestures.isHolding(), false);
  wait(1);
  assert.deepEqual(log, ['long a']);
  assert.equal(gestures.isHolding(), true);
  gestures.up(finger());
  wait(5000);
  assert.equal(gestures.isHolding(), false);
  assert.deepEqual(log, ['long a']);
});

test('un tap suivi d’un appui long sur la même case abandonne le tap en attente', () => {
  const { log, gestures, closed, tap } = setup();
  tap(closed('a'));
  wait(100);
  gestures.down(finger(), closed('a'));
  wait(LONG_PRESS_MS);
  gestures.up(finger());
  wait(5000);
  assert.deepEqual(log, ['long a']);
});

test('sans appui long possible, un appui prolongé reste un tap', () => {
  const { log, gestures, plain } = setup();
  gestures.down(finger(), plain('a'));
  wait(2000);
  gestures.up(finger());
  assert.deepEqual(log, ['tap a']);
});

test('un tremblement dans la tolérance ne casse ni le tap ni l’appui long', () => {
  const { log, gestures, closed } = setup();
  gestures.down(finger(), closed('a'));
  gestures.move(finger(2, { x: 106, y: 108 }));
  wait(LONG_PRESS_MS);
  gestures.up(finger());
  assert.deepEqual(log, ['long a']);
});

test('un déplacement au-delà de la tolérance annule le tap et l’appui long', () => {
  const { log, gestures, closed } = setup();
  gestures.down(finger(), closed('a'));
  gestures.move(finger(2, { x: 100 + MOVE_TOLERANCE_PX + 1 }));
  wait(LONG_PRESS_MS);
  gestures.up(finger());
  wait(5000);
  assert.deepEqual(log, []);
});

test('un balayage annule aussi le tap en attente', () => {
  const { log, gestures, closed, tap } = setup();
  tap(closed('a'));
  gestures.down(finger(), closed('b'));
  gestures.move(finger(2, { y: 160 }));
  gestures.up(finger());
  wait(5000);
  assert.deepEqual(log, []);
});

test('un pincement annule les gestes en attente et ne produit aucun tap', () => {
  const { log, gestures, closed, tap } = setup();
  tap(closed('a'));
  gestures.down(finger(2), closed('b'));
  gestures.down(finger(3, { isPrimary: false }), closed('c'));
  wait(LONG_PRESS_MS);
  gestures.up(finger(2));
  gestures.up(finger(3, { isPrimary: false }));
  wait(5000);
  assert.deepEqual(log, []);
  // The next lone finger works again.
  tap(closed('d'), 4);
  wait(DOUBLE_TAP_MS);
  assert.deepEqual(log, ['tap d']);
});

test('un troisième doigt posé pendant un pincement ne déclenche rien', () => {
  const { log, gestures, plain } = setup();
  gestures.down(finger(2), plain('a'));
  gestures.down(finger(3, { isPrimary: false }), null);
  gestures.up(finger(2));
  gestures.down(finger(4, { isPrimary: false }), plain('b'));
  gestures.up(finger(4, { isPrimary: false }));
  assert.deepEqual(log, []);
});

test('un pointerup perdu ne bloque pas les gestes suivants', () => {
  const { log, gestures, plain, tap } = setup();
  gestures.down(finger(2), plain('a'));
  tap(plain('b'), 3);
  assert.deepEqual(log, ['tap b']);
});

test('pointercancel annule le tap, l’appui long et le tap en attente', () => {
  const { log, gestures, closed, tap } = setup();
  tap(closed('a'));
  gestures.down(finger(), closed('b'));
  gestures.pointerCancel(finger());
  wait(5000);
  assert.deepEqual(log, []);
});

test('cancel (défilement, nouvelle partie) abandonne le tap en attente', () => {
  const { log, gestures, closed, tap } = setup();
  tap(closed('a'));
  gestures.cancel();
  wait(5000);
  assert.deepEqual(log, []);
});

test('le contextmenu tactile natif avance l’appui long sans le doubler', () => {
  const { log, gestures, closed } = setup();
  gestures.down(finger(), closed('a'));
  wait(400);
  gestures.nativeLongPress();
  gestures.nativeLongPress();
  wait(5000);
  gestures.up(finger());
  wait(5000);
  assert.deepEqual(log, ['long a']);
});

test('un contextmenu natif sans doigt posé ou sur une case révélée est sans effet', () => {
  const { log, gestures, closed, plain } = setup();
  gestures.nativeLongPress();
  gestures.down(finger(), closed('a'));
  gestures.move(finger(2, { x: 200 }));
  gestures.nativeLongPress();
  gestures.up(finger());
  gestures.down(finger(), plain('b'));
  gestures.nativeLongPress();
  assert.deepEqual(log, []);
});

test('un appui hors des cases n’exécute ni n’annule le tap en attente', () => {
  const { log, gestures, closed, tap } = setup();
  tap(closed('a'));
  gestures.down(finger(), null);
  gestures.up(finger());
  assert.deepEqual(log, []);
  wait(DOUBLE_TAP_MS);
  assert.deepEqual(log, ['tap a']);
});

test('hors mode drapeau : tap = clic gauche, double tap = clic droit, menu disponible', () => {
  const log = [];
  const mark = { current: 0, set: value => log.push(value) };
  const gesture = closedCellGesture({
    leftClick: () => log.push('gauche'), rightClick: () => log.push('droit'), flagMode: false, mark,
  });
  gesture.tap();
  gesture.secondary();
  assert.deepEqual(log, ['gauche', 'droit']);
  assert.equal(gesture.mark, mark);
});

test('en mode drapeau : le tap simple est le clic droit, sans attente', () => {
  const log = [];
  const gesture = closedCellGesture({
    leftClick: () => log.push('gauche'), rightClick: () => log.push('droit'), flagMode: true,
  });
  gesture.tap();
  assert.deepEqual(log, ['droit']);
  assert.equal(gesture.secondary, undefined);
});

test('parseCellKey relit une clé de case', () => {
  assert.deepEqual(parseCellKey('12,3'), [12, 3]);
});

const menu = { width: 210, height: 66 };
const phone = { left: 0, top: 0, width: 360, height: 700 };
const cell = (left, top) => ({ left, top, width: 30, height: 30 });

test('le menu se place au-dessus de la case, centré', () => {
  assert.deepEqual(placeMenu(cell(165, 300), menu, phone), { left: 75, top: 222 });
});

test('le menu reste dans l’écran près des bords', () => {
  assert.equal(placeMenu(cell(0, 300), menu, phone).left, 8);
  assert.equal(placeMenu(cell(330, 300), menu, phone).left, 360 - 210 - 8);
});

test('le menu passe sous la case quand il n’y a pas la place au-dessus', () => {
  assert.equal(placeMenu(cell(165, 20), menu, phone).top, 20 + 30 + 12);
});

test('le menu tient compte du viewport visible après un zoom', () => {
  const zoomed = { left: 100, top: 200, width: 250, height: 300 };
  const { left, top } = placeMenu(cell(90, 190), menu, zoomed);
  assert.ok(left >= 108 && left + menu.width <= 342);
  assert.ok(top >= 208 && top + menu.height <= 492);
});
