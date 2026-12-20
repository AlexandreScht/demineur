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
import type { Move, Snapshot } from './types';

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

export class SyncClient {
    room: LocalRoom;
    store: LocalStore;
    socket: Socket;
    readonlyMode = false;
    private predictor?: Prediction;
    private transferring = false;
    private queued: Move[] = [];
    private sending = false;
    private stopped = false;
    private opened = false;
    private timer?: ReturnType<typeof setTimeout>;
    private generation = 0;
    private removed = false;
    private saveFailed = false;

    constructor(room: LocalRoom, store: LocalStore, socket: Socket) {
        this.room = room;
        this.store = store;
        this.socket = socket;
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
        this.socket.on('connect', this.connect);
        this.socket.on('disconnect', this.disconnect);
        window.addEventListener('pagehide', this.save);
        this.room.emit('room_created', this.room.data.roomId ?? '');
        this.room.init();
        this.store.schedule(this.save);
        if (this.socket.connected) this.connect();
    }

    private save = () => {
        if (this.readonlyMode || this.removed) return;
        try {
            this.store.save(this.room.data, this.room.game);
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
        this.socket.off('connect', this.connect);
        this.socket.off('disconnect', this.disconnect);
        window.removeEventListener('pagehide', this.save);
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
            if (!this.predictor || !this.socket.connected) return;
            const action = this.predictor.enqueue(move);
            this.socket.emit(action.type, { ...action, roomId: this.room.data.roomId });
            return;
        }
        return this.room.play(move);
    }

    restart() {
        if (this.readonlyMode || this.transferring) return;
        if (this.room.data.coop) this.socket.emit('restart_game', { roomId: this.room.data.roomId });
        else this.room.restart();
    }

    private handoff = ({ roomId }: { roomId: string }) => {
        if (roomId !== this.room.data.roomId || this.readonlyMode) return;
        this.transferring = true;
        this.schedule(0);
    };

    private release() {
        this.transferring = false;
        const moves = this.queued.splice(0);
        for (const move of moves) void this.play(move);
    }

    private confirm = (frame: Frame) => {
        if (frame.roomId === this.room.data.roomId) this.predictor?.confirm(frame);
    };

    private authority = (msg: {
        roomId: string;
        authority: string;
        seq: number;
        resumed?: boolean;
        base?: Snapshot;
    }) => {
        const { data } = this.room;
        if (msg.roomId !== data.roomId) return;
        // The returned base is loaded before anything changes: an unloadable one leaves the client as it was.
        let game;
        try {
            game = msg.authority !== 'server' && msg.base ? loadSnapshot(createGame(data.config), msg.base) : undefined;
        } catch {
            this.room.emit('error', 'Retour en solo impossible');
            return;
        }
        data.coop = msg.authority === 'server';
        if (data.coop) {
            this.predictor = new Prediction(this.room, msg.resumed);
        } else if (game) {
            this.predictor = undefined;
            data.base = msg.base;
            data.log = [];
            data.ackSeq = msg.seq;
            this.room.game = game;
            this.room.warmNext();
        }
        this.store.schedule(this.save);
        this.release();
    };

    private async transfer() {
        const { game, data } = this.room;
        const info = { lastSeq: lastSeq(data), hash: stateHash(game) };
        let reply = await this.request('handoff', info);
        if (reply.snapshot) reply = await this.request('snapshot', { ...info, ...snapshot(game, info.lastSeq) });
        if (reply.need) data.ackSeq = reply.need - 1;
        this.release();
    }

    private schedule(ms: number) {
        if (this.stopped || this.readonlyMode || !this.socket.connected || this.sending) return;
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
        if (this.sending || this.readonlyMode || this.stopped || !this.socket.connected) return;
        const generation = this.generation;
        this.sending = true;
        const data = this.room.data;
        let retry = false;
        try {
            while (this.socket.connected && !this.stopped) {
                const { kind, config, base, log, ackSeq } = data;
                let reply: Reply;
                if (!this.opened) {
                    reply = await this.request(data.roomId ? 'restore' : 'open', { kind, config, base });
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
                    if (this.transferring && !this.room.game.pending) {
                        await this.transfer();
                        continue;
                    }
                    if (ended(this.room.game) && !this.room.game.pending) {
                        this.store.clear(data);
                        this.removed = true;
                    }
                    break;
                }
                if (generation !== this.generation) return;
                if (reply.retry) {
                    retry = true;
                    break;
                }
                if (reply.conflict || (reply.ackSeq ?? 0) > lastSeq(data)) {
                    this.readonlyMode = true;
                    this.store.cancel();
                    this.room.emit(
                        'error',
                        reply.conflict === 'invalid' ? 'Journal invalide' : 'Partie ouverte ailleurs',
                    );
                    break;
                }
                if (reply.restore) {
                    this.opened = false;
                    continue;
                }
                if (reply.roomId) {
                    this.opened = true;
                    if (reply.authority === 'client' && data.coop) {
                        // Room recreated (server restart) during coop: it holds only the journal,
                        // so the predicted board is replaced by the same replay.
                        this.room.game = await recover(data);
                        if (generation !== this.generation) return;
                        this.predictor = undefined;
                        data.coop = false;
                        this.room.init();
                    }
                    if (reply.roomId !== data.roomId) this.room.emit('sync:room', reply.roomId);
                    data.roomId = reply.roomId;
                }
                data.ackSeq = reply.need ? reply.need - 1 : reply.ackSeq!;
                this.store.schedule(this.save);
            }
        } catch {
            if (generation === this.generation) {
                this.release();
                this.sending = false;
                this.schedule(1000);
            }
        } finally {
            if (generation === this.generation) this.sending = false;
        }
        if (retry) this.schedule(1000);
    }
}
