// Service worker (public/sw.js) exécuté tel quel avec un réseau et des caches factices ; le navigateur réel est
// couvert par e2e/latence/70.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const ORIGIN = 'https://jeu.test';
const source = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
const path = (request) => new URL(typeof request === 'string' ? request : request.url, ORIGIN).pathname;
const html = (version) => `<script src="/_next/static/${version}.js"></script>`;

// Un navigateur : ses caches survivent à l'arrêt du service worker (`restart`), pas la mémoire de celui-ci.
function browser(network) {
  const stores = new Map();
  const messages = [];
  const open = (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const store = stores.get(name);
    return {
      match: async (request) => store.get(path(request))?.clone(),
      put: async (request, response) => { store.set(path(request), response); },
      delete: async (request) => store.delete(path(request)),
    };
  };
  const caches = {
    open: async (name) => open(name),
    keys: async () => [...stores.keys()],
    delete: async (name) => stores.delete(name),
    match: async (request) => {
      for (const name of stores.keys()) {
        const found = await open(name).match(request);
        if (found) return found;
      }
    },
  };
  const listeners = {};
  const restart = () => vm.runInNewContext(source, {
    self: {
      location: { origin: ORIGIN },
      addEventListener: (name, listener) => { listeners[name] = listener; },
      clients: { get: async (id) => ({ postMessage: (message) => messages.push([id, message.type]) }) },
    },
    caches, URL, setTimeout, clearTimeout,
    Request: class { constructor(url) { this.url = new URL(url, ORIGIN).href; } },
    fetch: async (request) => network(path(request)),
  });
  restart();
  let id = 0;
  const waits = [];
  const request = async (url, mode) => {
    let answer;
    listeners.fetch({
      request: { url: ORIGIN + url, method: 'GET', mode }, resultingClientId: `c${id}`,
      respondWith: (value) => { answer = value; }, waitUntil: (promise) => waits.push(promise),
    });
    return answer;
  };
  const visit = async () => { id++; return request('/', 'navigate'); };
  const ready = async () => {
    let done = false;
    listeners.message({
      data: { type: 'deminor:ready' }, source: { id: `c${id}` }, waitUntil: (promise) => waits.push(promise),
      ports: [{ postMessage: () => { done = true; } }],
    });
    await Promise.all(waits.splice(0));
    return done;
  };
  return { visit, asset: (url) => request(url, 'no-cors'), ready, restart, messages, settle: () => Promise.all(waits.splice(0)) };
}

// Site dont on change la version, coupable en entier ou ressource par ressource.
function site() {
  const state = { version: 'a', down: false, missing: new Set() };
  const network = (url) => {
    if (state.down) throw new TypeError('hors ligne');
    if (url === '/') return state.page?.() ?? new Response(html(state.version));
    return state.missing.has(url) ? new Response('', { status: 404 }) : new Response(`code ${url}`);
  };
  return { state, ...browser(network) };
}

async function offlineStarts({ state, visit, asset }, version) {
  state.down = true;
  assert.equal(await (await visit()).text(), html(version));
  assert.equal(await (await asset(`/_next/static/${version}.js`)).text(), `code /_next/static/${version}.js`);
  state.down = false;
}

test('première visite puis nouveau déploiement : la page hors ligne a toujours ses ressources', async () => {
  const s = site();
  assert.equal(await s.ready(), true);
  await offlineStarts(s, 'a');
  s.state.version = 'b';
  assert.equal(await (await s.visit()).text(), html('b'));
  await offlineStarts(s, 'a'); // b pas encore chargée
  s.state.version = 'b';
  await s.visit();
  assert.equal(await s.ready(), true);
  await offlineStarts(s, 'b');
});

test('nouvelle version incomplète : l’ancienne copie reste, même après plusieurs déploiements', async () => {
  const s = site();
  await s.ready();
  for (const version of ['b', 'c', 'd']) {
    s.state.version = version;
    s.state.missing.add(`/_next/static/${version}.js`);
    await s.visit();
    assert.equal(await s.ready(), false);
  }
  await offlineStarts(s, 'a');
});

test('service worker arrêté entre la page servie depuis la copie et son chargement : la version validée est complète', async () => {
  const s = site();
  await s.ready();
  s.state.version = 'b';
  await s.visit(); // b mise en attente, page fermée avant la fin du chargement
  s.state.down = true;
  await s.visit(); // copie de a
  await s.settle();
  s.restart(); // la mémoire « servi depuis la copie » est perdue
  assert.equal(await s.ready(), false, 'b ne peut pas être complétée hors ligne');
  await offlineStarts(s, 'a');
  assert.equal(await s.ready(), true);
});

test('redirection de la page : rendue au navigateur, jamais remplacée par la copie', async () => {
  const s = site();
  await s.ready();
  s.state.page = () => ({ ok: false, type: 'opaqueredirect', clone() { return this; } });
  assert.equal((await s.visit()).type, 'opaqueredirect');
  s.state.page = () => new Response('', { status: 503 });
  assert.equal(await (await s.visit()).text(), html('a'), 'panne du serveur : la copie');
});
