// Coop Démineur à deux navigateurs, sur build de production : coups sans aller-retour, coupure, clics au même
// instant, rejouer, niveau suivant et serveur redémarré.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  account, click, closed, home, launch, median, mines, net, resetNet, save, setupMs, sleep, timed, toasts, until,
} from './lib.mjs';

const cellsState = (t) => t.page.evaluate(() => [...document.querySelectorAll('[data-cell]')]
  .map((e) => `${e.dataset.cell}:${window.__opened(e) ? 1 : 0}:${e.textContent.trim()}:${e.querySelectorAll('svg').length}`)
  .join(' '));
const lives = (t) => t.page.locator('[aria-label$=" vies"]').first().getAttribute('aria-label');
const flag = (t, key) => t.page.evaluate((k) => document.querySelector(`[data-cell="${k}"]`)
  ?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })), key);
const entry = (state, key) => state.split(' ').find((cell) => cell.startsWith(`${key}:`));

// Attend que les deux écrans montrent le même plateau et les mêmes vies.
async function same(a, b, message = 'écrans différents') {
  const ok = await until(async () => (await cellsState(a)) === (await cellsState(b)) && (await lives(a)) === (await lives(b)),
    15000, 100);
  assert.ok(ok, message);
}

// Mines du plateau confirmé, tel que l'hôte l'enregistre.
async function hidden(host, level = 1) {
  const data = await until(async () => {
    const now = await save(host);
    return now?.base?.board && now.base.counters.level === level ? now : null;
  }, 15000, 100);
  assert.ok(data, `plateau confirmé du niveau ${level}`);
  return mines(data.base.board);
}

async function safeCells(t, bombs) {
  return (await closed(t)).filter((key) => !bombs.has(key));
}

async function latencies(t, bombs, count = 5) {
  const out = [];
  for (let i = 0; i < count; i++) {
    const safe = await safeCells(t, bombs);
    if (!safe.length) break;
    out.push(await timed(t, safe[(i * 37) % safe.length]));
    await sleep(150);
  }
  return out;
}

function instant(ctx, label, values) {
  ctx.diagnostic(`MESURE coop ${label} : ${values.join(' / ')} ms (RTT 600)`);
  assert.ok(values.length && values.every((ms) => ms !== null && ms < 500), `${label} : ${values}`);
  assert.ok(median(values) < 60, `${label} : médiane ${median(values)} ms`);
}

async function duo(name, { difficulty = 'Difficile', infinite = false, rtt = 600 } = {}) {
  await net('port=3005');
  await resetNet();
  const host = await launch({ acc: await account(`${name}h`) });
  const guest = await launch({ acc: await account(`${name}g`) });
  const close = async () => {
    await net('port=3005');
    await resetNet();
    await host.browser.close();
    await guest.browser.close();
  };
  try {
    await home(host);
    await sleep(800);
    await (await setupMs(host, difficulty, infinite)).click();
    await host.page.locator('[data-cell]').first().waitFor();
    const room = await until(async () => (await save(host))?.roomId, 10000, 100);
    assert.ok(room, 'code de salle');
    await home(guest);
    await sleep(500);
    await net(`rtt=${rtt}`);
    await guest.page.getByLabel('Code de la salle').fill(room);
    await guest.page.getByRole('button', { name: 'REJOINDRE' }).click();
    await guest.page.locator('[data-cell]').first().waitFor();
    assert.ok(await until(async () => (await save(host))?.coop, 15000, 100), 'coop engagée');
    await sleep(rtt);
    return { host, guest, close };
  } catch (error) {
    await close();
    throw error;
  }
}

test('coop Démineur à RTT 600 : hôte et invité sans aller-retour, même case au même instant, rejouer', async (ctx) => {
  const { host, guest, close } = await duo('coopa');
  try {
    const first = await timed(host, '12,8');
    ctx.diagnostic(`MESURE coop premier clic (génération locale) : ${first} ms (RTT 600)`);
    assert.ok(first !== null && first < 600, `premier clic : ${first} ms`);
    let bombs = await hidden(host);
    await same(host, guest);
    instant(ctx, 'hôte', await latencies(host, bombs));
    instant(ctx, 'invité', await latencies(guest, bombs));
    await same(host, guest);

    const both = (key) => Promise.all([click(host, key), click(guest, key)]);
    await both((await safeCells(guest, bombs))[0]);
    await sleep(1500);
    await same(host, guest, 'même case sûre au même instant');

    const [mine, last] = [...bombs];
    await both(mine);
    assert.ok(await until(async () => (await lives(host)) === '1 vies' && (await lives(guest)) === '1 vies', 8000, 100),
      `deux clics simultanés sur une mine : ${await lives(host)} / ${await lives(guest)}`);
    await click(guest, last);
    const retry = guest.page.getByRole('button', { name: 'RÉESSAYER' });
    await retry.waitFor();
    await host.page.getByRole('button', { name: 'RÉESSAYER' }).waitFor();
    await retry.click();
    assert.ok(await until(async () => (await closed(guest)).length === 480 && (await closed(host)).length === 480, 10000, 100),
      'nouvelle partie');
    const again = await timed(guest, '12,8');
    ctx.diagnostic(`MESURE coop premier clic après rejouer, invité : ${again} ms (RTT 600)`);
    assert.ok(again !== null && again < 600, `${again} ms`);
    await sleep(2000);
    bombs = await hidden(host);
    await same(host, guest);
    instant(ctx, 'hôte après rejouer', await latencies(host, bombs, 3));
    instant(ctx, 'invité après rejouer', await latencies(guest, bombs, 3));
    await same(host, guest);
    assert.deepEqual([...host.errors, ...guest.errors], []);
  } finally {
    await close();
  }
});

