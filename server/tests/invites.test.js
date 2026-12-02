const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { registerAccountHandlers } = require('../handlers/accounts');
const { registerInviteHandlers, replayPendingRoomInvites } = require('../handlers/invites');
const { rooms, createRoom, deleteRoom } = require('../rooms');

const hostAccount = { pseudo: 'Alice', tag: 'ABCD' };
const guestAccount = { pseudo: 'Bob', tag: 'EFGH' };
const accKey = (pseudo, tag) => `${pseudo}#${tag}`;
const hostKey = accKey(hostAccount.pseudo, hostAccount.tag);
const guestKey = accKey(guestAccount.pseudo, guestAccount.tag);
const roomId = 'HEX001';
const ttlMs = 10_000;

beforeEach(() => rooms.clear());
afterEach(() => rooms.clear());

function createHexRoom(id = roomId) {
  return createRoom({ id, gameType: 'hexcells', kind: 'coop', game: { mode: 'infinite' } });
}

function setup() {
  let now = 100_000;
  const broadcasts = [];
  const io = {
    to: target => ({ emit: (event, payload) => broadcasts.push({ target, event, payload }) }),
  };
  const ctx = {
    accKey,
    accountSockets: new Map(),
    pendingRoomInvites: new Map(),
    roomInviteRate: new Map(),
    pendingFriendRequests: new Map(),
    sanitizePseudo: value => (typeof value === 'string' ? value.trim() : ''),
    now: () => now,
    inviteTtlMs: ttlMs,
    isValidAccount: ({ pseudo, tag }) => typeof pseudo === 'string' && !!pseudo
      && typeof tag === 'string' && tag.length === 4,
    isOnline: (pseudo, tag) => !!ctx.accountSockets.get(accKey(pseudo, tag))?.size,
    bindSocketToAccount(socket, pseudo, tag) {
      socket.userAccount = { pseudo, tag };
      const key = accKey(pseudo, tag);
      if (!ctx.accountSockets.has(key)) ctx.accountSockets.set(key, new Set());
      ctx.accountSockets.get(key).add(socket.id);
    },
    notifyFriendsAboutMe() {},
    db: {},
  };
  function connect(id, account) {
    const listeners = new Map();
    const emitted = [];
    const socket = {
      id,
      on: (event, handler) => listeners.set(event, handler),
      emit: (event, payload) => emitted.push({ event, payload }),
    };
    if (account) ctx.bindSocketToAccount(socket, account.pseudo, account.tag);
    registerInviteHandlers(io, socket, ctx);
    registerAccountHandlers(io, socket, ctx);
    return { socket, emitted, receive: (event, payload) => listeners.get(event)(payload) };
  }

  createHexRoom();
  return {
    ctx, broadcasts, connect,
    host: connect('hote', hostAccount),
    guest: connect('invite', guestAccount),
    advance: ms => { now += ms; },
  };
}

function invite(host, id = roomId, account = guestAccount) {
  host.receive('invite_friend', { roomId: id, friendPseudo: account.pseudo, friendTag: account.tag });
}

function respond(guest, event, id = roomId) {
  guest.receive(event, { roomId: id, fromPseudo: hostAccount.pseudo, fromTag: hostAccount.tag });
}

function receivedPayload(id = roomId, expiresInMs = ttlMs) {
  return {
    fromPseudo: hostAccount.pseudo, fromTag: hostAccount.tag, roomId: id,
    gameType: 'hexcells', roomKind: 'coop', mode: 'infinite', expiresInMs,
  };
}

function assertInviteError(client, reason) {
  assert.deepEqual(client.emitted, [{ event: 'room_invite_error', payload: { reason } }]);
}

test('invite_friend stocke l’invitation et la diffuse à tous les sockets du destinataire', () => {
  const { ctx, host, guest, connect, broadcasts } = setup();
  const secondGuest = connect('invite-2', guestAccount);

  invite(host, roomId, { pseudo: ' Bob ', tag: ' efgh ' });

  const { expiresInMs, ...storedPayload } = receivedPayload();
  assert.deepEqual(ctx.pendingRoomInvites, new Map([
    [guestKey, new Map([[`${hostKey}:${roomId}`, {
      ...storedPayload, ts: ctx.now(), expiresAt: ctx.now() + expiresInMs,
    }]])],
  ]));
  assert.deepEqual(host.emitted, [{
    event: 'room_invite_sent',
    payload: { friendPseudo: guestAccount.pseudo, friendTag: guestAccount.tag, roomId },
  }]);
  assert.deepEqual(broadcasts, [guest, secondGuest].map(({ socket }) => ({
    target: socket.id, event: 'room_invite_received', payload: receivedPayload(),
  })));
});

const rejectedInvites = [
  ['Not logged in', ({ connect }) => connect('anonyme'), roomId, guestAccount],
  ['Friend is offline', ({ host }) => host, roomId, { pseudo: 'Carole', tag: 'IJKL' }],
  ['Room not found', ({ host }) => host, 'absente', guestAccount],
  ["Can't invite yourself", ({ host }) => host, roomId, hostAccount],
];

for (const [reason, sender, id, account] of rejectedInvites) {
  test(`invite_friend refuse la demande avec « ${reason} »`, () => {
    const fixture = setup();
    const client = sender(fixture);

    invite(client, id, account);

    assertInviteError(client, reason);
    assert.equal(fixture.ctx.pendingRoomInvites.size, 0);
    assert.deepEqual(fixture.broadcasts, []);
  });
}

