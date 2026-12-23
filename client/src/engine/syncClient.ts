// Risque connu (revue #15), non corrigé : un onglet dupliqué partage le writer (sessionStorage copié) et la clé
// localStorage du compte ; tant que le serveur n'a pas répondu à son ouverture (sonde de 1,5 s), il peut jouer et
// écraser la sauvegarde de l'onglet d'origine. De même, un échec d'écriture (quota) n'empêche pas le push : le
// serveur peut alors être en avance sur le journal récupérable. Correctif prévu : verrou par onglet (Web Locks)
// avant toute écriture dans la clé commune, et push conditionné au succès réel de la sauvegarde.
import type { Socket } from 'socket.io-client';
import { LocalRoom } from './localRoom.ts';
import { LocalStore, lastSeq, recover } from './localStore.ts';
import { ended } from './engine/msJournal.js';
import { Prediction, type Frame } from './prediction.ts';
import { stateHash } from './engine/stateHash.js';
import { snapshot, loadSnapshot } from './engine/compactBoard.js';
import { createGame } from './engine/msJournal.js';
import { CoopClient, type CoopState, type PendingOp } from './coopClient.ts';
import type { runTask } from './workerClient.ts';
import type { Board, HexEngine, LocalEngine, Move, Snapshot, SyncData } from './types';

type Reply = {
    roomId?: string;
    ackSeq?: number;
    need?: number;
    restore?: boolean;
    conflict?: string;
    authority?: string;
    snapshot?: boolean;
    expired?: boolean;
    retry?: boolean;
};

const RETRY_MS = 1000;
const LIMIT_RETRY_MS = 10000;

/** Ce que la synchronisation demande à une partie locale (Démineur ou Hexcells). */
export interface SyncRoom {
    game: LocalEngine | HexEngine;
    generate: typeof runTask;
    data: SyncData;
    by?: string;
    emit: (name: string, payload?: unknown) => void;
    changed: (urgent: boolean) => void;
    init(): void;
    stop(): void;
}

export type Authority = { roomId: string; authority: string; seq: number; resumed?: boolean; base?: Snapshot };

export class SyncClient<R extends SyncRoom = LocalRoom> {
    room: R;
    store: LocalStore;
    socket: Socket;
    readonlyMode = false;
    /** Compte pas encore enregistré au serveur : la partie reste sur l'appareil. */
    held: () => boolean = () => false;
    /** Coop local-first (serveur au même moteur) ; `predictor` sert face à un serveur d'avant. */
    readonly coop: CoopClient;
    private predictor?: Prediction;
    protected transferring = false;
    private queued: Move[] = [];
    private sending = false;
    protected stopped = false;
    private paused = false;
    private opened = false;
    private timer?: ReturnType<typeof setTimeout>;
    private generation = 0;
    private removed = false;
    private saveFailed = false;
    private limited = false;

    constructor(room: R, store: LocalStore, socket: Socket) {
        this.room = room;
        this.store = store;
        this.socket = socket;
        this.coop = new CoopClient(socket, (name, payload) => this.room.emit(name, payload));
        this.coop.generate = (type, payload, signal) => this.room.generate(type, payload, signal);
        this.coop.changed = () => store.schedule(this.save);
        room.changed = (urgent) => {
            this.removed = false;
            store.schedule(this.save);
            this.schedule(urgent ? 0 : 250);
        };
    }

    start() {
        this.socket.on('sync:handoff_request', this.handoff);
        this.socket.on('sync:authority', this.authority);
        this.socket.on('sync:confirmed', this.confirm);
        this.socket.on('sync:probe', this.probe);
        this.socket.on('coop:state', this.coopState);
        this.coop.start();
        this.socket.on('connect', this.connect);
        this.socket.on('disconnect', this.disconnect);
        window.addEventListener('pagehide', this.save);
        this.announce();
        this.room.init();
        this.store.schedule(this.save);
        if (this.socket.connected) this.connect();
    }

