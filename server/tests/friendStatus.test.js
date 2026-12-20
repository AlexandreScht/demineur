const { test } = require('node:test');
const assert = require('node:assert/strict');
const { offlineStatus, friendStatusFromRow, friendStatusesFromRows } = require('../friendStatus');

const row = (pseudo, tag, extra = {}) => ({
  pseudo, tag, currentRoomId: null, gameMode: null, gameDifficulty: null, gameLevel: null, ...extra,
});

function deps({ online = [], rooms = {} } = {}) {
  return {
    isOnline: (p, t) => online.includes(`${p}#${t}`),
    getLiveRoom: id => rooms[id] || null,
  };
}

test('compte introuvable : statut hors ligne avec notFound', () => {
  assert.deepEqual(friendStatusFromRow('Ana', 'AAAA', undefined, deps()), {
    pseudo: 'Ana', tag: 'AAAA', online: false, inGame: false, gameMode: null, gameDifficulty: null,
    gameLevel: null, roomId: null, gameType: null, roomKind: null, notFound: true,
  });
});

test('offlineStatus (repli d’erreur) n’ajoute pas notFound', () => {
  assert.equal('notFound' in offlineStatus('Ana', 'AAAA'), false);
});

test('en ligne dans une salle vivante : détails de la partie exposés', () => {
  const r = row('Ana', 'AAAA', { currentRoomId: 'R1', gameMode: 'classic', gameDifficulty: 'easy', gameLevel: 3 });
  const status = friendStatusFromRow('Ana', 'AAAA', r, deps({
    online: ['Ana#AAAA'],
    rooms: { R1: { gameType: 'hexcells', kind: 'versus' } },
  }));

  assert.deepEqual(status, {
    pseudo: 'Ana', tag: 'AAAA', online: true, inGame: true, gameMode: 'classic', gameDifficulty: 'easy',
    gameLevel: 3, roomId: 'R1', gameType: 'hexcells', roomKind: 'versus',
  });
});

test('salle vivante sans gameType ni kind : null', () => {
  const r = row('Ana', 'AAAA', { currentRoomId: 'R1' });
  const status = friendStatusFromRow('Ana', 'AAAA', r, deps({ online: ['Ana#AAAA'], rooms: { R1: {} } }));

  assert.equal(status.inGame, true);
  assert.equal(status.gameType, null);
  assert.equal(status.roomKind, null);
});

test('hors ligne avec un currentRoomId périmé : pas en jeu', () => {
  const r = row('Ana', 'AAAA', { currentRoomId: 'R1', gameMode: 'classic', gameLevel: 2 });
  const status = friendStatusFromRow('Ana', 'AAAA', r, deps({ rooms: { R1: { gameType: 'minesweeper' } } }));

  assert.equal(status.online, false);
  assert.equal(status.inGame, false);
  assert.equal(status.roomId, null);
  assert.equal(status.gameMode, null);
  assert.equal(status.gameLevel, null);
});

test('en ligne mais salle disparue : pas en jeu', () => {
  const r = row('Ana', 'AAAA', { currentRoomId: 'GONE' });
  const status = friendStatusFromRow('Ana', 'AAAA', r, deps({ online: ['Ana#AAAA'] }));

  assert.equal(status.online, true);
  assert.equal(status.inGame, false);
  assert.equal(status.roomId, null);
});

test('friendStatusesFromRows conserve l’ordre des comptes, ignore les lignes en trop et marque les absents', () => {
  const accounts = [
    { pseudo: 'Bob', tag: 'BBBB' },
    { pseudo: 'Ana', tag: 'AAAA' },
    { pseudo: 'Zed', tag: 'ZZZZ' },
  ];
  const rows = [
    row('Ana', 'AAAA'),
    row('Ana', 'XXXX', { currentRoomId: 'R1' }), // même pseudo, autre tag : non demandé
    row('Bob', 'BBBB', { currentRoomId: 'R1', gameMode: 'infinite', gameDifficulty: 'hard', gameLevel: 7 }),
  ];

  const statuses = friendStatusesFromRows(accounts, rows, deps({
    online: ['Bob#BBBB', 'Ana#XXXX'],
    rooms: { R1: { gameType: 'minesweeper', kind: 'coop' } },
  }));

  assert.deepEqual(statuses.map(s => `${s.pseudo}#${s.tag}`), ['Bob#BBBB', 'Ana#AAAA', 'Zed#ZZZZ']);
  assert.equal(statuses[0].inGame, true);
  assert.equal(statuses[0].roomId, 'R1');
  assert.equal(statuses[0].gameLevel, 7);
  assert.equal(statuses[1].online, false);
  assert.equal(statuses[1].inGame, false);
  assert.equal(statuses[2].notFound, true);
});

test('friendStatusesFromRows : liste vide', () => {
  assert.deepEqual(friendStatusesFromRows([], [row('Ana', 'AAAA')], deps()), []);
});
