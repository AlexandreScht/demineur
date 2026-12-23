// Compte créé chez le client (utils/accountClaim.ts) : tag et `claim` tirés localement, puis confirmation du serveur.
// Un tag refusé renomme tout ce que l'appareil garde sous l'ancien.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { confirmAccount, newAccount, readClaims, TAG_ALPHABET, writeClaims } from '../src/utils/accountClaim.ts';

const memory = (entries = {}) => {
    const map = new Map(Object.entries(entries));
    return {
        getItem: (key) => map.get(key) ?? null,
        setItem: (key, value) => map.set(key, String(value)),
        removeItem: (key) => map.delete(key),
        dump: () => Object.fromEntries(map),
    };
};

test('nouveau compte : tag de 4 caractères de l’alphabet du serveur et `claim` aléatoire, sans doublon local', () => {
    assert.equal(TAG_ALPHABET, 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789');
    const a = newAccount('Ada', []);
    const b = newAccount('Ada', [a.account]);
    assert.match(a.account.tag, /^[A-HJ-NP-Z2-9]{4}$/);
    assert.equal(a.account.pseudo, 'Ada');
    assert.match(a.claim, /^[0-9a-f]{32}$/);
    assert.notEqual(a.claim, b.claim);
    // Un tirage déjà utilisé par un compte local du même pseudo est refait.
    let calls = 0;
    const draws = [0, 0, 0, 0, 1, 1, 1, 1];
    const again = newAccount('Ada', [{ pseudo: 'Ada', tag: 'AAAA' }], () => draws[calls++]);
    assert.equal(again.account.tag, 'BBBB');
});

test('claims : lecture tolérante, clé retirée quand il n’y en a plus', () => {
    const storage = memory({ 'deminor:claims': 'pas du JSON' });
    assert.deepEqual(readClaims(storage), {});
    writeClaims(storage, { 'Ada#AB23': 'c' });
    assert.deepEqual(readClaims(storage), { 'Ada#AB23': 'c' });
    writeClaims(storage, {});
    assert.equal(storage.getItem('deminor:claims'), null);
});

const filled = () => ({
    storage: memory({
        minesweeper_accounts: JSON.stringify([{ pseudo: 'Ada', tag: 'AB23' }, { pseudo: 'Bob', tag: 'CCCC' }]),
        minesweeper_active_account: JSON.stringify({ pseudo: 'Ada', tag: 'AB23' }),
        'deminor:claims': JSON.stringify({ 'Ada#AB23': 'c1' }),
        'deminor:local:v1:Ada#AB23': '{"partie":1}',
        'deminor:hex:v1:Ada#AB23': '{"partie":2}',
    }),
    session: memory({ 'deminor:writer:Ada#AB23': 'onglet' }),
});

test('confirmé sous le même tag : seule la demande disparaît', () => {
    const { storage, session } = filled();
    const before = storage.dump();
    delete before['deminor:claims'];
    assert.deepEqual(confirmAccount(storage, session, { pseudo: 'Ada', tag: 'AB23' }, { pseudo: 'Ada', tag: 'AB23' }),
        { pseudo: 'Ada', tag: 'AB23' });
    assert.deepEqual(storage.dump(), before);
    assert.deepEqual(session.dump(), { 'deminor:writer:Ada#AB23': 'onglet' });
});

test('tag pris : liste, compte actif, sauvegardes et onglet suivent le nouveau tag', () => {
    const { storage, session } = filled();
    confirmAccount(storage, session, { pseudo: 'Ada', tag: 'AB23' }, { pseudo: 'Ada', tag: 'ZZZ9' });
    assert.deepEqual(storage.dump(), {
        minesweeper_accounts: JSON.stringify([{ pseudo: 'Ada', tag: 'ZZZ9' }, { pseudo: 'Bob', tag: 'CCCC' }]),
        minesweeper_active_account: JSON.stringify({ pseudo: 'Ada', tag: 'ZZZ9' }),
        'deminor:local:v1:Ada#ZZZ9': '{"partie":1}',
        'deminor:hex:v1:Ada#ZZZ9': '{"partie":2}',
    });
    assert.deepEqual(session.dump(), { 'deminor:writer:Ada#ZZZ9': 'onglet' });
    // Un second onglet qui reçoit la même réponse ne perd rien.
    const after = storage.dump();
    confirmAccount(storage, session, { pseudo: 'Ada', tag: 'AB23' }, { pseudo: 'Ada', tag: 'ZZZ9' });
    assert.deepEqual(storage.dump(), after);
});

test('pseudo retaillé par le serveur : les clés suivent aussi', () => {
    const { storage, session } = filled();
    confirmAccount(storage, session, { pseudo: 'Ada', tag: 'AB23' }, { pseudo: 'Adà', tag: 'AB23' });
    assert.equal(storage.getItem('deminor:local:v1:Adà#AB23'), '{"partie":1}');
    assert.equal(storage.getItem('deminor:local:v1:Ada#AB23'), null);
});
