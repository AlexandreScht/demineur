// Base de données lente ou redémarrée (C7, C8). En dernier : une base coupée peut abîmer le serveur.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { account, connect, net, reply, resetNet, sleep, until } from './lib.mjs';

test('C7 · base bloquée : les trois créations de salle répondent en moins de 200 ms', async (ctx) => {
  await resetNet();
  const me = await account('dblente');
  const socket = await connect(me);
  await sleep(500);
  try {
    await net('db=hold');
    const creations = [
      ['create_room', { mode: 'classic', difficulty: 'easy' }, 'room_created'],
      ['hex:create_room', { mode: 'classic', preset: 'easy' }, 'hex:room_created'],
      ['versus:create_room', { gameType: 'minesweeper', format: 'infinite', style: 'full', minesweeperConfig: { difficulty: 'easy' } }, 'versus:lobby_state'],
    ];
    const times = [];
    for (const [event, payload, expected] of creations) {
      times.push((await reply(socket, event, { ...payload, ...me }, expected, 3000)).ms);
    }
    ctx.diagnostic(`MESURE créations base bloquée : ${times.map((ms) => ms && Math.round(ms)).join(' · ')} ms`);
    assert.ok(times.every((ms) => ms !== null && ms < 200), `${times}`);
  } finally {
    socket.close();
    await resetNet();
  }
});

test('C8 · base redémarrée : create_account réussit sous 10 s sans redémarrer le serveur', async (ctx) => {
  await resetNet();
  await sleep(6000); // vide les requêtes restées en attente
  const socket = await connect();
  try {
    await net('db=refuse&cutdb=1');
    await sleep(2000);
    await net('db=ok');
    const restored = Date.now();
    const created = await until(async () => (await reply(socket, 'create_account', { pseudo: 'revenu' }, 'account_created', 1500)).data, 10000, 500);
    ctx.diagnostic(`MESURE base redémarrée : compte créé après ${created ? Date.now() - restored : null} ms`);
    assert.ok(created, 'la base n’est jamais reconnectée');
  } finally {
    socket.close();
    await resetNet();
  }
});
