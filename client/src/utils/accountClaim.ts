// Compte créé sur l'appareil, sans attendre le serveur : tag tiré ici avec l'alphabet du serveur, `claim` aléatoire.
// Tant que le serveur ne l'a pas confirmé, le `claim` reste dans `deminor:claims`. Sans DOM ni React : testé par node.
import type { Account } from './types';

export const ACCOUNTS_KEY = 'minesweeper_accounts';
export const ACTIVE_ACCOUNT_KEY = 'minesweeper_active_account';
const CLAIMS_KEY = 'deminor:claims';
export const TAG_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // server/index.js, sans 0/O/1/I

export const accountKey = (a: Account) => `${a.pseudo}#${a.tag}`;

/** `claim` en attente par compte (`pseudo#tag`). */
export type Claims = Record<string, string>;

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const draw = () => crypto.getRandomValues(new Uint8Array(1))[0] % TAG_ALPHABET.length;
const randomClaim = () => Array.from(crypto.getRandomValues(new Uint32Array(4)),
    (n) => n.toString(16).padStart(8, '0')).join('');

export function newAccount(pseudo: string, existing: Account[], index = draw): { account: Account; claim: string } {
    const used = new Set(existing.map(accountKey));
    let account: Account;
    do {
        account = { pseudo, tag: Array.from({ length: 4 }, () => TAG_ALPHABET[index()]).join('') };
    } while (used.has(accountKey(account)));
    return { account, claim: randomClaim() };
}

export function readClaims(storage: Store): Claims {
    try {
        const claims = JSON.parse(storage.getItem(CLAIMS_KEY) || '{}');
        return claims && typeof claims === 'object' ? claims : {};
    } catch {
        return {};
    }
}

export function writeClaims(storage: Store, claims: Claims) {
    if (Object.keys(claims).length) storage.setItem(CLAIMS_KEY, JSON.stringify(claims));
    else storage.removeItem(CLAIMS_KEY);
}

function move(storage: Store, from: string, to: string) {
    const value = storage.getItem(from);
    if (value === null) return;
    storage.setItem(to, value);
    storage.removeItem(from);
}

const same = (a: Account | null | undefined, b: Account) => !!a && accountKey(a) === accountKey(b);

/**
 * Le serveur a enregistré `sent` sous `reply` (autre tag s'il était pris) : la demande est retirée et, si le compte a
 * changé de nom, la liste, le compte actif, les sauvegardes et la marque de l'onglet le suivent. Sans effet la
 * seconde fois.
 */
export function confirmAccount(storage: Store, session: Store, sent: Account, reply: Account): Account {
    const account = { pseudo: reply.pseudo, tag: reply.tag };
    const from = accountKey(sent);
    const to = accountKey(account);
    const claims = readClaims(storage);
    delete claims[from];
    writeClaims(storage, claims);
    if (from === to) return account;
    const rename = (key: string, change: (value: unknown) => unknown) => {
        try {
            const value = JSON.parse(storage.getItem(key) || 'null');
            if (value) storage.setItem(key, JSON.stringify(change(value)));
        } catch { /* entrée illisible : laissée telle quelle */ }
    };
    rename(ACCOUNTS_KEY, (list) => (list as Account[]).map((a) => (same(a, sent) ? account : a)));
    rename(ACTIVE_ACCOUNT_KEY, (active) => (same(active as Account, sent) ? account : active));
    for (const prefix of ['deminor:local:v1:', 'deminor:hex:v1:']) move(storage, prefix + from, prefix + to);
    move(session, 'deminor:writer:' + from, 'deminor:writer:' + to);
    return account;
}
