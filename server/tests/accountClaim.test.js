// Compte créé chez le client (pseudo, tag et `claim` aléatoire) puis enregistré à la connexion : le tag demandé est
// gardé s'il est libre, et la même demande rejouée rend le même compte (réponse perdue).
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

const rows = [];
let failure = null;
const taken = (pseudo, tag) => rows.some((r) => r.pseudo === pseudo && r.tag === tag);
require('../db').db = {
  insert: () => ({
    values: async ({ pseudo, tag }) => {
      await new Promise((resolve) => setImmediate(resolve));
      if (failure) throw failure;
      // Comme drizzle : le code Postgres est sur la cause de l'erreur.
      if (taken(pseudo, tag)) throw new Error('Failed query', { cause: Object.assign(new Error('dup'), { code: '23505' }) });
      rows.push({ pseudo, tag });
    },
  }),
};
const { registerAccountHandlers, CLAIM_TTL_MS } = require('../handlers/accounts');

let drawn = 0;
let now = 1000;
function connect() {
  const listeners = new Map();
  const replies = [];
  const socket = {
    on: (event, handler) => listeners.set(event, handler),
    emit: (event, payload) => replies.push([event, payload]),
  };
  registerAccountHandlers({}, socket, {
    sanitizePseudo: (p) => (typeof p === 'string' ? p.trim().slice(0, 32) : ''),
    generateTag: () => ['ZZZ2', 'ZZZ3', 'ZZZ4', 'ZZZ5'][drawn++ % 4],
    pendingFriendRequests: new Map(),
    now: () => now,
  });
  return async (data) => {
    replies.length = 0;
    await listeners.get('create_account')(data);
    return replies.at(-1);
  };
}

beforeEach(() => { rows.length = 0; failure = null; drawn = 0; now = 1000; });

const claim = (n) => `claim-${String(n).padStart(27, '0')}`;

test('le tag proposé est gardé s’il est libre', async () => {
  const reply = await connect()({ pseudo: ' Ada ', tag: 'AB23', claim: claim(1) });
  assert.deepEqual(reply, ['account_created', { pseudo: 'Ada', tag: 'AB23', claim: claim(1) }]);
  assert.deepEqual(rows, [{ pseudo: 'Ada', tag: 'AB23' }]);
});

test('tag pris : le serveur en tire un autre et le dit', async () => {
  rows.push({ pseudo: 'Ada', tag: 'AB23' });
  const reply = await connect()({ pseudo: 'Ada', tag: 'AB23', claim: claim(2) });
  assert.deepEqual(reply, ['account_created', { pseudo: 'Ada', tag: 'ZZZ2', claim: claim(2) }]);
  assert.equal(rows.length, 2);
});

test('même demande rejouée (réponse perdue, autre socket, en parallèle) : même compte, une seule ligne', async () => {
  const data = { pseudo: 'Ada', tag: 'AB23', claim: claim(3) };
  const [first, second] = await Promise.all([connect()(data), connect()(data)]);
  const third = await connect()(data);
  assert.deepEqual(first, second);
  assert.deepEqual(first, third);
  assert.equal(rows.length, 1);
});

test('après une heure, la demande n’est plus retenue', async () => {
  const data = { pseudo: 'Ada', tag: 'AB23', claim: claim(4) };
  await connect()(data);
  now += CLAIM_TTL_MS + 1;
  const reply = await connect()(data);
  assert.deepEqual(reply[1], { pseudo: 'Ada', tag: 'ZZZ2', claim: claim(4) });
});

test('erreur de base : `claim` rendu avec l’erreur, et la demande peut être refaite', async () => {
  const data = { pseudo: 'Ada', tag: 'AB23', claim: claim(5) };
  failure = new Error('base coupée');
  assert.deepEqual(await connect()(data), ['account_error', { reason: 'Server error', claim: claim(5) }]);
  failure = null;
  assert.deepEqual(await connect()(data), ['account_created', { pseudo: 'Ada', tag: 'AB23', claim: claim(5) }]);
});

test('sans tag, ou avec une demande mal formée : comportement d’avant', async () => {
  const create = connect();
  assert.deepEqual(await create({ pseudo: 'Ada' }), ['account_created', { pseudo: 'Ada', tag: 'ZZZ2' }]);
  for (const bad of [{ tag: 'ab23', claim: claim(6) }, { tag: 'AB230', claim: claim(6) }, { tag: 'AB23' },
    { tag: 'AB23', claim: 'court' }, { tag: 'AB23', claim: 'x'.repeat(65) }]) {
    const [event, reply] = await create({ pseudo: 'Bob', ...bad });
    assert.equal(event, 'account_created');
    assert.equal(reply.claim, undefined);
    assert.match(reply.tag, /^ZZZ/);
    rows.pop();
    drawn = 0;
  }
  assert.deepEqual(await create(null), ['account_error', { reason: 'Pseudo cannot be empty' }]);
});
