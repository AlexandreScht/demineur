// Hors ligne total. Page : réseau d'abord, la copie après 3 s ou en cas d'échec. /_next/static/ (noms à empreinte) :
// la copie d'abord. Rien d'autre n'est intercepté. Une page reçue ne remplace la copie hors ligne qu'une fois chargée ;
// les ressources des deux dernières versions de la page sont gardées.
const PAGES = 'deminor-page';
const STATIC = 'deminor-static-'; // suivi du numéro de version de la page
const COMMITTED = '/__committed'; // page servie hors ligne
const PENDING = '/__pending'; // page plus récente, pas encore chargée en entier
const TIMEOUT_MS = 3000;
const fromCopy = new Set(); // clients servis depuis la copie : leur chargement ne prouve rien sur la page en attente

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

async function generations() {
  return (await caches.keys()).filter((name) => name.startsWith(STATIC))
    .map((name) => Number(name.slice(STATIC.length))).sort((a, b) => b - a);
}

// Tout ce que la version courante demande est recopié dans sa génération, même s'il vient de la précédente.
async function asset(request) {
  const cache = await caches.open(STATIC + ((await generations())[0] ?? 1));
  const own = await cache.match(request, { ignoreVary: true });
  if (own) return own;
  const response = (await caches.match(request, { ignoreVary: true })) ?? (await fetch(request));
  if (response.ok) await cache.put(request, response.clone()).catch(() => {}); // quota plein : on sert quand même
  return response;
}

// Vrai si la page reçue diffère de la copie : elle attend, avec sa propre génération de ressources.
async function learn(response) {
  const pages = await caches.open(PAGES);
  const html = await response.clone().text();
  const committed = await pages.match(COMMITTED);
  if (committed && (await committed.text()) === html) {
    await pages.delete(PENDING);
    return false;
  }
  const pending = await pages.match(PENDING);
  if (!pending || (await pending.text()) !== html) {
    await pages.put(PENDING, response);
    const [last = 0] = await generations();
    await caches.open(STATIC + (last + 1));
  }
  return true;
}

// Met en cache toutes les ressources d'une page ; faux s'il en manque une : hors ligne, elle ne démarrerait pas.
async function complete(html) {
  const urls = new Set(html.match(/\/_next\/static\/[^"'\\\s)<>]+/g));
  try {
    for (const url of urls) if (!(await asset(new Request(url))).ok) return false;
    return true;
  } catch {
    return false;
  }
}

// Rend vrai si la page hors ligne est à jour ; sinon l'ancienne copie et ses ressources restent en place.
async function promote() {
  const pages = await caches.open(PAGES);
  let next = await pages.match(PENDING);
  if (!next && !(await pages.match(COMMITTED))) next = await fetch('/', { cache: 'no-cache' }); // première visite : page chargée sans nous
  if (next) {
    if (!next.ok || !(await complete(await next.clone().text()))) return false;
    await pages.put(COMMITTED, next);
    await pages.delete(PENDING);
  }
  await Promise.all((await generations()).slice(2).map((n) => caches.delete(STATIC + n)));
  return true;
}

// Réseau lent : la copie a été servie, la nouvelle version arrive après. On la met en cache en entier, puis on le dit.
async function adopt(clientId) {
  if (await promote()) (await self.clients.get(clientId))?.postMessage({ type: 'deminor:stale' });
}

async function page(event) {
  const committed = await (await caches.open(PAGES)).match(COMMITTED);
  const network = fetch(event.request).then(async (response) => (
    // Une copie impossible (quota) ne doit pas faire préférer l'ancienne page à celle reçue.
    { response, fresh: response.ok && (await learn(response.clone()).catch(() => false)) }
  ));
  if (!committed) return (await network).response;
  let timer;
  const first = await Promise.race([
    network.catch(() => null),
    new Promise((resolve) => { timer = setTimeout(resolve, TIMEOUT_MS, null); }),
  ]);
  clearTimeout(timer);
  // Redirection : le navigateur la suit ; la copie la masquerait à chaque visite.
  if (first && (first.response.ok || first.response.type === 'opaqueredirect')) return first.response;
  fromCopy.add(event.resultingClientId);
  event.waitUntil(network.then(({ fresh }) => fresh && adopt(event.resultingClientId)).catch(() => {}));
  return committed;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/_next/static/')) event.respondWith(asset(request));
  else if (request.mode === 'navigate' && url.pathname === '/') event.respondWith(page(event));
});

// La page est chargée, ressources et worker compris : elle devient la version hors ligne.
self.addEventListener('message', (event) => {
  if (event.data?.type !== 'deminor:ready') return;
  const done = fromCopy.has(event.source.id) ? Promise.resolve(true) : promote();
  event.waitUntil(done.then((ready) => ready && event.ports[0]?.postMessage(true)));
});
