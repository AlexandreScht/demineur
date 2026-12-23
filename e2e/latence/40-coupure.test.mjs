// Coupure silencieuse (C6) : détectée vite, sans fausse coupure sur un réseau lent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { account, home, launch, net, resetNet, setupMs, sleep, until } from './lib.mjs';

async function inGame(pseudo, rtt) {
  await resetNet();
  const acc = await account(pseudo);
  await net(`rtt=${rtt}`);
  const t = await launch({ acc });
  await home(t);
  await sleep(500 + rtt * 3);
  await (await setupMs(t, 'Difficile')).click();
  await t.page.locator('[data-cell]').first().waitFor();
  const badge = () => t.page.locator('.connection').first().innerText().catch(() => '');
  assert.ok(await until(async () => /\d+ ms/.test(await badge()), 15000), 'badge de connexion');
  return { t, badge };
}

test('C6 · coupure silencieuse détectée en moins de 13 s, puis reconnexion', async (ctx) => {
  const { t, badge } = await inGame('silence', 100);
  try {
    await net('mode=hold');
    const cut = Date.now();
    const seen = await until(async () => /Hors ligne/.test(await badge()), 60000, 100);
    const detected = seen ? Date.now() - cut : null;
    await net('mode=ok');
    const back = Date.now();
    const online = await until(async () => /\d+ ms/.test(await badge()), 45000, 100);
    ctx.diagnostic(`MESURE coupure silencieuse : détectée ${detected} ms · reconnecté ${online ? Date.now() - back : null} ms`);
    assert.ok(detected !== null && detected < 13000, `détection ${detected} ms`);
    assert.ok(online && Date.now() - back < 15000, 'reconnexion');
  } finally {
    await resetNet();
    await t.browser.close();
  }
});

test('C6 · réseau à 800 ms d’aller-retour : aucune fausse coupure', async () => {
  const { t, badge } = await inGame('lent', 800);
  try {
    const { accepted } = await net('mode=ok');
    const start = Date.now();
    while (Date.now() - start < 30000) {
      assert.doesNotMatch(await badge(), /Hors ligne/);
      await sleep(250);
    }
    assert.equal((await net('mode=ok')).accepted, accepted, 'connexions recréées');
  } finally {
    await resetNet();
    await t.browser.close();
  }
});
