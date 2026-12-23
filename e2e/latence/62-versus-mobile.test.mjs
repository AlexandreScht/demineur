// Versus au téléphone (360×640) : rien de flottant sur les boutons du salon, gestes tactiles, libellés de fin.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { closed, mines, sleep, until, click } from './lib.mjs';
import { duel, safe } from './versus.mjs';

// Boutons du salon recouverts par un bouton flottant visible.
const covered = (t) => t.page.evaluate(() => {
  const floating = [...document.querySelectorAll('.settings > button, .social-trigger')]
    .filter((e) => getComputedStyle(e).visibility !== 'hidden').map((e) => e.getBoundingClientRect());
  return [...document.querySelectorAll('.versus-lobby button')].filter((button) => {
    const a = button.getBoundingClientRect();
    return floating.some((b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1
      && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1);
  }).map((e) => e.innerText.trim());
});

test('360 px : salon dégagé, tap / double tap / appui long, fin de duel sur une ligne', async () => {
  let lobby;
  const d = await duel({ name: 'tel', mobile: true, inLobby: async (t) => { await sleep(800); lobby = await covered(t); } });
  const { t, log, bot, roomId } = d;
  try {
    assert.deepEqual(lobby, [], 'boutons du salon recouverts');
    await d.go();
    const cell = (key) => t.page.locator(`[data-cell="${key}"]`);
    const sent = () => log.sent.filter((f) => f.event === 'versus:play').flatMap((f) => f.data.actions)
      .map((a) => `${a.k} ${a.x},${a.y}${a.mark === undefined ? '' : ` ${a.mark}`}`);
    const bombs = mines(d.wire());

    const open = (await safe(d))[0];
    await click(t, open);
    assert.ok(await until(() => sent().includes(`o ${open}`)), 'tap : ouvrir');

    const [flag, held] = (await closed(t)).filter((key) => bombs.has(key));
    await click(t, flag);
    await sleep(80);
    await click(t, flag);
    assert.ok(await until(() => sent().includes(`f ${flag} 1`)), `double tap : drapeau · ${sent()}`);

    await cell(held).scrollIntoViewIfNeeded();
    const box = await cell(held).boundingBox();
    const cdp = await t.ctx.newCDPSession(t.page);
    const before = sent().length;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] });
    await sleep(700);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    const menu = t.page.getByRole('menu');
    await menu.waitFor();
    assert.equal(sent().length, before, 'l’appui long n’ouvre ni ne marque');
    await menu.getByRole('menuitemradio', { name: '?' }).or(menu.getByRole('menuitem', { name: '?' }))
      .or(menu.getByRole('button', { name: '?' })).first().tap();
    assert.ok(await until(() => sent().includes(`f ${held} 2`)), `menu « ? » · ${sent()}`);

    bot.emit('versus:forfeit', { roomId });
    const end = t.page.locator('.result-overlay');
    await end.getByText('VICTOIRE').waitFor();
    await sleep(600);
    const wrapped = await end.locator('.uppercase').evaluateAll((labels) => labels.filter((e) => {
      const range = document.createRange();
      range.selectNodeContents(e);
      return range.getClientRects().length > 1 || e.scrollWidth > e.clientWidth;
    }).map((e) => e.innerText));
    assert.deepEqual(wrapped, [], 'libellés sur deux lignes ou débordants');
    assert.deepEqual(t.errors, []);
  } finally {
    await d.end();
  }
});
