// Hors ligne total (lot 5.4) : page prête, puis client et serveur coupés, un rechargement reprend la partie et en
// génère une autre. Une nouvelle version déployée est servie au premier rechargement en ligne, même hors délai.
// Le client passe ici par le proxy (:3000) ; son port 3001 sert la « version b » du client (voir run.sh).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { account, launch, net, PAGE, resetNet, save, setupMs, sleep, timed, until } from './lib.mjs';

const { hostname } = new URL(process.env.PROXY_URL ?? 'http://proxy:3311');
const URL_ = `http://${hostname}:3000/`;
// Le service worker exige une origine sûre : le drapeau n'est pris en compte que par le Chromium complet (pas le
// « headless shell » que Playwright lance par défaut).
const secure = {
  channel: 'chromium', args: [`--unsafely-treat-insecure-origin-as-secure=${new URL(URL_).origin}`],
};
const offline = () => net('mode=refuse&cut=1&page=refuse&cutpage=1');
const build = (t) => t.page.evaluate(() => document.documentElement.dataset.build ?? 'a');
const ready = (t) => t.page.locator('html[data-offline-ready]').waitFor({ timeout: 30000 });
const opened = (t, key) => until(() => t.page.locator(`[data-cell="${key}"]`).evaluate((e) => window.__opened(e)), 8000);

// Prêt hors ligne, puis une partie Facile dont la case centrale est ouverte et enregistrée.
async function play(t) {
  await t.page.goto(URL_);
  await ready(t);
  await t.page.getByRole('button', { name: 'CHOISIR' }).first().click();
  await (await setupMs(t, 'Facile')).click();
  await t.page.locator('[data-cell="4,4"]').waitFor();
  assert.notEqual(await timed(t, '4,4'), null);
  assert.ok(await until(async () => (await save(t))?.roomId, 10000), 'partie non synchronisée');
  await sleep(800);
}

test('serveurs coupés : partie reprise au rechargement et nouveau plateau générable', async () => {
  await resetNet();
  const t = await launch({ acc: await account('total'), ...secure });
  try {
    await play(t);
    await offline();
    await t.page.reload();
    await t.page.locator('[data-cell="4,4"]').waitFor();
    assert.ok(await opened(t, '4,4'), 'partie non reprise');
    await t.page.getByTitle('Retour au menu').click();
    await (await setupMs(t, 'Difficile')).click();
    await t.page.locator('[data-cell="12,8"]').waitFor();
    assert.notEqual(await timed(t, '12,8'), null, 'pas de génération hors ligne');
    assert.deepEqual(t.errors, []);
  } finally {
    await resetNet();
    await t.browser.close();
  }
});

test('nouveau déploiement : servi au premier rechargement ; réseau lent : la page se met à jour ensuite', async () => {
  await resetNet();
  const t = await launch({ acc: await account('deploi'), ...secure });
  try {
    await play(t);
    await net('pageport=3001');
    await t.page.reload();
    await ready(t);
    assert.equal(await build(t), 'b', 'ancienne version servie après déploiement');
    await t.page.locator('[data-cell="4,4"]').waitFor();
    assert.ok(await opened(t, '4,4'), 'partie perdue au déploiement');

    await offline();
    await t.page.reload();
    await ready(t);
    assert.equal(await build(t), 'b', 'hors ligne : la nouvelle version');

    // Autre déploiement (retour à « a ») derrière un réseau lent : la copie s'affiche après 3 s, puis la page se
    // recharge seule sur la nouvelle version.
    await resetNet();
    await net('pagedelay=6000');
    // Aucune évaluation dans la page avant le second chargement : Playwright la fait compter comme un geste du joueur,
    // et la page proposerait alors de recharger au lieu de le faire seule.
    let loads = 0;
    t.page.on('load', () => { loads++; });
    await t.page.reload();
    assert.ok(await until(() => loads >= 2, 40000, 200), 'pas de rechargement automatique');
    await ready(t);
    assert.equal(await build(t), 'a', 'ancienne version conservée');
    await net('pagedelay=0');
    const caches = await t.page.evaluate(async () => (await window.caches.keys()).filter((k) => k.startsWith('deminor-static-')));
    assert.ok(caches.length <= 2, `${caches.length} versions gardées`);
    assert.deepEqual(t.errors, []);
  } finally {
    await resetNet();
    await t.browser.close();
  }
});