    // Points propres à chaque jeu (redéfinis par HexSyncClient).
    private get ms() {
        return this.room as unknown as LocalRoom;
    }
    protected announce() {
        this.room.emit('room_created', this.room.data.roomId ?? '');
    }
    protected hash(): number {
        return stateHash(this.ms.game);
    }
    protected finished(): boolean {
        return ended(this.ms.game) && !this.ms.game.pending;
    }
    protected busy(): boolean {
        return !!this.ms.game.pending;
    }
    protected async rebuild() {
        this.ms.game = await recover(this.ms.data);
    }

    private save = () => {
        if (this.readonlyMode || this.removed) return;
        try {
            const { data } = this.room;
            // En coop, la sauvegarde est le dernier état confirmé : c'est la base d'une salle à recréer.
            const replica = data.coop ? this.coop.saveState() : null;
            if (replica) {
                Object.assign(data, { base: replica.base, log: [], ackSeq: replica.base.seq });
                this.store.save(data, replica.game);
            } else this.store.save(data, this.room.game);
            this.saveFailed = false;
        } catch {
            // Quota exceeded: report once, not on every 500 ms save.
            if (!this.saveFailed) this.room.emit('error', 'Sauvegarde locale indisponible');
            this.saveFailed = true;
        }
    };

    // The server asks whether this tab still runs the game before handing it to a new socket.
    private probe = (msg: { gameId?: string } | null, ack?: (alive: boolean) => void) => {
        if (typeof ack === 'function') ack(!this.stopped && msg?.gameId === this.room.data.gameId);
    };

    private coopState = (state: CoopState) => {
        if (this.readonlyMode || this.stopped || state.roomId !== this.room.data.roomId) return;
        // Passage de la partie locale à la coop : l'écran la montre déjà.
        if (!this.coop.active) this.coop.seed(this.ms.game);
        this.predictor = undefined;
        this.removed = false; // une partie solo finie avait effacé la sauvegarde
        this.room.data.coop = true;
        this.coop.receive(state);
        this.persist();
    };

    private connect = () => {
        this.room.by = this.socket.id;
        this.opened = false;
        this.schedule(0);
    };
    private disconnect = () => {
        this.generation++;
        this.release();
        this.sending = false;
        this.opened = false;
        clearTimeout(this.timer);
        this.timer = undefined;
    };

    stop(clear = false) {
        this.stopped = true;
        this.disconnect();
        this.socket.off('sync:handoff_request', this.handoff);
        this.socket.off('sync:authority', this.authority);
        this.socket.off('sync:confirmed', this.confirm);
        this.socket.off('sync:probe', this.probe);
        this.socket.off('coop:state', this.coopState);
        this.socket.off('connect', this.connect);
        this.socket.off('disconnect', this.disconnect);
        window.removeEventListener('pagehide', this.save);
        this.coop.stop();
        this.room.stop();
        this.store.cancel();
        if (clear && !this.readonlyMode) this.store.clear(this.room.data);
    }

    /** Quitte la partie sans effacer sa sauvegarde, écrite d'abord (adhésion à une autre salle en cours). */
    suspend() {
        this.save();
        this.stop(false);
    }

    /** Efface la sauvegarde d'une partie suspendue, une fois l'autre salle réellement rejointe. */
    discard() {
        if (!this.readonlyMode) this.store.clear(this.room.data);
    }

    play(move: Move) {
        if (this.readonlyMode || this.stopped) return;
        if (this.transferring) {
            this.queued.push(move);
            return;
        }
        if (this.room.data.coop) {
            if (this.coop.active) return this.coop.play(move);
            if (!this.predictor || !this.socket.connected) return;
            const action = this.predictor.enqueue(move);
            this.socket.emit(action.type, { ...action, roomId: this.room.data.roomId });
            return;
        }
        return this.ms.play(move);
    }