test('coop Démineur : 5 coups pendant une coupure de 5 s, appliqués une seule fois chez les deux', async (ctx) => {
  const { host, guest, close } = await duo('coopb');
  try {
    await click(host, '12,8');
    const bombs = await hidden(host);
    await same(host, guest);
    const [mine, flagged, other] = [...bombs];
    const safe = await safeCells(host, bombs);

    await net('mode=refuse&cut=1');
    await sleep(500);
    await click(host, mine);
    await flag(host, flagged);
    await click(host, safe[0]);
    await click(guest, safe.at(-1));
    await flag(guest, other);
    await sleep(4500);
    await net('mode=ok');
    const back = Date.now();
    const done = await until(async () => {
      const [a, b] = [await cellsState(host), await cellsState(guest)];
      return a === b && [safe[0], safe.at(-1)].every((key) => entry(a, key).split(':')[1] === '1')
        && [flagged, other].every((key) => entry(a, key).split(':')[3] === '1');
    }, 20000, 100);
    ctx.diagnostic(`MESURE coop coupure de 5 s : convergence ${done ? Date.now() - back : null} ms après le retour`);
    assert.ok(done, 'les 5 coups chez les deux');
    await sleep(1500);
    await same(host, guest);
    assert.deepEqual([await lives(host), await lives(guest)], ['2 vies', '2 vies'], 'la mine comptée une fois');
  } finally {
    await close();
  }
});

test('coop Démineur Infini à RTT 600 : niveau suivant chez les deux, puis sans aller-retour', async (ctx) => {
  const { host, guest, close } = await duo('coopc', { difficulty: 'Facile', infinite: true });
  try {
    await click(host, '4,4');
    let bombs = await hidden(host);
    await same(host, guest);
    const safe = await safeCells(host, bombs);
    await host.page.evaluate((keys) => {
      for (const key of keys) document.querySelector(`[data-cell="${key}"]`)?.click();
    }, safe);
    bombs = await hidden(host, 2);
    await sleep(3500); // animation de montée de niveau
    await same(host, guest);
    instant(ctx, 'hôte au niveau 2', await latencies(host, bombs, 3));
    instant(ctx, 'invité au niveau 2', await latencies(guest, bombs, 3));
    await same(host, guest);
  } finally {
    await close();
  }
});

test('coop Démineur : serveur redémarré, cases, marques et vies conservées chez les deux en moins de 15 s', async (ctx) => {
  const { host, guest, close } = await duo('coopd', { rtt: 100 });
  try {
    await click(host, '12,8');
    const bombs = await hidden(host);
    await same(host, guest);
    const [mine, flagged, later] = [...bombs];
    await click(guest, mine);
    await flag(guest, flagged);
    await click(guest, (await safeCells(guest, bombs))[0]);
    await sleep(1500);
    await same(host, guest);
    const before = await cellsState(host);

    await net('port=3006&mode=refuse&cut=1');
    const cut = Date.now();
    await sleep(500);
    await flag(guest, later); // joué pendant l'arrêt : il doit suivre la salle recréée
    await sleep(500);
    await net('mode=ok');
    const done = await until(async () => {
      const state = await cellsState(host);
      return entry(state, later).split(':')[3] === '1' && state === await cellsState(guest);
    }, 20000, 100);
    const elapsed = done ? Date.now() - cut : null;
    ctx.diagnostic(`MESURE coop serveur redémarré : reprise ${elapsed} ms`);
    assert.ok(done && elapsed < 15000, `reprise ${elapsed} ms`);
    const after = await cellsState(host);
    assert.equal(after.replace(entry(after, later), entry(before, later)), before, 'plateau conservé');
    assert.deepEqual([await lives(host), await lives(guest)], ['2 vies', '2 vies']);
    assert.deepEqual((await toasts(guest.page)).filter((text) => /interrompue/.test(text)), []);
  } finally {
    await close();
  }
});
