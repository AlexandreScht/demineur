import { test, mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { DOUBLE_TAP_MS, LONG_PRESS_MS, MOVE_TOLERANCE_PX, createGestureController } from '../src/utils/gestures.ts';

// Retour visuel « enfoncé » : `pressed(true)` au pointerdown, `pressed(false)` dès que l'appui prend fin.
// Il ne change ni les actions ni les délais (gestures.test.mjs reste la référence des gestes).

beforeEach(() => mock.timers.enable({ apis: ['setTimeout'] }));
afterEach(() => mock.timers.reset());

const wait = ms => mock.timers.tick(ms);
const finger = (id = 2, extra = {}) => ({ id, type: 'touch', isPrimary: true, x: 100, y: 100, ...extra });

function setup() {
  const log = [];
  const gestures = createGestureController();
  const cell = (key, withMenu = true) => ({
    key,
    tap: () => log.push(`tap ${key}`),
    doubleTap: () => log.push(`double ${key}`),
    longPress: withMenu ? () => log.push(`long ${key}`) : undefined,
    pressed: on => log.push(`${on ? 'down' : 'up'} ${key}`),
  });
  return { log, gestures, cell };
}

test('les délais de tap ne changent pas', () => {
  assert.equal(DOUBLE_TAP_MS, 300);
  assert.equal(LONG_PRESS_MS, 500);
  assert.equal(MOVE_TOLERANCE_PX, 10);
});

test('enfoncé au pointerdown, relâché au pointerup, avant que le tap n’agisse', () => {
  const { log, gestures, cell } = setup();
  gestures.down(finger(), cell('1,1'));
  assert.deepEqual(log, ['down 1,1']);
  gestures.up(finger());
  assert.deepEqual(log, ['down 1,1', 'up 1,1']);
  wait(DOUBLE_TAP_MS - 1);
  assert.deepEqual(log, ['down 1,1', 'up 1,1']); // le tap attend toujours exactement DOUBLE_TAP_MS
  wait(1);
  assert.deepEqual(log, ['down 1,1', 'up 1,1', 'tap 1,1']);
});

test('un double tap : enfoncé puis relâché deux fois, une seule action', () => {
  const { log, gestures, cell } = setup();
  gestures.down(finger(), cell('1,1')); gestures.up(finger());
  wait(100);
  gestures.down(finger(), cell('1,1')); gestures.up(finger());
  assert.deepEqual(log, ['down 1,1', 'up 1,1', 'down 1,1', 'up 1,1', 'double 1,1']);
  wait(1000);
  assert.equal(log.length, 5);
});

test('un glissement au-delà de la tolérance relâche l’état, en deçà non', () => {
  const { log, gestures, cell } = setup();
  gestures.down(finger(), cell('1,1'));
  gestures.move(finger(2, { x: 100 + MOVE_TOLERANCE_PX }));
  assert.deepEqual(log, ['down 1,1']);
  gestures.move(finger(2, { x: 100 + MOVE_TOLERANCE_PX + 1 }));
  assert.deepEqual(log, ['down 1,1', 'up 1,1']);
  gestures.up(finger());
  wait(1000);
  assert.deepEqual(log, ['down 1,1', 'up 1,1']); // scroll : rien d'autre
});

test('pincement, annulation du navigateur et cancel() relâchent l’état une seule fois', () => {
  const { log, gestures, cell } = setup();
  gestures.down(finger(2), cell('1,1'));
  gestures.down(finger(3, { isPrimary: false }), cell('2,2'));
  assert.deepEqual(log, ['down 1,1', 'up 1,1']);
  gestures.up(finger(3, { isPrimary: false })); gestures.up(finger(2));

  log.length = 0;
  gestures.down(finger(4), cell('1,1'));
  gestures.pointerCancel(finger(4));
  gestures.cancel();
  assert.deepEqual(log, ['down 1,1', 'up 1,1']);

  log.length = 0;
  gestures.down(finger(5), cell('3,3'));
  gestures.cancel();
  gestures.cancel();
  assert.deepEqual(log, ['down 3,3', 'up 3,3']);
});

test('un nouvel appui relâche l’ancien avant d’enfoncer la nouvelle case', () => {
  const { log, gestures, cell } = setup();
  gestures.down(finger(2), cell('1,1'));
  gestures.down(finger(2), cell('2,2')); // pointerup perdu, nouveau pointeur primaire
  assert.deepEqual(log, ['down 1,1', 'up 1,1', 'down 2,2']);
});

test('appui long : la case reste enfoncée jusqu’au relâchement, le menu s’ouvre à LONG_PRESS_MS', () => {
  const { log, gestures, cell } = setup();
  gestures.down(finger(), cell('1,1'));
  wait(LONG_PRESS_MS - 1);
  assert.deepEqual(log, ['down 1,1']);
  wait(1);
  assert.deepEqual(log, ['down 1,1', 'long 1,1']);
  gestures.up(finger());
  assert.deepEqual(log, ['down 1,1', 'long 1,1', 'up 1,1']);
  wait(1000);
  assert.equal(log.length, 3); // pas de tap après un appui long
});

test('hors case ou cible sans pressed : aucun effet, aucune erreur', () => {
  const { log, gestures } = setup();
  gestures.down(finger(), null);
  gestures.up(finger());
  gestures.down(finger(), { key: '1,1', tap: () => log.push('tap') });
  gestures.up(finger());
  wait(DOUBLE_TAP_MS);
  assert.deepEqual(log, ['tap']);
});
