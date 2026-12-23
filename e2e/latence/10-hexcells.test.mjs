// Hexcells solo local : rien ne doit attendre le serveur (C1, C5), sauvegarde et synchronisation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  account, appears, closed, connect, home, launch, median, net, resetNet, save, setupHex, sleep, timed,
  toasts, until,
} from './lib.mjs';

const HEX_KEY = 'deminor:hex:v1:';

// Ce que le joueur voit : cases (couleur, indice, drapeau, « ? »), vies et aides restantes.
const screen = (page) => page.evaluate(() => ({
  cells: [...document.querySelectorAll('polygon[data-cell]')]
    .map((p) => `${p.dataset.cell}|${p.getAttribute('fill')}|${p.parentNode.textContent}|${p.parentNode.children.length}`)
    .sort(),
  lives: [...document.querySelectorAll('.hud-capsule svg')].map((s) => s.getAttribute('class')).join(),
  hint: [...document.querySelectorAll('button')].map((b) => b.innerText).find((x) => /^Aide ·/.test(x)) ?? null,
}));

async function play(t, count, offset = 40) {
  const times = [];
  for (let i = 0; i < count; i++) {
    if (await t.page.getByRole('dialog').count()) break;
    const cells = await closed(t);
    if (!cells.length) break;
    times.push(await timed(t, cells[(i * 53 + offset) % cells.length], 'open', undefined, 4000));
    await sleep(120);
  }
  return times;
}

async function flag(t, key) {
  return timed(t, key, 'flag', () => t.page.locator(`[data-cell="${key}"]`).click({ button: 'right', force: true }), 4000);
}

