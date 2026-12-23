// Aucune commande de jeu en tampon hors ligne (B1), et reprise d'un salon Versus après rechargement.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  account, closed, connect, home, launch, net, reply, resetNet, setupHex, setupMs, sleep, timed, toasts, until,
} from './lib.mjs';

async function offline(pseudo) {
  await resetNet();
  const t = await launch({ acc: await account(pseudo) });
  await home(t);
  await sleep(1000);
  await net('mode=refuse&cut=1');
  await sleep(500);
  return t;
}

const createVersus = async (t) => {
  await t.page.getByText('VERSUS', { exact: true }).click();
  for (let i = 0; i < 3; i++) await t.page.getByRole('button', { name: 'Suivant' }).click();
  await t.page.getByRole('button', { name: 'CRÉER LE SALON VERSUS' }).click();
};

const saidOffline = (t) => until(async () => (await toasts(t.page)).some((x) => x.includes('Hors ligne')), 2000);

test('B1 · Hexcells lancé hors ligne : le Démineur en cours n’est pas remplacé au retour du réseau', async () => {
  const t = await offline('b1hex');
  try {
    await (await setupHex(t)).click();
    await sleep(1500);
    // Retour à l'accueil sans recharger (un rechargement viderait le tampon d'envoi) : partie ou réglages ouverts.
    if (await t.page.locator('polygon[data-cell]').count()) await t.page.getByRole('button', { name: 'Menu' }).click();
    else await t.page.getByRole('button', { name: 'Annuler' }).click();
    await (await setupMs(t, 'Difficile')).click();
    await t.page.locator('[data-cell]').first().waitFor();
    await timed(t, '12,8');
    await net('mode=ok');
    await sleep(7000);
    assert.equal(await t.page.locator('polygon[data-cell]').count(), 0, 'partie Hexcells tardive');
    assert.ok(await t.page.locator('[data-cell]').count() > 0, 'plateau Démineur disparu');
  } finally {
    await resetNet();
    await t.browser.close();
  }
});

test('B1 · salon Versus demandé hors ligne : « Hors ligne », rien d’envoyé plus tard', async () => {
  const t = await offline('b1vs');
  try {
    await createVersus(t);
    assert.ok(await saidOffline(t), `messages : ${await toasts(t.page)}`);
    await net('mode=ok');
    await sleep(7000);
    assert.equal(await t.page.getByText('Code du salon', { exact: true }).count(), 0, 'salon créé en différé');
  } finally {
    await resetNet();
    await t.browser.close();
  }
});

test('B1 · adhésion demandée hors ligne : « Hors ligne », pas d’entrée tardive dans la salle', async () => {
  await resetNet();
  const host = await account('b1host');
  const socket = await connect(host);
  const { data: roomId } = await reply(socket, 'create_room', { mode: 'classic', difficulty: 'easy', ...host }, 'room_created');
  const t = await offline('b1join');
  try {
    await t.page.getByLabel('Code de la salle').fill(roomId);
    await t.page.getByRole('button', { name: 'REJOINDRE', exact: true }).click();
    assert.ok(await saidOffline(t), `messages : ${await toasts(t.page)}`);
    await net('mode=ok');
    await sleep(7000);
    assert.equal((await closed(t)).length, 0, 'entrée tardive dans la salle');
  } finally {
    socket.close();
    await resetNet();
    await t.browser.close();
  }
});

test('reprise d’un salon Versus après rechargement : même joueur, jamais « FULL »', async () => {
  await resetNet();
  const t = await launch({ acc: await account('vsresume') });
  try {
    await home(t);
    await sleep(1000);
    await createVersus(t);
    await t.page.getByText('En attente d’un adversaire').or(t.page.getByText("En attente d'un adversaire")).waitFor();
    for (let i = 0; i < 2; i++) {
      await sleep(800);
      await t.page.reload();
      await t.page.getByRole('button', { name: 'REPRENDRE' }).click();
      await sleep(1500);
      assert.deepEqual((await toasts(t.page)).filter((x) => /FULL|STARTED/.test(x)), []);
      assert.equal(await t.page.getByText(/En attente d.un adversaire/).count(), 1, 'joueur fantôme dans le salon');
    }
  } finally {
    await t.browser.close();
  }
});
