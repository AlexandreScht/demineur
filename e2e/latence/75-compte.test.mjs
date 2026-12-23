// Compte créé sur l'appareil (lot 5.3) : serveur absent, le joueur entre et joue tout de suite ; au retour le compte
// est enregistré, et si son tag a été pris entre-temps la partie le suit sous le nouveau.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  connect, launch, net, PAGE, reply, resetNet, save, setupMs, sleep, timed, until,
} from './lib.mjs';

const active = (t) => t.page.evaluate(() => JSON.parse(localStorage.getItem('minesweeper_active_account') ?? 'null'));
const keys = (t) => t.page.evaluate(() => Object.keys(localStorage));

test('serveur absent : en partie en moins de 5 s ; tag pris au retour : partie conservée sous le nouveau', async (ctx) => {
  await resetNet();
  await net('mode=refuse&cut=1');
  const t = await launch();
  let socket;
  try {
    const started = Date.now();
    await t.page.goto(PAGE);
    await t.page.getByPlaceholder('Pseudo', { exact: true }).fill('nouveau');
    await t.page.getByRole('button', { name: 'CRÉER' }).click();
    await (await setupMs(t, 'Difficile')).click();
    await t.page.locator('[data-cell="12,8"]').waitFor();
    assert.notEqual(await timed(t, '12,8'), null, 'premier clic sans effet');
    const elapsed = Date.now() - started;
    ctx.diagnostic(`MESURE compte hors ligne : première case ouverte ${elapsed} ms après le chargement`);
    assert.ok(elapsed < 5000, `${elapsed} ms`);
    const first = await active(t);
    assert.match(first.tag, /^[A-HJ-NP-Z2-9]{4}$/);
    await sleep(800);

    // Un autre prend ce tag pendant que le joueur est hors ligne.
    socket = await connect();
    const other = await reply(socket, 'create_account', { ...first, claim: randomUUID().replaceAll('-', '') }, 'account_created');
    assert.equal(other.data.tag, first.tag);

    await net('mode=ok');
    const renamed = await until(async () => {
      const now = await active(t);
      return now && now.tag !== first.tag && now;
    }, 15000, 200);
    assert.ok(renamed, 'compte non renommé');
    const key = `deminor:local:v1:nouveau#${renamed.tag}`;
    const synced = await until(async () => {
      const now = await save(t, key);
      return now && now.roomId && now.ackSeq >= now.log.at(-1).seq && now;
    }, 15000, 200);
    assert.ok(synced, 'partie non synchronisée sous le nouveau tag');
    assert.ok(!(await keys(t)).some((k) => k.endsWith(`#${first.tag}`)), 'clé de l’ancien tag restante');
    assert.equal(await t.page.evaluate(() => localStorage.getItem('deminor:claims')), null);
    const info = await until(async () => {
      const { data } = await reply(socket, 'fetch_accounts_info', [renamed], 'accounts_info');
      return data?.[0]?.currentRoomId === synced.roomId && data[0];
    }, 8000, 300);
    assert.ok(info && !info.notFound, 'compte absent de la base');
    // Le même plateau continue : la case ouverte hors ligne l'est toujours.
    assert.ok(await t.page.locator('[data-cell="12,8"]').evaluate((e) => window.__opened(e)));
    assert.deepEqual(t.errors, []);
  } finally {
    socket?.close();
    await resetNet();
    await t.browser.close();
  }
});
