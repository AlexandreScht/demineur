// Anticipation au survol (PC) : souris immobile 80 ms sur une case (utils/hoverIntent.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hoverIntent } from '../src/utils/hoverIntent.ts';

test('80 ms immobile sur une case : une anticipation ; bouger ou changer de case repart de zéro', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const seen = [];
    const intent = hoverIntent();
    const hover = { cancel: intent.cancel, move: (type, cell) => intent.move(type, cell, (x, y) => seen.push([x, y])) };
    hover.move('mouse', '3,4');
    t.mock.timers.tick(79);
    assert.deepEqual(seen, []);
    hover.move('mouse', '5,6'); // changer de case avant l'échéance l'annule
    t.mock.timers.tick(79);
    assert.deepEqual(seen, []);
    t.mock.timers.tick(1);
    assert.deepEqual(seen, [[5, 6]]);
});

test('rien au toucher ni au stylet, hors d’une case, ou après avoir quitté le plateau', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const seen = [];
    const intent = hoverIntent();
    const hover = { cancel: intent.cancel, move: (type, cell) => intent.move(type, cell, (x, y) => seen.push([x, y])) };
    hover.move('touch', '1,1');
    hover.move('pen', '1,1');
    t.mock.timers.tick(200);
    hover.move('mouse', '1,1');
    hover.move('mouse', null);
    t.mock.timers.tick(200);
    hover.move('mouse', '2,2');
    hover.cancel();
    t.mock.timers.tick(200);
    assert.deepEqual(seen, []);
});
