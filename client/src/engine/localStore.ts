import { createGame, replay } from './engine/msJournal.js';
import { loadSnapshot, snapshot } from './engine/compactBoard.js';
import { stateHash } from './engine/stateHash.js';
import { createHexGame, replayHex, serializeHex, restoreHex, hexHash } from './engine/hexRoom.js';
import { runTask } from './workerClient.ts';
import manifest from './manifest.json' with { type: 'json' };
import type { Action, Config, HexConfig, HexEngine, HexLocalGame, LocalEngine, LocalGame, SyncData } from './types';

export function localId(): string {
    return Array.from(crypto.getRandomValues(new Uint32Array(4)), (n) => n.toString(16).padStart(8, '0')).join('');
}

export function newGame(config: Config, writer: string): LocalGame {
    return {
        v: 1,
        engine: manifest.engineVersion,
        gameId: localId(),
        kind: 'ms',
        started: Date.now(),
        config,
        writer,
        roomId: null,
        ackSeq: 0,
        log: [],
    };
}

export function newHexGame(config: HexConfig, writer: string): HexLocalGame {
    const { mode, settings, infiniteOptions } = createHexGame(config);
    return {
        v: 1,
        engine: manifest.engineVersion,
        gameId: localId(),
        kind: 'hex',
        started: Date.now(),
        config: { mode, settings, infiniteOptions, seed: config.seed } as HexConfig,
        writer,
        roomId: null,
        ackSeq: 0,
        log: [],
    };
}

export const lastSeq = (data: SyncData) => data.log.at(-1)?.seq ?? data.base?.seq ?? 0;

export function append(data: LocalGame, game: LocalEngine, action: Omit<Action, 'seq' | 't'>) {
    const seq = lastSeq(data) + 1;
    data.log.push({ ...action, seq, t: Date.now() - data.started });
    if (data.log.length > 5000) {
        data.base = snapshot(game, seq);
        data.log = [];
    }
}

export async function recover(data: LocalGame): Promise<LocalEngine> {
    let game = createGame(data.config);
    if (data.base) loadSnapshot(game, data.base);
    let seq = data.base?.seq ?? 0;
    for (const action of data.log) {
        if (action.seq !== ++seq) throw new Error('Journal incomplet');
        if (action.k === 'r') game = createGame(data.config);
        else await replay(game, action);
    }
    // En coop, un ancien client enregistrait l'empreinte de l'écran, pas celle du journal arrêté au transfert.
    if (data.engine !== manifest.engineVersion && !data.coop && data.hash !== stateHash(game))
        throw new Error('Version incompatible');
    data.engine = manifest.engineVersion;
    return game as unknown as LocalEngine;
}

// Rejeu hors du fil principal quand c'est possible : un long Infini regénère de nombreux plateaux.
export async function recoverHex(data: HexLocalGame): Promise<HexEngine> {
    let seq = 0;
    for (const action of data.log) if (action.seq !== ++seq) throw new Error('Journal incomplet');
    const payload = { config: data.config, state: serializeHex(createHexGame(data.config)), actions: data.log };
    let game: HexEngine;
    try {
        const result = await runTask<{ state?: object; invalid?: string }>('hex:replay', payload);
        if (!result.state) throw new Error(result.invalid);
        game = restoreHex(data.config, result.state);
    } catch {
        game = createHexGame(data.config);
        for (const action of data.log) game = replayHex(game, action);
    }
    if (data.engine !== manifest.engineVersion && data.hash !== hexHash(game))
        throw new Error('Version incompatible');
    data.engine = manifest.engineVersion;
    return game;
}

export class LocalStore {
    key: string;
    kind: SyncData['kind'];
    storage: Storage;
    timer?: ReturnType<typeof setTimeout>;
    constructor(account: string, storage = localStorage, kind: SyncData['kind'] = 'ms') {
        this.kind = kind;
        this.storage = storage;
        this.key = this.keyOf(account);
    }
    // Une clé par jeu : la clé du Démineur est celle d'avant, un ancien client ignore l'autre.
    private keyOf(account: string) {
        return (this.kind === 'ms' ? 'deminor:local:v1:' : 'deminor:hex:v1:') + account;
    }
    /** Le compte a été renommé (tag refusé) et sa sauvegarde déplacée : les suivantes la suivent. */
    retarget(account: string) {
        this.key = this.keyOf(account);
    }
    read<D extends SyncData = LocalGame>(): D | null {
        try {
            const data = JSON.parse(this.storage.getItem(this.key) ?? 'null');
            return data?.v === 1 && data.kind === this.kind ? data : null;
        } catch {
            return null;
        }
    }
    schedule(save: () => void) {
        this.timer ??= setTimeout(save, 500);
    }
    cancel() {
        clearTimeout(this.timer);
        this.timer = undefined;
    }
    save(data: SyncData, game: LocalEngine | HexEngine) {
        this.cancel();
        const hash = this.kind === 'hex' ? hexHash(game as HexEngine) : stateHash(game as LocalEngine);
        this.storage.setItem(this.key, JSON.stringify({ ...data, hash }));
    }
    clear(data: SyncData) {
        this.cancel();
        if (this.read()?.gameId === data.gameId) this.storage.removeItem(this.key);
    }
}

/** Chaque jeu garde sa sauvegarde : au retour sur le compte, la plus récente reprend. */
export function latestSave(account: string, storage: Storage = localStorage): LocalStore | undefined {
    let best: LocalStore | undefined;
    let started = -1;
    for (const kind of ['ms', 'hex'] as const) {
        const store = new LocalStore(account, storage, kind);
        const data = store.read<SyncData>();
        if (data && data.started > started) [best, started] = [store, data.started];
    }
    return best;
}
