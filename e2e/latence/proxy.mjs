// Proxy TCP de test : ajoute de la latence, coupe ou bloque les liaisons sans toucher aux applications.
//   :3310 -> serveur de jeu (TARGET), :3312 -> base de données (DB_TARGET), contrôle HTTP sur :3311 :
//   /set?rtt=300&mode=ok|hold|refuse&cut=1&db=ok|hold|refuse&cutdb=1   (renvoie l'état, dont les compteurs)
//   /set?port=3006&cut=1 : autre instance du serveur derrière la même adresse (« serveur redémarré », sans salle).
//   :3000 -> pages du client (PAGE_TARGET) : page=ok|refuse&cutpage=1, pageport=3001 (« nouvelle version déployée »),
//   pagedelay=ms (réseau lent).
// mode=hold : les connexions restent ouvertes mais plus rien ne passe (Wi-Fi perdu sans fermeture).
import net from 'node:net';
import http from 'node:http';

const state = { rtt: 0, mode: 'ok', db: 'ok', page: 'ok', pagedelay: 0, accepted: 0 };
const links = { web: new Set(), db: new Set(), page: new Set() };
const mode = (kind) => (kind === 'web' ? state.mode : state[kind]);
const target = (value, fallback) => {
  const [host, port] = (value || fallback).split(':');
  return { host, port: Number(port) };
};

// Retarde chaque morceau de rtt/2, ordre conservé.
function pipe(from, to, kind) {
  let last = 0;
  from.on('data', (chunk) => {
    if (mode(kind) === 'hold') return;
    const delay = kind === 'web' ? state.rtt / 2 : kind === 'page' ? state.pagedelay / 2 : 0;
    const at = Math.max(last, Date.now() + delay);
    last = at;
    setTimeout(() => { if (!to.destroyed) to.write(chunk); }, at - Date.now());
  });
  from.on('close', () => setTimeout(() => to.destroy(), kind === 'web' ? state.rtt / 2 : 0));
  from.on('error', () => to.destroy());
}

function relay(kind, port, upstream) {
  net.createServer((client) => {
    client.on('error', () => {});
    if (mode(kind) === 'refuse') return client.destroy();
    if (kind === 'web') state.accepted++;
    links[kind].add(client);
    client.on('close', () => links[kind].delete(client));
    if (mode(kind) === 'hold') return client.on('data', () => {}); // acceptée, jamais servie (serveur en réveil)
    client.setNoDelay(true);
    const server = net.connect(upstream);
    server.setNoDelay(true);
    links[kind].add(server);
    server.on('close', () => links[kind].delete(server));
    client.pause();
    setTimeout(() => {
      pipe(client, server, kind);
      pipe(server, client, kind);
      client.resume();
    }, kind === 'web' ? state.rtt : 0); // poignée de main TCP
  }).listen(port, '0.0.0.0');
}

const web = target(process.env.TARGET, 'server:3005');
relay('web', 3310, web);
relay('db', 3312, target(process.env.DB_TARGET, 'db:5432'));
const page = target(process.env.PAGE_TARGET, 'client:3000');
relay('page', 3000, page);

http.createServer((req, res) => {
  const params = new URL(req.url, 'http://proxy').searchParams;
  if (params.has('rtt')) state.rtt = Number(params.get('rtt'));
  if (params.has('mode')) state.mode = params.get('mode');
  if (params.has('db')) state.db = params.get('db');
  if (params.has('port')) web.port = Number(params.get('port'));
  if (params.get('cut')) for (const socket of links.web) socket.destroy();
  if (params.get('cutdb')) for (const socket of links.db) socket.destroy();
  if (params.has('page')) state.page = params.get('page');
  if (params.has('pagedelay')) state.pagedelay = Number(params.get('pagedelay'));
  if (params.has('pageport')) page.port = Number(params.get('pageport'));
  if (params.get('cutpage') || params.has('pageport')) for (const socket of links.page) socket.destroy();
  res.end(JSON.stringify({ ...state, live: links.web.size }));
}).listen(3311, '0.0.0.0');
