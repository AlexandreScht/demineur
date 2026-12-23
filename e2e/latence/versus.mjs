// Outils des mesures Versus (60-*, 61-*) : salon créé dans le navigateur, adversaire direct, trames Socket.IO.
import assert from 'node:assert/strict';
import { account, closed, connect, launch, mines, net, resetNet, sleep, until, click } from './lib.mjs';

export const RTT = 600;
export const ELSEWHERE = 'Match ouvert dans un autre onglet';

// Trames Socket.IO de la page : ce que le navigateur envoie et reçoit réellement.
export function spy(page) {
  const log = { auth: null, sent: [], got: [] };
  const read = (list) => ({ payload }) => {
    const match = /^4([023])(\d*)(.*)$/s.exec(String(payload));
    if (!match) return;
    const [, type, id, body] = match;
    if (type === '0') { if (list === log.sent) log.auth = JSON.parse(body || '{}'); return; }
    const data = JSON.parse(body);
    list.push(type === '2' ? { event: data[0], data: data[1], id } : { ack: true, id, data: data[0] });
  };
  page.on('websocket', (ws) => {
    ws.on('framesent', read(log.sent));
    ws.on('framereceived', read(log.got));
  });
  log.last = (event) => log.got.findLast((f) => f.event === event)?.data;
  // Actions numérotées envoyées et accusés correspondants (les identifiants d'accusé repartent à chaque socket).
  log.played = () => log.sent.filter((f) => f.event === 'versus:play').flatMap((f) => f.data.actions.map((a) => a.n));
  log.acks = () => log.got.filter((f) => f.ack && typeof f.data === 'object' && f.data !== null && 'ok' in f.data && 'n' in f.data).map((f) => f.data);
  return log;
}

export async function load(t, page = t.page) {
  await page.goto(process.env.PAGE_URL ?? 'http://client:3000/');
  const select = page.getByRole('button', { name: 'CHOISIR' }).first();
  const home = page.getByText('DÉMINEUR', { exact: true });
  await select.or(home).first().waitFor();
  if (await select.isVisible()) await select.click();
  await home.waitFor();
}

// Salon créé dans le navigateur par l'assistant, adversaire direct.
export async function duel({
  name, game = 'Démineur', format = 'Manches', style = 'Full', difficulty = 'Facile', mobile = false, inLobby,
}) {
  await resetNet();
  const host = await account(`h${name}`);
  const rival = await account(`r${name}`);
  const t = await launch({ acc: host, mobile });
  if (mobile) await t.page.setViewportSize({ width: 360, height: 640 });
  const log = spy(t.page);
  let bot;
  const end = async () => {
    bot?.close();
    await resetNet();
    await t.browser.close();
  };
  const seen = {};
  let roomId;
  try {
    await net(`rtt=${RTT}`);
    await load(t);
    await sleep(RTT * 2);
    await t.page.getByRole('button', { name: /VERSUS/ }).click();
    for (const radio of [game, format, style]) {
      await t.page.getByRole('radio', { name: new RegExp(`^${radio}`) }).click();
      await t.page.getByRole('button', { name: 'Suivant' }).click();
    }
    await t.page.getByRole('button', { name: difficulty, exact: true }).click();
    await t.page.getByRole('button', { name: 'CRÉER LE SALON VERSUS' }).click();
    const code = t.page.locator('.room-code .select-all');
    await code.waitFor();
    roomId = (await code.innerText()).trim();

    bot = await connect(rival);
    bot.onAny((event, data) => { seen[event] = data; });
    bot.emit('versus:join_room', { roomId, pseudo: rival.pseudo, tag: rival.tag });
    if (inLobby) {
      await t.page.getByRole('button', { name: 'LANCER LE DUEL' }).waitFor();
      await inLobby(t);
    }
    await t.page.getByRole('button', { name: 'LANCER LE DUEL' }).click();
    const launched = await until(() => seen['versus:match_start'] && log.last('versus:match_start'), 30000);
    assert.ok(launched, `match lancé · adversaire ${Object.keys(seen)} · page ${log.got.slice(-6).map((f) => f.event ?? 'ack')}`);
    assert.ok(log.auth?.board, 'la page annonce son moteur');
  } catch (error) {
    await end();
    throw error;
  }
  const hex = game === 'Hexcells';
  const flash = style === 'Flash';
  const cellKey = (cell) => (hex ? `${cell.col},${cell.row}` : `${cell.x},${cell.y}`);
  const botReady = () => {
    const cell = seen['versus:match_start'].state.startCell;
    if (flash) bot.emit('versus:start_ready', { roomId });
    else if (hex) bot.emit('versus:hex_reveal', { roomId, col: cell.col, row: cell.row });
    else bot.emit('versus:ms_click', { roomId, x: cell.x, y: cell.y });
  };
  const go = async () => {
    botReady();
    if (flash) await t.page.getByRole('button', { name: 'PRÊT', exact: true }).click();
    else {
      const key = cellKey(log.last('versus:match_start').state.startCell);
      await click(t, key);
    }
    assert.ok(await until(() => log.last('versus:start_sync_go')?.local), 'départ avec le plateau local');
    await t.page.locator('[data-cell]').first().waitFor();
    await sleep(300);
  };
  const local = () => log.last('versus:start_sync_go').local;
  // Plateau `b` reçu : avec l'état de départ, ou par versus:board.
  const wire = (b = 0) => {
    if (b === 0) return local().wire;
    if (local().next?.b === b) return local().next.wire;
    return log.got.findLast((f) => f.event === 'versus:board' && f.data.b === b)?.data.wire;
  };
  return { t, log, bot, seen, roomId, host, go, botReady, local, wire, end, cellKey };
}

