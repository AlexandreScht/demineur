// Outils communs : navigateur, réseau (proxy), mesures du clic à l'image.
import { chromium, devices } from 'playwright';
import { io } from 'socket.io-client';

export const PAGE = process.env.PAGE_URL ?? 'http://client:3000/';
export const SERVER = process.env.SERVER_URL ?? 'http://server:3005';
const CONTROL = process.env.PROXY_URL ?? 'http://proxy:3311';

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const net = (query) => fetch(`${CONTROL}/set?${query}`).then((r) => r.json());
export const resetNet = () => net('mode=ok&db=ok&rtt=0&page=ok&pagedelay=0&pageport=3000');

// Sondage : attend qu'une condition devienne vraie, sans durée fixe.
export async function until(condition, timeout = 15000, step = 50) {
  const start = Date.now();
  for (;;) {
    const value = await condition();
    if (value) return value;
    if (Date.now() - start > timeout) return null;
    await sleep(step);
  }
}

// Client Socket.IO direct (sans proxy) : comptes, partenaires de coop, mesures serveur.
export async function connect(account) {
  const socket = io(SERVER, { transports: ['websocket'], auth: { deltas: 1 }, forceNew: true });
  await new Promise((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('connect_error', reject);
  });
  if (account) socket.emit('register_account', account);
  return socket;
}

export const reply = (socket, event, payload, expected, timeout = 10000) => {
  const start = performance.now();
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ ms: null, data: null }), timeout);
    socket.once(expected, (data) => {
      clearTimeout(timer);
      resolve({ ms: performance.now() - start, data });
    });
    socket.emit(event, payload);
  });
};

export async function account(pseudo) {
  const socket = await connect();
  const { data } = await reply(socket, 'create_account', { pseudo }, 'account_created');
  socket.close();
  return data;
}

export async function launch({ mobile = false, acc, width = 1366, height = 768, args = [], channel } = {}) {
  const browser = await chromium.launch({ args, channel });
  const ctx = await browser.newContext(mobile ? { ...devices['Pixel 5'] } : { viewport: { width, height } });
  if (acc) {
    await ctx.addInitScript((a) => {
      if (!localStorage.getItem('minesweeper_accounts')) localStorage.setItem('minesweeper_accounts', JSON.stringify([a]));
    }, acc);
  }
  await ctx.addInitScript(() => {
    // Case « ouverte » : remplissage hexagonal hors thème fermé, ou fond ouvert d'une case carrée.
    window.__opened = (el) => Boolean(el) && (el.tagName === 'polygon'
      ? !/--tile/.test(el.getAttribute('fill'))
      : /bg-slate-800\/70|bg-rose-9/.test(el.className));
    // Du pointerdown à la première image où la case a changé.
    window.__watch = (key, kind, limit) => {
      let down;
      const el = () => document.querySelector(`[data-cell="${key}"]`);
      const state = (e) => (kind === 'open' ? window.__opened(e) : e.parentNode.children.length > 1);
      const before = state(el());
      addEventListener('pointerdown', (e) => { down ??= e.timeStamp; }, { capture: true, once: true });
      return new Promise((resolve) => {
        const start = performance.now();
        const tick = () => {
          const e = el();
          if (down && e && state(e) !== before) return requestAnimationFrame((now) => resolve(Math.round(now - down)));
          if (performance.now() - start > limit) return resolve(null);
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
    };
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  return { browser, ctx, page, errors, mobile };
}

export async function home(t, page = t.page) {
  await page.goto(PAGE);
  await page.getByRole('button', { name: 'CHOISIR' }).first().click();
  await page.getByText('DÉMINEUR', { exact: true }).waitFor();
}

export const click = (t, key, page = t.page) => {
  const cell = page.locator(`[data-cell="${key}"]`);
  return t.mobile ? cell.tap({ force: true, noWaitAfter: true }) : cell.click({ force: true, noWaitAfter: true });
};

// Latence d'une case : null si rien n'a changé avant `limit`.
export async function timed(t, key, kind = 'open', act = () => click(t, key), limit = 8000, page = t.page) {
  const watch = page.evaluate(([k, what, l]) => window.__watch(k, what, l), [key, kind, limit]);
  await sleep(60);
  await act();
  return watch;
}

// Du clic sur un bouton à l'apparition d'un sélecteur.
export async function appears(t, button, selector, limit = 8000) {
  const watch = t.page.evaluate(([s, l]) => new Promise((resolve) => {
    let down;
    addEventListener('pointerdown', (e) => { down ??= e.timeStamp; }, { capture: true, once: true });
    const start = performance.now();
    const tick = () => {
      if (down && document.querySelector(s)) return requestAnimationFrame((now) => resolve(Math.round(now - down)));
      if (performance.now() - start > l) return resolve(null);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }), [selector, limit]);
  await sleep(60);
  await button.click({ force: true, noWaitAfter: true });
  return watch;
}

export async function setupMs(t, difficulty = 'Difficile', infinite = false) {
  await t.page.getByText('DÉMINEUR', { exact: true }).click();
  await t.page.getByRole('radio', { name: infinite ? 'Infini' : 'Classique' }).click();
  await t.page.getByRole('button', { name: difficulty, exact: true }).click();
  return t.page.getByRole('button', { name: 'LANCER LA PARTIE' });
}

export async function setupHex(t, difficulty = 'Facile', infinite = false) {
  await t.page.getByText('HEXCELLS', { exact: true }).click();
  await t.page.getByRole('radio', { name: infinite ? 'Infini' : 'Classique' }).click();
  await t.page.getByRole('button', { name: difficulty, exact: true }).click();
  return t.page.getByRole('button', { name: 'LANCER LA PARTIE' });
}

export const save = (t, prefix = 'deminor:local:v1:', page = t.page) => page.evaluate((p) => {
  const key = Object.keys(localStorage).find((k) => k.startsWith(p));
  return key ? JSON.parse(localStorage.getItem(key)) : null;
}, prefix);

export function mines(board) {
  const bytes = Buffer.from(board.mines, 'base64');
  const set = new Set();
  for (let i = 0; i < board.rows * board.cols; i++) {
    if (bytes[i >> 3] & (1 << (i & 7))) set.add(`${i % board.cols},${Math.floor(i / board.cols)}`);
  }
  return set;
}

export const closed = (t, page = t.page) => page.evaluate(() => [...document.querySelectorAll('[data-cell]')]
  .filter((e) => !window.__opened(e) && !e.querySelector('svg')
    && !(e.tagName === 'polygon' && e.parentNode.children.length > 1))
  .map((e) => e.dataset.cell));

export const toasts = (page) => page.locator('[data-sonner-toast]').allInnerTexts();

export const median = (values) => {
  const sorted = values.filter((v) => v != null).sort((a, b) => a - b);
  return sorted.length ? sorted[sorted.length >> 1] : null;
};
