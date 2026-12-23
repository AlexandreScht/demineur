// Versus joué chez le client (lot 6) : coupure, second onglet, « prêt » pendant une coupure, salon perdu.
// L'adversaire est un client direct sans moteur (états complets).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sleep, timed, toasts, until, click, net } from './lib.mjs';
import { ELSEWHERE, RTT, duel, html, load, openedCount, safe, spy } from './versus.mjs';

test('L6 · coupure de 3 s avec 5 coups, puis second onglet : une seule application, un seul pilote', async (ctx) => {
  const d = await duel({ name: 'cut', difficulty: 'Difficile' });
  const { t, log } = d;
  try {
    await d.go();
    await click(t, (await safe(d))[0]);
    assert.ok(await until(() => log.acks().at(-1)?.n === 1), 'premier coup confirmé');

    await net('mode=refuse&cut=1');
    await sleep(RTT);
    for (let i = 0; i < 5; i += 1) {
      const key = (await safe(d))[0];
      const ms = await timed(t, key);
      assert.ok(ms !== null && ms < 100, `coup ${i + 1} hors ligne ${ms} ms`);
    }
    await sleep(2000);
    const before = await html(t.page);
    const opened = await openedCount(t.page);
    await net('mode=ok');
    const ack = await until(() => (log.acks().at(-1)?.n === 6 ? log.acks().at(-1) : null), 20000);
    assert.ok(ack, `accusés ${JSON.stringify(log.acks())}`);
    await sleep(1000);
    assert.equal(await html(t.page), before, 'aucun changement visible au retour');
    assert.equal(ack.sum[5], opened, 'mêmes cases ouvertes côté serveur');
    assert.equal(ack.sum[3], 3, 'aucune vie perdue');
    ctx.diagnostic(`MESURE coupure Versus : 5 coups, ${opened} cases, accusé n=${ack.n}`);

    const second = await t.ctx.newPage();
    const other = spy(second);
    await load(t, second);
    await second.getByRole('button', { name: 'REPRENDRE' }).click();
    await t.page.getByText(ELSEWHERE).waitFor({ timeout: 10000 });
    assert.equal(await second.getByText(ELSEWHERE).count(), 0, 'le second onglet pilote');
    await second.locator('[data-cell]').first().waitFor();
    await sleep(RTT);
    await click(t, (await safe(d, 0, second))[0], second);
    assert.ok(await until(() => other.acks().at(-1)?.n === 7), 'coup du second onglet confirmé');
    const theirs = await openedCount(second);

    await t.page.getByRole('button', { name: 'Reprendre ici' }).click();
    await second.getByText(ELSEWHERE).waitFor({ timeout: 10000 });
    await t.page.getByText(ELSEWHERE).waitFor({ state: 'detached', timeout: 10000 });
    assert.ok(await until(async () => (await openedCount(t.page)) === theirs), 'état repris au serveur');
    await click(t, (await safe(d))[0]);
    assert.ok(await until(() => log.acks().at(-1)?.n === 8 && log.acks().at(-1).ok), 'coup après reprise confirmé');
    assert.deepEqual(t.errors, []);
  } finally {
    await d.end();
  }
});

test('L6 · « prêt » (Flash) pendant une coupure : réémis au retour', async () => {
  const d = await duel({ name: 'pret', style: 'Flash' });
  const { t, log } = d;
  try {
    await net('mode=refuse&cut=1');
    await sleep(RTT);
    await t.page.getByRole('button', { name: 'PRÊT', exact: true }).click();
    assert.ok(await until(async () => (await toasts(t.page)).some((s) => s.includes('Hors ligne'))));
    d.botReady();
    await sleep(1000);
    assert.equal(log.last('versus:start_sync_go'), undefined);
    await net('mode=ok');
    assert.ok(await until(() => log.last('versus:start_sync_go')?.local, 20000), 'départ sans second clic');
    await t.page.locator('[data-cell]').first().waitFor();
    assert.ok((await timed(t, (await safe(d))[0])) < 60);
    assert.deepEqual(t.errors, []);
  } finally {
    await d.end();
  }
});

test('L6 · salon disparu pendant une coupure : « Match terminé » et retour au menu', async () => {
  const d = await duel({ name: 'gone' });
  const { t } = d;
  try {
    await d.go();
    await net('mode=refuse&cut=1');
    d.bot.close();
    await sleep(34000); // délai de grâce des deux joueurs : la salle est détruite
    await net('mode=ok');
    assert.ok(await until(async () => (await toasts(t.page)).some((s) => s.includes('Match terminé')), 20000));
    await t.page.getByText('DÉMINEUR', { exact: true }).waitFor();
    assert.equal(await t.page.locator('[data-cell]').count(), 0);
    assert.deepEqual(t.errors, []);
  } finally {
    await d.end();
  }
});
