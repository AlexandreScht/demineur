// Partie Hexcells tenue par le client : mêmes événements `hex:*` que le serveur, sans aller-retour. La
// génération (premier clic, niveau suivant) passe par le worker ; les actions reçues entre-temps attendent leur tour.
import {
    createHexGame, restartGame, revealCell, nextLevel, hintResult, updatePayload, endPayload, buildHexInitPayload,
    serializeHex, restoreHex, levelSeed,
} from './engine/hexRoom.js';
import { localId, lastSeq } from './localStore.ts';
import { runTask } from './workerClient.ts';
import type { HexAction, HexEngine, HexLocalGame } from './types';

export type HexPayload = { roomId?: string; col?: number; row?: number; mark?: number };
type Listener = (payload: never) => void;
type Revealed = ReturnType<typeof revealCell>;
type NextBoard = { board?: object } | null;

export class LocalHexRoom {
    game: HexEngine;
    data: HexLocalGame;
    by?: string;
    generate = runTask;
    busy = false;
    changed: (urgent: boolean) => void = () => {};
    private page: (name: string, payload?: unknown) => void;
    private listeners = new Map<string, Set<Listener>>();
    private queue: Promise<unknown> = Promise.resolve();
    private controller = new AbortController();
    private next?: { seed: string; result: Promise<NextBoard> };

    constructor(data: HexLocalGame, page: (name: string, payload?: unknown) => void, restored?: HexEngine) {
        this.data = data;
        this.page = page;
        this.game = restored ?? createHexGame(data.config);
    }

    on(name: string, listener: Listener) {
        if (!this.listeners.has(name)) this.listeners.set(name, new Set());
        this.listeners.get(name)!.add(listener);
    }

    off(name: string, listener: Listener) {
        this.listeners.get(name)?.delete(listener);
    }

    // L'écran de jeu d'abord (il applique la vue), la page ensuite (elle monte l'écran au premier init).
    emit = (name: string, payload?: unknown) => {
        for (const listener of this.listeners.get(name) ?? []) listener(payload as never);
        this.page(name, payload);
    };

    init() {
        this.emit('hex:init_game', buildHexInitPayload(this.data.roomId ?? '', this.game, 'P1'));
        this.warmNext();
    }

    warmNext() {
        if (this.game.mode !== 'infinite' || this.game.state === 'lost' || this.data.coop) return;
        const seed = levelSeed(this.game)!;
        if (this.next?.seed === seed) return;
        const result = this.generate<NextBoard>(
            'hex:nextBoard',
            { config: this.data.config, seed },
            this.controller.signal,
        ).catch(() => null); // calculé sur place au moment voulu
        this.next = { seed, result };
    }

    stop() {
        this.controller.abort();
        this.controller = new AbortController();
        this.next = undefined;
        this.queue = Promise.resolve();
        this.busy = false;
    }

    handle(event: string, payload: HexPayload = {}): Promise<boolean> {
        if (event === 'hex:resync') {
            this.emit('hex:update', updatePayload(this.game, false));
            return Promise.resolve(true);
        }
        if (event === 'hex:restart') {
            this.restart();
            return Promise.resolve(true);
        }
        const { signal } = this.controller;
        const result = this.queue.then(() => !signal.aborted && this.apply(event, payload, signal));
        this.queue = result.catch(() => {});
        return result;
    }

    restart() {
        this.stop();
        const seed = localId();
        this.game = restartGame(this.game, seed);
        this.record({ k: 'r', s: seed });
        this.init();
        this.changed(true);
    }

    private record(action: Omit<HexAction, 'seq' | 't'>) {
        this.data.log.push({ ...action, seq: lastSeq(this.data) + 1, t: Date.now() - this.data.started });
    }

    private async apply(event: string, { col, row, mark }: HexPayload, signal: AbortSignal): Promise<boolean> {
        if (event === 'hex:flag') {
            const marked = this.game.toggleFlag(col!, row!, mark);
            if (!marked) return false;
            this.record({ k: 'f', col, row, m: marked.flagged ? 1 : marked.questioned ? 2 : 0 });
            this.emit('hex:update', updatePayload(this.game, false));
            this.changed(false);
            return true;
        }
        if (event === 'hex:hint') {
            const hint = hintResult(this.game);
            if (!('none' in hint)) {
                this.record({ k: 'h' });
                this.changed(false);
            }
            this.emit('hex:hint_result', hint);
            return true;
        }
        if (event !== 'hex:reveal') return false;
        const result = this.game.isGenerated
            ? revealCell(this.game, col!, row!)
            : await this.firstReveal(col!, row!, signal);
        if (!result || signal.aborted) return false;
        const game = this.game;
        this.emit('hex:update', updatePayload(game, result.hitMine));
        let level: object | undefined;
        if (result.won && game.mode === 'infinite') {
            // Le journal ne reçoit le coup qu'une fois le niveau passé : il correspond toujours à la partie.
            this.warmNext();
            this.busy = true;
            const prepared = await this.next!.result;
            if (signal.aborted) return false;
            this.busy = false;
            level = nextLevel(game, prepared?.board);
        }
        this.record({ k: 'c', col, row });
        this.changed(result.generated || result.won || result.lost);
        if (level) {
            this.emit('hex:level_complete', level);
            this.warmNext();
        } else if (result.won) this.emit('hex:game_win', endPayload(game));
        else if (result.lost) this.emit('hex:game_over', endPayload(game));
        return true;
    }

    // Le premier clic génère le plateau : dans le worker, avec repli sur place s'il manque.
    private async firstReveal(col: number, row: number, signal: AbortSignal): Promise<Revealed> {
        const cell = this.game.grid[col]?.[row];
        if (!cell?.active || cell.revealed || cell.flagged || cell.questioned) return null;
        this.busy = true;
        try {
            const reply = await this.generate<{ state: object; result: Revealed }>(
                'hex:reveal',
                { config: this.data.config, state: serializeHex(this.game), col, row },
                signal,
            );
            if (signal.aborted) return null;
            this.game = restoreHex(this.data.config, reply.state);
            return reply.result;
        } catch {
            return signal.aborted ? null : revealCell(this.game, col, row);
        } finally {
            if (!signal.aborted) this.busy = false;
        }
    }
}
