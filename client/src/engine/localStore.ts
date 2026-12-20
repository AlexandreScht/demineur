import { createGame, replay } from './engine/msJournal.js';
import { loadSnapshot, snapshot } from './engine/compactBoard.js';
import { stateHash } from './engine/stateHash.js';
import manifest from './manifest.json' with { type: 'json' };
import type { Action, Config, LocalEngine, LocalGame } from './types';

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

export const lastSeq = (data: LocalGame) => data.log.at(-1)?.seq ?? data.base?.seq ?? 0;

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
    if (data.engine !== manifest.engineVersion && data.hash !== stateHash(game))
        throw new Error('Version incompatible');
    data.engine = manifest.engineVersion;
    return game as unknown as LocalEngine;
}

export class LocalStore {
    key: string;
    storage: Storage;
    timer?: ReturnType<typeof setTimeout>;
    constructor(account: string, storage = localStorage) {
        this.key = 'deminor:local:v1:' + account;
        this.storage = storage;
    }
    read(): LocalGame | null {
        try {
            const data = JSON.parse(this.storage.getItem(this.key) ?? 'null');
            return data?.v === 1 && data.kind === 'ms' ? data : null;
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
    save(data: LocalGame, game: LocalEngine) {
        this.cancel();
        this.storage.setItem(this.key, JSON.stringify({ ...data, hash: stateHash(game) }));
    }
    clear(data: LocalGame) {
        this.cancel();
        if (this.read()?.gameId === data.gameId) this.storage.removeItem(this.key);
    }
}
