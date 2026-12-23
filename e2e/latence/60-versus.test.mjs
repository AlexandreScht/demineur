// Versus joué chez le client (lot 6) : gestes, plateau suivant et couture Infini sans aller-retour.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { closed, mines, sleep, timed, toasts, until, click } from './lib.mjs';
import { RTT, changed, duel, safe, solve, watchBoard } from './versus.mjs';

test('L6 · Démineur : ouvrir, drapeau, scanner et plateau suivant sans aller-retour', async (ctx) => {
  const d = await duel({ name: 'ms' });
  const { t, log } = d;
  try {
    await d.go();
    const open = await timed(t, (await safe(d))[0]);
    const bombs = mines(d.wire());
    const bomb = (await closed(t)).find((key) => bombs.has(key));
    const flag = await changed(t.page, `[data-cell="${bomb}"]`,
      () => t.page.locator(`[data-cell="${bomb}"]`).click({ button: 'right', force: true, noWaitAfter: true }));
    // Deux barres d'outils (bureau et mobile) : la visible.
    await t.page.getByTitle('Scanner une case : révèle si elle est minée').filter({ visible: true }).first().click();
    const target = (await safe(d))[0] ?? (await closed(t))[0];
    const scan = await changed(t.page, `[data-cell="${target}"]`, () => click(t, target));
    await watchBoard(t.page, 'Plateau #2', 0);
    const board = await solve(d, 0);
    assert.ok(await until(() => d.wire(1)), 'plateau 2 reçu');
    const next = (await safe(d, 1))[0];
    const first = await timed(t, next);
    ctx.diagnostic(`MESURE versus Démineur à ${RTT} ms : ouvrir ${open} · drapeau ${flag} · scanner ${scan}`
      + ` · plateau suivant ${board} · 1er coup du plateau 2 ${first} ms`);
    for (const [label, ms, max] of [['ouvrir', open, 60], ['drapeau', flag, 60], ['scanner', scan, 60],
      ['plateau', board, 150], ['coup suivant', first, 60]]) {
      assert.ok(ms !== null && ms < max, `${label} ${ms} ms`);
    }
    const sent = log.played();
    assert.ok(await until(() => log.acks().at(-1)?.n === sent.at(-1)), 'tout est confirmé');
    assert.equal(log.acks().at(-1).sum[1], 1, 'un plateau terminé côté serveur');
    assert.deepEqual(t.errors, []);
  } finally {
    await d.end();
  }
});

test('L6 · Démineur Infini : couture sans aller-retour', async (ctx) => {
  const d = await duel({ name: 'inf', format: 'Infini' });
  const { t, log } = d;
  try {
    await d.go();
    const count = await t.page.locator('[data-cell]').count();
    await watchBoard(t.page, '', count);
    const stitch = await solve(d, 0);
    ctx.diagnostic(`MESURE couture Infini à ${RTT} ms : ${stitch} ms`);
    assert.ok(stitch !== null && stitch < 150, `couture ${stitch} ms · ${JSON.stringify({
      count, cells: await t.page.locator('[data-cell]').count(), left: (await safe(d, 0)).length, errors: t.errors,
      toasts: await toasts(t.page), ack: log.acks().at(-1), played: log.played().length })}`);
    assert.ok(await until(async () => (await t.page.locator('[data-cell]').count()) === count, 8000), 'fin du glissement');
    await sleep(300);
    const ms = await timed(t, (await safe(d, 1))[0]);
    assert.ok(ms !== null && ms < 60, `coup après couture ${ms} ms`);
    const sent = log.played();
    assert.ok(await until(() => log.acks().at(-1)?.n === sent.at(-1) && log.acks().at(-1).ok));
    assert.deepEqual(t.errors, []);
  } finally {
    await d.end();
  }
});

test('L6 · Hexcells : ouvrir, marquer et aide sans aller-retour', async (ctx) => {
  const d = await duel({ name: 'hex', game: 'Hexcells' });
  const { t, log } = d;
  try {
    await d.go();
    const { rows } = d.wire();
    const bombs = Buffer.from(d.wire().mines, 'base64');
    const isMine = (key) => {
      const [col, row] = key.split(',').map(Number);
      const i = col * rows + row;
      return Boolean(bombs[i >> 3] & (1 << (i & 7)));
    };
    const cells = () => closed(t);
    const open = await timed(t, (await cells()).find((key) => !isMine(key)));
    const bomb = (await cells()).find(isMine);
    const mark = await timed(t, bomb, 'mark',
      () => t.page.locator(`[data-cell="${bomb}"]`).click({ button: 'right', force: true, noWaitAfter: true }));
    const hint = await changed(t.page, 'g:has(> [data-cell])',
      () => t.page.getByTitle('Révèle ou marque une cellule logiquement déductible').filter({ visible: true }).first()
        .click({ noWaitAfter: true }));
    ctx.diagnostic(`MESURE versus Hexcells à ${RTT} ms : ouvrir ${open} · marquer ${mark} · aide ${hint} ms`);
    for (const [label, ms] of [['ouvrir', open], ['marquer', mark], ['aide', hint]]) {
      assert.ok(ms !== null && ms < 60, `${label} ${ms} ms`);
    }
    const sent = log.played();
    assert.equal(sent.length, 3);
    assert.ok(await until(() => log.acks().at(-1)?.n === 3 && log.acks().at(-1).ok));
    assert.deepEqual(t.errors, []);
  } finally {
    await d.end();
  }
});
