import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCellFlow, setPressed, SETTLE_MS } from '../src/utils/cellFlow.ts';

// Plateau serveur factice : `server[key] = { mark, open }`. `send` renvoie une promesse qu'on résout à la main
// (le test joue le serveur). Les minuteries sont manuelles.
function setup({ connected = true } = {}) {
  const server = {};
  const pressed = [];
  const timers = [];
  const state = { connected };
  const flow = createCellFlow({
    cellState: key => server[key],
    onPressed: (key, on) => pressed.push(`${on ? 'down' : 'up'} ${key}`),
    canSend: () => state.connected,
    setTimer: (run, ms) => { const timer = { run, ms, live: true }; timers.push(timer); return timer; },
    clearTimer: timer => { timer.live = false; },
  });
  const sends = [];
  const send = label => () => new Promise(resolve => sends.push({ label, resolve }));
  const answer = (label, result) => {
    const at = sends.findIndex(s => s.label === label);
    sends.splice(at, 1)[0].resolve(result);
    return flushMicrotasks();
  };
  const fire = () => { for (const t of timers.filter(x => x.live)) { t.live = false; t.run(); } };
  return { flow, server, pressed, timers, state, sends, send, answer, fire };
}
const flushMicrotasks = () => new Promise(resolve => setImmediate(resolve));
const closed = (mark = 0) => ({ mark, open: false });

// --- Marques optimistes ---

test('la marque s’affiche tout de suite et la case reprend la vue serveur à l’accusé (une seule vérité)', async () => {
  const { flow, server, send, answer } = setup();
  server['1,1'] = closed(0);
  let renders = 0;
  flow.subscribe(() => renders++);

  assert.equal(flow.mark('1,1', 1, send('a')), 'sent');
  assert.deepEqual([...flow.marks()], [['1,1', 1]]); // avant toute réponse du réseau
  assert.equal(renders, 1);

  server['1,1'] = closed(1); // la vue serveur arrive (update_grid / delta), puis l'accusé
  await answer('a', { ok: true });
  assert.equal(flow.marks().size, 0);
});

test('refus du serveur : retour arrière exact, la case montre la valeur du serveur', async () => {
  const { flow, server, send, answer } = setup();
  server['2,2'] = closed(1);
  flow.mark('2,2', 2, send('a'));
  assert.equal(flow.marks().get('2,2'), 2);
  await answer('a', { ok: false, reason: 'START_LOCKED' });
  assert.equal(flow.marks().size, 0);
  assert.deepEqual(server['2,2'], closed(1)); // la vue serveur n'a jamais été touchée
});

test('échéance ou erreur : même retour arrière', async () => {
  const a = setup();
  a.server['0,0'] = closed(0);
  a.flow.mark('0,0', 1, a.send('t'));
  await a.answer('t', { ok: false, timeout: true });
  assert.equal(a.flow.marks().size, 0);

  const b = setup();
  b.server['0,0'] = closed(0);
  b.flow.mark('0,0', 1, () => Promise.reject(new Error('boom')));
  await flushMicrotasks();
  assert.equal(b.flow.marks().size, 0);

  const c = setup();
  c.server['0,0'] = closed(0);
  c.flow.mark('0,0', 1, () => { throw new Error('sync'); });
  await flushMicrotasks();
  assert.equal(c.flow.marks().size, 0);
});

test('deux marques rapides sur la même case : la dernière reste affichée jusqu’au dernier accusé', async () => {
  const { flow, server, send, answer } = setup();
  server['3,3'] = closed(0);
  flow.mark('3,3', 1, send('a'));
  flow.mark('3,3', 2, send('b'));
  assert.equal(flow.marks().get('3,3'), 2);

  server['3,3'] = closed(1);
  await answer('a', { ok: true });
  assert.equal(flow.marks().get('3,3'), 2, 'la case ne repasse pas au drapeau entre les deux');

  server['3,3'] = closed(2);
  await answer('b', { ok: true });
  assert.equal(flow.marks().size, 0);
});

test('un refus au milieu de la file : la case reprend la valeur du serveur, les accusés suivants sont ignorés', async () => {
  const { flow, server, send, answer } = setup();
  server['3,3'] = closed(0);
  flow.mark('3,3', 1, send('a'));
  flow.mark('3,3', 2, send('b'));
  await answer('a', { ok: false });
  assert.equal(flow.marks().size, 0);
  await answer('b', { ok: true }); // sans effet
  assert.equal(flow.marks().size, 0);
});

test('une nouvelle marque après un retour arrière n’est pas touchée par les anciens accusés', async () => {
  const { flow, server, send, answer } = setup();
  server['4,4'] = closed(0);
  flow.mark('4,4', 1, send('old'));
  flow.mark('4,4', 2, send('mid'));
  await answer('old', { ok: false });
  flow.mark('4,4', 1, send('new'));
  assert.equal(flow.marks().get('4,4'), 1);
  await answer('mid', { ok: false }); // ancien envoi : ignoré
  assert.equal(flow.marks().get('4,4'), 1);
  server['4,4'] = closed(1);
  await answer('new', { ok: true });
  assert.equal(flow.marks().size, 0);
});