test('accept_room_invite supprime l’invitation et informe le destinataire et l’hôte', () => {
  const { ctx, host, guest, broadcasts } = setup();
  invite(host);
  broadcasts.length = 0;

  respond(guest, 'accept_room_invite');

  const payload = {
    roomId, gameType: 'hexcells', roomKind: 'coop', byPseudo: guestAccount.pseudo,
    byTag: guestAccount.tag,
  };
  assert.equal(ctx.pendingRoomInvites.has(guestKey), false);
  assert.deepEqual(guest.emitted, [{ event: 'room_invite_accepted', payload }]);
  assert.deepEqual(broadcasts, [{ target: host.socket.id, event: 'room_invite_accepted', payload }]);
});

test('accept_room_invite refuse une invitation introuvable', () => {
  const { guest, broadcasts } = setup();

  respond(guest, 'accept_room_invite');

  assertInviteError(guest, 'Invite not found');
  assert.deepEqual(broadcasts, []);
});

test('accept_room_invite retire l’invitation si la salle a été supprimée', () => {
  const { ctx, host, guest, broadcasts } = setup();
  invite(host);
  broadcasts.length = 0;
  deleteRoom(roomId);

  respond(guest, 'accept_room_invite');

  assertInviteError(guest, 'Room is no longer active');
  assert.equal(ctx.pendingRoomInvites.has(guestKey), false);
  assert.deepEqual(broadcasts, []);
});

test('decline_room_invite supprime l’invitation et informe l’hôte', () => {
  const { ctx, host, guest, broadcasts } = setup();
  invite(host);
  broadcasts.length = 0;

  respond(guest, 'decline_room_invite');

  assert.equal(ctx.pendingRoomInvites.has(guestKey), false);
  assert.deepEqual(guest.emitted, []);
  assert.deepEqual(broadcasts, [{
    target: host.socket.id, event: 'room_invite_declined',
    payload: { roomId, byPseudo: guestAccount.pseudo, byTag: guestAccount.tag },
  }]);
});

test('accept_room_invite refuse et supprime l’invitation dès la fin du TTL', () => {
  const { ctx, host, guest, broadcasts, advance } = setup();
  invite(host);
  broadcasts.length = 0;
  advance(ttlMs);

  respond(guest, 'accept_room_invite');

  assertInviteError(guest, 'Invite expired');
  assert.equal(ctx.pendingRoomInvites.has(guestKey), false);
  assert.deepEqual(broadcasts, []);
});

test('invite_friend accepte cinq envois par fenêtre de 30 secondes', () => {
  const { host, broadcasts, advance } = setup();
  for (let count = 0; count < 5; count++) invite(host);
  assert.deepEqual(host.emitted.map(({ event }) => event), Array(5).fill('room_invite_sent'));
  assert.equal(broadcasts.length, 5);
  host.emitted.length = 0;
  broadcasts.length = 0;

  advance(29_999);
  invite(host);

  assertInviteError(host, 'Too many invites, slow down');
  assert.deepEqual(broadcasts, []);

  advance(2);
  host.emitted.length = 0;
  invite(host);

  assert.deepEqual(host.emitted, [{
    event: 'room_invite_sent',
    payload: { friendPseudo: guestAccount.pseudo, friendTag: guestAccount.tag, roomId },
  }]);
  assert.equal(broadcasts.length, 1);
});

function prepareReplay(fixture) {
  const { ctx, host, advance } = fixture;
  const inactiveId = 'inactive';
  const validId = 'valide';
  invite(host);
  advance(ttlMs - 250);
  createHexRoom(inactiveId);
  invite(host, inactiveId);
  rooms.get(inactiveId).game = null;
  createHexRoom(validId);
  invite(host, validId);
  advance(250);
  assert.equal(ctx.pendingRoomInvites.get(guestKey).size, 3);
  return validId;
}

function assertReplay(fixture, client, validId) {
  assert.deepEqual(client.emitted, [{
    event: 'room_invite_received', payload: receivedPayload(validId, ttlMs - 250),
  }]);
  assert.deepEqual([...fixture.ctx.pendingRoomInvites.get(guestKey).keys()], [
    `${hostKey}:${validId}`,
  ]);
}

test('replayPendingRoomInvites rejoue les invitations valides et purge les autres', () => {
  const fixture = setup();
  const { ctx, guest, advance } = fixture;
  const validId = prepareReplay(fixture);

  replayPendingRoomInvites(guest.socket, guestKey, ctx.pendingRoomInvites, ctx.now());

  assertReplay(fixture, guest, validId);
  advance(ttlMs);
  guest.emitted.length = 0;
  replayPendingRoomInvites(guest.socket, guestKey, ctx.pendingRoomInvites, ctx.now());
  assert.deepEqual(guest.emitted, []);
  assert.equal(ctx.pendingRoomInvites.has(guestKey), false);
});

test('register_account rejoue seulement l’invitation valide sur le nouveau socket', t => {
  const fixture = setup();
  const { ctx, connect } = fixture;
  const validId = prepareReplay(fixture);
  const reconnecting = connect('reconnexion');
  // register_account fait appel au replay avec Date.now par défaut.
  t.mock.method(Date, 'now', ctx.now);

  reconnecting.receive('register_account', guestAccount);

  assert.deepEqual(reconnecting.socket.userAccount, guestAccount);
  assert.ok(ctx.accountSockets.get(guestKey).has(reconnecting.socket.id));
  assertReplay(fixture, reconnecting, validId);
});