    speculate(x: number, y: number) {
        if (this.coop.active) this.coop.speculate(x, y);
        else this.ms.speculate(x, y);
    }

    restart() {
        if (this.readonlyMode || this.transferring) return;
        if (!this.room.data.coop) this.ms.restart();
        else if (this.coop.active) this.coop.restart();
        else if (this.socket.connected) this.socket.emit('restart_game', { roomId: this.room.data.roomId });
        else this.room.emit('error', 'Hors ligne'); // jamais en tampon : voir utils/online.ts
    }

    private handoff = ({ roomId }: { roomId: string }) => {
        if (roomId !== this.room.data.roomId || this.readonlyMode) return;
        this.transferring = true;
        this.schedule(0);
    };

    protected release() {
        this.transferring = false;
        const moves = this.queued.splice(0);
        for (const move of moves) void this.play(move);
    }

    private confirm = (frame: Frame) => {
        if (frame.roomId === this.room.data.roomId) this.predictor?.confirm(frame);
    };

    private authority = (msg: Authority) => {
        if (msg.roomId === this.room.data.roomId) this.applyAuthority(msg);
    };

    protected applyAuthority(msg: Authority) {
        const { data } = this.ms;
        // The returned base is loaded before anything changes: an unloadable one leaves the client as it was.
        let game;
        try {
            game = msg.authority !== 'server' && msg.base ? loadSnapshot(createGame(data.config), msg.base) : undefined;
        } catch {
            this.room.emit('error', 'Retour en solo impossible');
            return;
        }
        data.coop = msg.authority === 'server';
        let pending: PendingOp[] = [];
        if (data.coop) {
            this.predictor = this.coop.active ? undefined : new Prediction(this.ms, msg.resumed);
        } else if (game) {
            this.predictor = undefined;
            pending = this.coop.release();
            data.base = msg.base;
            data.log = [];
            data.ackSeq = msg.seq;
            this.ms.game = game;
            this.ms.warmNext();
        }
        this.persist();
        this.replayLocally(pending);
        this.release();
    }

    /** Retour en solo : les coups de la coop jamais confirmés sont rejoués sur la partie locale. */
    private replayLocally(pending: PendingOp[]) {
        for (const { k, x, y, mark, board } of pending) {
            if (k === 'g') this.ms.adopt(x!, y!, board as Board);
            else void this.ms.play({ type: k === 'f' ? 'flag_cell' : k === 's' ? 'scan_cell' : 'click_cell', x: x!, y: y!, mark });
        }
    }

    protected persist() {
        this.store.schedule(this.save);
    }

    private async transfer() {
        const { data } = this.room;
        const info = { lastSeq: lastSeq(data), hash: this.hash() };
        let reply = await this.request('handoff', info);
        // Instantané demandé : Démineur seulement.
        if (reply.snapshot) reply = await this.request('snapshot', { ...info, ...snapshot(this.ms.game, info.lastSeq) });
        if (reply.need) data.ackSeq = reply.need - 1;
        this.release();
    }

    /** Le compte vient d'être enregistré (sous `account`, parfois renommé) : la partie peut partir au serveur. */
    accountReady(account: string) {
        this.store.retarget(account);
        this.persist();
        this.schedule(0);
    }

    private schedule(ms: number) {
        if (this.stopped || this.readonlyMode || this.paused || !this.socket.connected || this.sending) return;
        if (this.timer && ms) return;
        clearTimeout(this.timer);
        this.timer = setTimeout(() => {
            this.timer = undefined;
            void this.flush();
        }, ms);
    }

    private request(event: string, extra: object): Promise<Reply> {
        const { gameId, writer, roomId } = this.room.data;
        return this.socket.timeout(5000).emitWithAck('sync:' + event, { gameId, writer, roomId, ...extra });
    }