test('accusé ok mais vue serveur en retard : la marque reste jusqu’à ce que la case bouge côté serveur (sans clignoter)', async () => {
  const { flow, server, send, answer } = setup();
  server['5,5'] = closed(0);
  flow.mark('5,5', 1, send('a'));
  await answer('a', { ok: true }); // la vue serveur n'a pas encore le drapeau
  assert.equal(flow.marks().get('5,5'), 1);

  flow.reconcile(); // une vue qui ne concerne pas cette case
  assert.equal(flow.marks().get('5,5'), 1);

  server['5,5'] = closed(1); // l'état complet rattrape
  flow.reconcile();
  assert.equal(flow.marks().size, 0);
});

test('accusé ok mais la vue serveur ne rattrape jamais : la marque expire', async () => {
  const { flow, server, send, answer, timers, fire } = setup();
  server['5,5'] = closed(0);
  flow.mark('5,5', 1, send('a'));
  await answer('a', { ok: true });
  assert.equal(timers.filter(t => t.live).length, 1);
  assert.equal(timers.at(-1).ms, SETTLE_MS);
  fire();
  assert.equal(flow.marks().size, 0);
});

test('une nouvelle marque pendant l’attente d’une vue serveur annule l’expiration de l’ancienne', async () => {
  const { flow, server, send, answer, timers } = setup();
  server['5,5'] = closed(0);
  flow.mark('5,5', 1, send('a'));
  await answer('a', { ok: true });
  flow.mark('5,5', 2, send('b'));
  assert.equal(timers.filter(t => t.live).length, 0);
  assert.equal(flow.marks().get('5,5'), 2);
});

test('la case est ouverte par le serveur (partenaire) : la marque optimiste disparaît, l’accusé tardif est ignoré', async () => {
  const { flow, server, send, answer } = setup();
  server['6,6'] = closed(0);
  flow.mark('6,6', 1, send('a'));
  server['6,6'] = { mark: 0, open: true };
  flow.reconcile();
  assert.equal(flow.marks().size, 0);
  await answer('a', { ok: true });
  assert.equal(flow.marks().size, 0);
});

test('marque impossible sur une case ouverte ou inconnue : rien n’est émis ni affiché', () => {
  const { flow, server, send, sends } = setup();
  server['1,1'] = { mark: 0, open: true };
  assert.equal(flow.mark('1,1', 1, send('a')), 'noop');
  assert.equal(flow.mark('9,9', 1, send('b')), 'noop');
  assert.equal(sends.length, 0);
  assert.equal(flow.marks().size, 0);
});

test('hors ligne : aucune marque optimiste, rien n’est émis', () => {
  const { flow, server, send, sends } = setup({ connected: false });
  server['1,1'] = closed(0);
  assert.equal(flow.mark('1,1', 1, send('a')), 'noop');
  assert.equal(flow.press('1,1', send('b')), 'noop');
  assert.equal(sends.length, 0);
  assert.equal(flow.marks().size, 0);
});

test('la vue des marques ne change de référence que si une marque change', async () => {
  const { flow, server, send, answer } = setup();
  const empty = flow.marks();
  flow.reconcile();
  flow.reset();
  assert.equal(flow.marks(), empty);
  server['1,1'] = closed(0);
  flow.mark('1,1', 1, send('a'));
  const one = flow.marks();
  assert.notEqual(one, empty);
  flow.reconcile();
  assert.equal(flow.marks(), one);
  await answer('a', { ok: false });
  assert.notEqual(flow.marks(), one);
});

test('abonnement : la fonction renvoyée désabonne', () => {
  const { flow, server, send } = setup();
  server['1,1'] = closed(0);
  let calls = 0;
  const off = flow.subscribe(() => calls++);
  flow.mark('1,1', 1, send('a'));
  off();
  flow.mark('1,1', 2, send('b'));
  assert.equal(calls, 1);
});

// --- Révélations en attente (« enfoncé ») ---

test('une révélation enfonce la case dès l’envoi et la relâche à la réponse du serveur', async () => {
  const { flow, server, pressed, send, answer } = setup();
  server['1,1'] = closed(0);
  assert.equal(flow.press('1,1', send('a')), 'sent');
  assert.deepEqual(pressed, ['down 1,1']);
  assert.equal(flow.isPending('1,1'), true);
  await answer('a', { ok: true });
  assert.deepEqual(pressed, ['down 1,1', 'up 1,1']);
  assert.equal(flow.isPending('1,1'), false);
});

test('case déjà en attente : rien n’est émis une seconde fois', async () => {
  const { flow, server, pressed, send, sends, answer } = setup();
  server['1,1'] = closed(0);
  flow.press('1,1', send('a'));
  assert.equal(flow.press('1,1', send('b')), 'noop');
  assert.equal(sends.length, 1);
  assert.deepEqual(pressed, ['down 1,1']);
  await answer('a', { ok: true });
  assert.equal(flow.press('1,1', send('c')), 'sent'); // de nouveau permis
});

