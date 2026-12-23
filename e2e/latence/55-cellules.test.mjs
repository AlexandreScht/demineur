// Cases du Démineur sans framer-motion : entrée en CSS sans rien laisser actif, zoom au survol et à l'appui,
// ni l'un ni l'autre avec « réduire les animations ».
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { account, home, launch, resetNet, setupMs, sleep } from './lib.mjs';

const look = (cell) => cell.evaluate((e) => {
  const style = getComputedStyle(e);
  return { transform: style.transform, zIndex: style.zIndex, animation: style.animationName, inline: e.style.opacity };
});

async function board(reducedMotion) {
  await resetNet();
  const t = await launch({ acc: await account('cases') });
  await t.page.emulateMedia({ reducedMotion });
  await home(t);
  await sleep(800);
  await (await setupMs(t, 'Extrême')).click();
  await t.page.locator('[data-cell="34,19"]').waitFor();
  await sleep(1500);
  return t;
}

// Survol puis appui d'une case fermée, sans relâcher dessus (rien n'est ouvert).
async function hoverAndPress(t) {
  const cell = t.page.locator('[data-cell="3,3"]');
  const box = await cell.boundingBox();
  await t.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await sleep(400);
  const hover = await look(cell);
  await t.page.mouse.down();
  await sleep(400);
  const press = await look(cell);
  await t.page.mouse.move(2, 2);
  await t.page.mouse.up();
  return { hover, press };
}

test('cases : entrée en CSS, rien ne reste actif, zoom au survol et à l’appui', async () => {
  const t = await board('no-preference');
  try {
    const rest = await look(t.page.locator('[data-cell="3,3"]'));
    assert.deepEqual(rest, { transform: 'none', zIndex: 'auto', animation: 'cell-enter', inline: '' });
    const running = await t.page.evaluate(() => [...document.querySelectorAll('[data-cell]')]
      .reduce((n, e) => n + e.getAnimations().length, 0));
    assert.equal(running, 0, 'animations encore actives sur les cases');
    const { hover, press } = await hoverAndPress(t);
    assert.equal(hover.transform, 'matrix(1.06, 0, 0, 1.06, 0, 0)');
    assert.equal(hover.zIndex, '10');
    assert.equal(press.transform, 'matrix(0.94, 0, 0, 0.94, 0, 0)');
    assert.deepEqual(t.errors, []);
  } finally {
    await t.browser.close();
  }
});

test('cases : ni entrée ni zoom avec prefers-reduced-motion', async () => {
  const t = await board('reduce');
  try {
    const rest = await look(t.page.locator('[data-cell="3,3"]'));
    assert.equal(rest.animation, 'none');
    const { hover, press } = await hoverAndPress(t);
    assert.equal(hover.transform, 'none');
    assert.equal(press.transform, 'none');
  } finally {
    await t.browser.close();
  }
});