    async flush() {
        if (this.sending || this.readonlyMode || this.paused || this.stopped || !this.socket.connected) return;
        if (this.held()) return;
        const generation = this.generation;
        this.sending = true;
        const data = this.room.data;
        let retry = 0;
        try {
            while (this.socket.connected && !this.stopped) {
                // Réouverture en pleine coop : la demande part avec le dernier état confirmé.
                if (!this.opened && data.coop && this.coop.active) this.save();
                const { kind, config, base, log, ackSeq } = data;
                let reply: Reply;
                if (!this.opened) {
                    reply = await this.request(data.roomId ? 'restore' : 'open', {
                        kind, config, base, engine: data.engine, coop: data.coop,
                    });
                } else if (data.coop) {
                    break;
                } else if (ackSeq < lastSeq(data)) {
                    // Never let the server acknowledge actions that a crash would erase from storage.
                    if (this.store.timer !== undefined) this.save();
                    const actions = log.slice(Math.max(0, ackSeq - (base?.seq ?? 0))).slice(0, 32);
                    reply = await this.request('push', {
                        actions,
                        base: base && base.seq > ackSeq ? base : undefined,
                    });
                } else {
                    if (this.transferring && !this.busy()) {
                        await this.transfer();
                        continue;
                    }
                    if (this.finished()) {
                        this.store.clear(data);
                        this.removed = true;
                    }
                    break;
                }
                if (generation !== this.generation) return;
                if (reply.retry) {
                    retry = RETRY_MS;
                    break;
                }
                if (reply.conflict === 'version') {
                    // Règles Hexcells différentes de celles du serveur : la partie continue en local seulement.
                    this.paused = true;
                    this.room.emit('error', 'Synchronisation suspendue : rechargez la page pour la mettre à jour');
                    break;
                }
                // Serveur pas encore à jour : il refuse d'ouvrir une partie Hexcells neuve.
                if (reply.conflict === 'writer' && kind === 'hex' && !data.roomId) {
                    retry = LIMIT_RETRY_MS;
                    break;
                }
                if (reply.conflict === 'limit') {
                    // Trop de parties ouvertes pour ce compte : passager, la partie locale continue et réessaie.
                    if (!this.limited) this.room.emit('error', 'Synchronisation en attente : trop de parties ouvertes');
                    this.limited = true;
                    retry = LIMIT_RETRY_MS;
                    break;
                }
                if (reply.conflict || (reply.ackSeq ?? 0) > lastSeq(data)) {
                    this.readonlyMode = true;
                    this.store.cancel();
                    if (reply.conflict === 'invalid') this.room.emit('error', 'Journal invalide');
                    else this.room.emit('sync:elsewhere'); // la page propose « Reprendre ici »
                    break;
                }
                if (reply.restore) {
                    this.opened = false;
                    continue;
                }
                if (reply.roomId) {
                    this.opened = true;
                    this.limited = false;
                    let recreated = false;
                    if (reply.authority === 'client' && data.coop) {
                        // Room recreated (server restart) during coop: it holds only what was sent (last
                        // confirmed state, or the journal), so the predicted board is replaced by the same replay.
                        await this.rebuild();
                        if (generation !== this.generation) return;
                        this.predictor = undefined;
                        data.coop = false;
                        const pending = this.coop.release();
                        this.room.init();
                        this.replayLocally(pending);
                        recreated = true;
                    }
                    // Salle recréée : elle garde en général son code, la page est tout de même prévenue.
                    if (recreated || reply.roomId !== data.roomId) this.room.emit('sync:room', reply.roomId);
                    data.roomId = reply.roomId;
                }
                data.ackSeq = reply.need ? reply.need - 1 : reply.ackSeq!;
                this.store.schedule(this.save);
            }
        } catch {
            if (generation === this.generation) {
                this.release();
                this.sending = false;
                this.schedule(RETRY_MS);
            }
        } finally {
            if (generation === this.generation) this.sending = false;
        }
        // Le minuteur d'un nouvel essai reste en place : les coups suivants ne le raccourcissent pas.
        if (retry) this.schedule(retry);
    }
}