// Du clic à l'image où le compteur d'aides (ou « Aucune déduction ») change, mesuré dans la page : un sondage par
// sélecteurs Playwright occupe lui-même le fil principal des dizaines de ms à chaque essai sur un grand plateau.
async function hint(t) {
  const watch = t.page.evaluate(() => new Promise((resolve) => {
    const button = [...document.querySelectorAll('button')].find((b) => /^Aide ·/.test(b.innerText));
    const before = button.textContent;
    let down;
    addEventListener('pointerdown', (e) => { down ??= e.timeStamp; }, { capture: true, once: true });
    const start = performance.now();
    const tick = () => {
      if (down && (button.textContent !== before || document.body.textContent.includes('Aucune déduction'))) {
        return requestAnimationFrame((now) => resolve(Math.round(now - down)));
      }
      if (performance.now() - start > 4000) return resolve(null);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }));
  await sleep(60);
  await t.page.getByRole('button', { name: /^Aide ·/ }).click({ force: true, noWaitAfter: true });
  return watch;
}

async function start(pseudo, rtt = 0) {
  await resetNet();
  const acc = await account(pseudo);
  await net(`rtt=${rtt}`);
  const t = await launch({ acc });
  await home(t);
  await sleep(500 + rtt * 3);
  return { t, acc };
}

test('C1 · Hexcells solo sans aller-retour (RTT 600 ms) : créer < 200 ms, ouvrir < 60 ms, indice < 100 ms', async (ctx) => {
  const { t } = await start('hexrtt', 600);
  try {
    const create = await appears(t, await setupHex(t), 'polygon[data-cell]');
    await sleep(300);
    const opens = await play(t, 6);
    const asked = await hint(t);
    ctx.diagnostic(`MESURE hexcells RTT600 : créer ${create} ms · ouvrir méd ${median(opens)} ms · indice ${asked} ms`);
    assert.ok(create !== null && create < 200, `création ${create} ms`);
    assert.ok(opens.length >= 4 && opens.every((ms) => ms !== null), `cases sans réponse : ${opens}`);
    assert.ok(median(opens) < 60, `ouverture médiane ${median(opens)} ms`);
    assert.ok(asked !== null && asked < 100, `indice ${asked} ms`);
  } finally {
    await t.browser.close();
  }
});

test('C5 · Hexcells solo : réseau coupé, une partie complète reste jouable', async (ctx) => {
  const { t } = await start('hexcut');
  try {
    await net('mode=refuse&cut=1');
    await sleep(500);
    await (await setupHex(t)).click();
    await t.page.locator('polygon[data-cell]').first().waitFor({ timeout: 4000 });
    await sleep(200);
    const opens = await play(t, 4);
    const marked = await flag(t, (await closed(t))[3]);
    const asked = await hint(t);
    ctx.diagnostic(`MESURE hexcells hors ligne : ouvrir ${opens.join(' ')} ms · drapeau ${marked} ms · indice ${asked} ms`);
    assert.ok(opens.length && opens.every((ms) => ms !== null), `clics hors ligne ignorés : ${opens}`);
    assert.notEqual(marked, null, 'drapeau hors ligne ignoré');
    assert.notEqual(asked, null, 'aide hors ligne ignorée');
    await t.page.getByRole('button', { name: 'Nouvelle partie' }).first().click();
    assert.ok(await until(async () => await t.page.evaluate(() => [...document.querySelectorAll('polygon[data-cell]')]
      .every((p) => !window.__opened(p))), 4000), 'nouvelle partie hors ligne');
    await t.page.getByRole('button', { name: 'Menu' }).click();
    await t.page.getByText('HEXCELLS', { exact: true }).waitFor({ timeout: 4000 });
  } finally {
    await resetNet();
    await t.browser.close();
  }
});

test('Lot 2.4 · rechargement : même plateau, mêmes vies et aides', async () => {
  const { t } = await start('hexsave');
  try {
    await (await setupHex(t, 'Moyen', true)).click();
    await t.page.locator('polygon[data-cell]').first().waitFor();
    await sleep(500);
    await play(t, 1);
    await net('mode=refuse&cut=1');
    await play(t, 3, 17);
    await flag(t, (await closed(t))[5]);
    await hint(t);
    await sleep(900); // l'indice surligne la case un instant, la sauvegarde est écrite sous 500 ms
    const before = await screen(t.page);
    assert.ok(await save(t, HEX_KEY), 'aucune sauvegarde Hexcells');
    await t.page.reload();
    await t.page.locator('polygon[data-cell]').first().waitFor({ timeout: 8000 });
    await sleep(900);
    assert.deepEqual(await screen(t.page), before);
  } finally {
    await resetNet();
    await t.browser.close();
  }
});

test('Lot 2.5 · 300 actions hors ligne puis retour : le serveur a exactement le même état', async (ctx) => {
  const { t } = await start('hexsync', 100);
  const guest = await account('hexguest');
  let socket;
  try {
    await (await setupHex(t, 'Difficile', true)).click();
    await t.page.locator('polygon[data-cell]').first().waitFor();
    await sleep(500);
    await play(t, 1);
    await until(async () => (await save(t, HEX_KEY))?.roomId, 5000);
    await net('mode=refuse&cut=1');
    await sleep(300);
    const cells = await closed(t);
    for (let i = 0; i < 300; i++) {
      await t.page.evaluate((key) => document.querySelector(`[data-cell="${key}"]`)
        .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })), cells[i % cells.length]);
    }
    await sleep(900);
    const offline = await save(t, HEX_KEY);
    const last = offline.log.at(-1).seq;
    await net('mode=ok');
    const back = Date.now();
    const synced = await until(async () => (await save(t, HEX_KEY))?.ackSeq >= last, 30000, 200);
    ctx.diagnostic(`MESURE hexcells resynchronisation : ${last} actions en ${Date.now() - back} ms`);
    assert.ok(last > 250, `journal trop court : ${last}`);
    assert.ok(synced, 'journal non acquitté par le serveur');
    assert.deepEqual((await toasts(t.page)).filter((x) => /Journal|ailleurs/.test(x)), []);

    // Passage en coop : le serveur vérifie l'empreinte puis renvoie sa propre vue à l'hôte.
    const before = await screen(t.page);
    socket = await connect(guest);
    let init;
    socket.on('hex:init_game', (data) => { init = data; });
    socket.emit('join_room', { roomId: (await save(t, HEX_KEY)).roomId, ...guest });
    assert.ok(await until(() => init, 8000), 'invité non accueilli : états différents');
    await sleep(1500);
    assert.deepEqual(await screen(t.page), before);
  } finally {
    socket?.close();
    await resetNet();
    await t.browser.close();
  }
});