test('une réponse refusée, expirée ou en erreur relâche aussi la case', async () => {
  for (const result of [{ ok: false, reason: 'IGNORED' }, { ok: false, timeout: true }]) {
    const { flow, pressed, send, answer } = setup();
    flow.press('1,1', send('a'));
    await answer('a', result);
    assert.deepEqual(pressed, ['down 1,1', 'up 1,1']);
  }
  const { flow, pressed } = setup();
  flow.press('1,1', () => Promise.reject(new Error('boom')));
  await flushMicrotasks();
  assert.deepEqual(pressed, ['down 1,1', 'up 1,1']);
});

test('des cases différentes sont indépendantes', async () => {
  const { flow, server, pressed, send, answer } = setup();
  server['1,1'] = closed(0);
  server['2,2'] = closed(0);
  flow.press('1,1', send('a'));
  flow.press('2,2', send('b'));
  await answer('a', { ok: true });
  assert.deepEqual(pressed, ['down 1,1', 'down 2,2', 'up 1,1']);
  assert.equal(flow.isPending('2,2'), true);
});

test('la vue serveur ouvre la case avant l’accusé (serveur ancien sans accusé) : elle est relâchée', () => {
  const { flow, server, pressed, send } = setup();
  server['1,1'] = closed(0);
  flow.press('1,1', send('a'));
  flow.reconcile();
  assert.deepEqual(pressed, ['down 1,1']); // toujours fermée : on attend la réponse
  server['1,1'] = { mark: 0, open: true };
  flow.reconcile();
  assert.deepEqual(pressed, ['down 1,1', 'up 1,1']);
});

test('nouveau plateau : tout est relâché, les réponses en route de l’ancien plateau n’agissent plus', async () => {
  const { flow, server, pressed, send, answer } = setup();
  server['1,1'] = closed(0);
  flow.press('1,1', send('old'));
  flow.mark('2,2', 1, send('mark')); // case absente : noop
  server['2,2'] = closed(0);
  flow.mark('2,2', 1, send('mark2'));
  flow.reset();
  assert.deepEqual(pressed, ['down 1,1', 'up 1,1']);
  assert.equal(flow.marks().size, 0);

  flow.press('1,1', send('new')); // même case, nouveau plateau
  await answer('old', { ok: true });
  assert.equal(flow.isPending('1,1'), true, 'l’ancienne réponse ne relâche pas la nouvelle attente');
  await answer('mark2', { ok: false });
  assert.equal(flow.marks().size, 0);
  await answer('new', { ok: true });
  assert.equal(flow.isPending('1,1'), false);
});

// --- Branchement tardif des dépendances (hook React) ---

test('configure : sans dépendances rien ne part ; une fois branchées, la file lit toujours la dernière vue serveur', async () => {
  const flow = createCellFlow();
  const sent = [];
  const send = () => { sent.push(1); return Promise.resolve({ ok: true }); };
  assert.equal(flow.mark('1,1', 1, send), 'noop');
  assert.equal(flow.press('1,1', send), 'sent'); // l'attente n'a besoin d'aucune vue
  await flushMicrotasks();

  let view = { '1,1': closed(0) };
  flow.configure({ cellState: key => view[key] });
  assert.equal(flow.mark('1,1', 1, send), 'sent');
  view = { '1,1': { mark: 0, open: true } }; // nouvelle vue : la case est ouverte
  flow.reconcile();
  assert.equal(flow.marks().size, 0);

  const pressed = [];
  flow.configure({ onPressed: (key, on) => pressed.push(`${on ? 'down' : 'up'} ${key}`) }); // fusionne, ne remplace pas cellState
  view = { '2,2': closed(0) };
  assert.equal(flow.press('2,2', () => new Promise(() => {})), 'sent');
  assert.deepEqual(pressed, ['down 2,2']);
});

// --- Aspect « enfoncé » sur le DOM ---

test('setPressed pose et retire data-pressed (rendu) et data-pending (protège du relâchement tactile)', () => {
  const attrs = new Map();
  const element = {
    setAttribute: (name, value) => attrs.set(name, value),
    removeAttribute: name => attrs.delete(name),
  };
  const asked = [];
  const root = { querySelector: selector => { asked.push(selector); return selector === '[data-cell="3,4"]' ? element : null; } };

  setPressed(root, '3,4', true);
  assert.deepEqual([...attrs.keys()].sort(), ['data-pending', 'data-pressed']);
  setPressed(root, '3,4', false);
  assert.equal(attrs.size, 0);
  assert.deepEqual(asked, ['[data-cell="3,4"]', '[data-cell="3,4"]']);

  setPressed(root, '9,9', true); // case absente : sans effet
  setPressed(null, '3,4', true); // pas de plateau monté : sans effet
  assert.equal(attrs.size, 0);
});
