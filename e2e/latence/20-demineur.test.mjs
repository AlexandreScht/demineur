// Démineur solo local : journal de synchronisation (sain, à préserver) et second onglet (B2).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  account, click, closed, home, launch, mines, net, PAGE, resetNet, save, setupMs, sleep, timed, toasts, until,
} from './lib.mjs';

const minesOf = async (t) => mines((await save(t)).log.find((action) => action.board).board);

test('journal Démineur : 300 actions hors ligne resynchronisées sans rejet', async (ctx) => {
  await resetNet();
  const acc = await account('mslong');
  await net('rtt=300');
  const t = await launch({ acc });
  try {
    await home(t);
    await sleep(1500);
    await (await setupMs(t, 'Extrême', true)).click();
    await t.page.locator('[data-cell]').first().waitFor();
    await sleep(1500);
    await click(t, '12,8');
    await sleep(2000);
    await net('mode=refuse&cut=1');
    const hidden = [...await minesOf(t)];
    const safe = (await closed(t)).filter((key) => !hidden.includes(key)).slice(0, 150);
    for (const key of safe) await t.page.evaluate((k) => document.querySelector(`[data-cell="${k}"]`)?.click(), key);
    for (let i = 0; i < 150; i++) {
      await t.page.evaluate((k) => document.querySelector(`[data-cell="${k}"]`)
        ?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })), hidden[i % hidden.length]);
    }
    await sleep(900);
    const offline = await save(t);
    await net('mode=ok');
    const back = Date.now();
    let now;
    await until(async () => {
      now = await save(t);
      return !now || now.ackSeq >= offline.log.at(-1).seq;
    }, 30000, 200);
    ctx.diagnostic(`MESURE démineur resynchronisation : ${offline.log.length} actions en ${Date.now() - back} ms (RTT 300)`);
    assert.ok(!now || now.ackSeq >= offline.log.at(-1).seq, `ackSeq ${now?.ackSeq}`);
    await sleep(1000);
    assert.deepEqual((await toasts(t.page)).filter((x) => /Journal|ailleurs/.test(x)), []);
  } finally {
    await resetNet();
    await t.browser.close();
  }
});

test('B2 · second onglet : « Reprendre ici » redonne la main après fermeture du premier', async (ctx) => {
  await resetNet();
  const acc = await account('deux');
  const t = await launch({ acc });
  try {
    await net('rtt=100');
    await home(t);
    await sleep(800);
    await (await setupMs(t, 'Difficile')).click();
    await t.page.locator('[data-cell]').first().waitFor();
    await sleep(800);
    await click(t, '12,8');
    await sleep(1500);
    const second = await t.ctx.newPage();
    await second.goto(PAGE);
    await second.getByRole('button', { name: 'CHOISIR' }).first().click();
    await second.locator('[data-cell]').first().waitFor();
    assert.ok(await until(async () => (await toasts(second)).some((x) => x.includes('ouverte ailleurs')), 8000));
    await t.page.close();
    const closedAt = Date.now();
    await second.getByRole('button', { name: 'Reprendre ici' }).click({ timeout: 2000 });
    const hidden = await minesOf({ page: second });
    const safe = (await closed(t, second)).filter((key) => !hidden.has(key));
    const ms = await timed(t, safe[4], 'open', () => click(t, safe[4], second), 3000, second);
    const elapsed = Date.now() - closedAt;
    ctx.diagnostic(`MESURE second onglet : case ouverte ${elapsed} ms après la fermeture du premier`);
    assert.notEqual(ms, null, 'second onglet inerte');
    assert.ok(elapsed < 3000, `${elapsed} ms`);
    // Le serveur accepte ce nouvel onglet : le journal est acquitté, sans nouveau refus.
    assert.ok(await until(async () => {
      const now = await save(t, 'deminor:local:v1:', second);
      return now && now.ackSeq >= now.log.at(-1).seq;
    }, 8000, 200), 'journal non acquitté');
  } finally {
    await resetNet();
    await t.browser.close();
  }
});