export const safe = async (d, b = 0, page = d.t.page) => {
  const bombs = mines(d.wire(b));
  // La case de départ ouverte garde son surlignage : son fond ne dit pas qu'elle l'est.
  const start = await page.evaluate(() => [...document.querySelectorAll('[data-cell]')]
    .filter((e) => e.classList.contains('bg-amber-400/25')).map((e) => e.dataset.cell));
  return (await closed(d.t, page)).filter((key) => !bombs.has(key) && !start.includes(key));
};
// Cases ouvertes après le go : celle de départ garde son surlignage, son fond ne dit pas qu'elle l'est.
export const openedCount = (page) => page.evaluate(() => [...document.querySelectorAll('[data-cell]')]
  .filter((e) => window.__opened(e) || e.classList.contains('bg-amber-400/25')).length);
export const html = (page, selector = '[data-cell]') => page.evaluate(
  (s) => [...document.querySelectorAll(s)].map((e) => e.outerHTML).join(''), selector);

// Du pointerdown à la première image où le rendu de `selector` a changé.
export async function changed(page, selector, act, limit = 8000) {
  const watch = page.evaluate(([s, l]) => new Promise((resolve) => {
    const read = () => [...document.querySelectorAll(s)].map((e) => e.outerHTML).join('');
    const before = read();
    let down;
    addEventListener('pointerdown', (e) => { down ??= e.timeStamp; }, { capture: true, once: true });
    const start = performance.now();
    const tick = () => {
      if (down && read() !== before) return requestAnimationFrame((now) => resolve(Math.round(now - down)));
      if (performance.now() - start > l) return resolve(null);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }), [selector, limit]);
  await sleep(60);
  await act();
  return watch;
}

// Note le délai entre le dernier pointerdown et le changement de plateau (annonce, ou couture de l'Infini).
export const watchBoard = (page, label, cells) => page.evaluate(([text, count]) => {
  let down;
  window.__gap = null;
  addEventListener('pointerdown', (e) => { down = e.timeStamp; }, { capture: true });
  new MutationObserver((_, observer) => {
    const done = count
      ? document.querySelectorAll('[data-cell]').length > count
      : [...document.querySelectorAll('[data-sonner-toast]')].some((e) => e.innerText.includes(text));
    if (!done) return;
    observer.disconnect();
    requestAnimationFrame((now) => { window.__gap = Math.round(now - down); });
  }).observe(document.body, { childList: true, subtree: true, characterData: true });
}, [label, cells]);

// Ouvre toutes les cases sûres du plateau `b` ; rend le délai du dernier coup au changement de plateau.
export async function solve(d, b) {
  const { page } = d.t;
  for (let i = 0; i < 200; i += 1) {
    const gap = await page.evaluate(() => window.__gap);
    if (gap !== null) return gap;
    const keys = await safe(d, b);
    if (!keys.length) break;
    await click(d.t, keys[0]);
    await sleep(40);
  }
  return until(() => page.evaluate(() => window.__gap), 3000);
}
