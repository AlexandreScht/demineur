// Coût au repos du plateau Hexcells (C10).
import fs from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { account, click, closed, home, launch, resetNet, setupHex, sleep } from './lib.mjs';

const cpu = () => Number(fs.readFileSync('/sys/fs/cgroup/cpu.stat', 'utf8').match(/usage_usec (\d+)/)[1]);

test('C10 · plateau Hexcells au repos : fond immobile, processeur libre', async (ctx) => {
  await resetNet();
  const t = await launch({ acc: await account('repos'), width: 1920, height: 1080 });
  try {
    await home(t);
    await sleep(800);
    await (await setupHex(t, 'Difficile')).click();
    await t.page.locator('polygon[data-cell]').first().waitFor();
    await sleep(1500);
    const cells = await closed(t);
    await click(t, cells[cells.length >> 1]);
    await sleep(2500);
    const before = cpu();
    await sleep(4000);
    const idle = Math.round((cpu() - before) / 4e4);
    ctx.diagnostic(`MESURE plateau Hexcells au repos : ${idle} % d’un cœur`);
    assert.equal(await t.page.evaluate(() => getComputedStyle(document.querySelector('.hex-board-bg')).animationName), 'none');
    assert.ok(idle < 30, `${idle} %`);
  } finally {
    await t.browser.close();
  }
});
