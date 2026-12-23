// Synchronisation d'une partie Hexcells locale (journal, puis passage au serveur quand un invité arrive) et
// canal `hex:*` que l'écran de jeu utilise à la place de la socket.
import type { Socket } from 'socket.io-client';
import { SyncClient, type Authority } from './syncClient.ts';
import { recoverHex, type LocalStore } from './localStore.ts';
import { hexHash } from './engine/hexRoom.js';
import type { LocalHexRoom, HexPayload } from './localHexRoom.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- même signature que les écouteurs de socket.io
type Listener = (...args: any[]) => void;

/** Sous-ensemble de la socket qu'utilise l'écran Hexcells : la socket elle-même convient. */
export interface HexChannel {
    readonly connected: boolean;
    on(event: string, listener: Listener): unknown;
    off(event: string, listener: Listener): unknown;
    emit(event: string, payload: object): unknown;
    timeout(ms: number): {
        emit(event: string, payload: unknown, callback: (error: unknown, response?: unknown) => void): unknown;
    };
}

export class HexSyncClient extends SyncClient<LocalHexRoom> {
    private waiting: (() => void)[] = [];
    readonly channel: HexChannel;

    constructor(room: LocalHexRoom, store: LocalStore, socket: Socket) {
        super(room, store, socket);
        this.channel = hexChannel(this, socket);
    }

    // La page monte l'écran au premier `hex:init_game` : pas d'annonce de salle séparée.
    protected announce() {}
    protected hash() {
        return hexHash(this.room.game);
    }
    protected finished() {
        const { state } = this.room.game;
        return (state === 'won' || state === 'lost') && !this.room.busy;
    }
    protected busy() {
        return this.room.busy;
    }
    protected async rebuild() {
        this.room.game = await recoverHex(this.room.data);
    }

    protected applyAuthority(msg: Authority) {
        // Le serveur envoie sa vue (`hex:init_game`) : rien à reprendre ici, seuls les envois changent de cible.
        this.room.data.coop = msg.authority === 'server';
        this.persist();
        this.release();
    }

    protected release() {
        super.release();
        for (const run of this.waiting?.splice(0) ?? []) run();
    }

    handle(event: string, payload: HexPayload = {}): Promise<boolean> {
        if (this.readonlyMode || this.stopped) return Promise.resolve(false);
        // Passage de main en cours : l'action partira vers celui qui fera foi.
        if (this.transferring) {
            return new Promise((resolve) => this.waiting.push(() => void this.handle(event, payload).then(resolve)));
        }
        if (!this.room.data.coop) return this.room.handle(event, payload);
        if (!this.socket.connected) return Promise.resolve(false); // jamais en tampon : voir utils/online.ts
        this.socket.emit(event, { ...payload, roomId: this.room.data.roomId });
        return Promise.resolve(true);
    }
}

export function hexChannel(client: HexSyncClient, socket: Socket): HexChannel {
    const { room } = client;
    const toServer = (payload: unknown) => ({ ...(payload as object), roomId: room.data.roomId });
    return {
        get connected() {
            return room.data.coop ? socket.connected : true;
        },
        on(event, listener) {
            room.on(event, listener);
            socket.on(event, listener);
        },
        off(event, listener) {
            room.off(event, listener);
            socket.off(event, listener);
        },
        emit(event, payload) {
            if (event === 'hex:leave_room') return; // la page quitte elle-même la partie locale
            if (room.data.coop) socket.emit(event, toServer(payload));
            else if (!event.startsWith('hex:cursor')) void client.handle(event, payload as HexPayload);
        },
        timeout: (ms) => ({
            emit(event, payload, callback) {
                if (room.data.coop) socket.timeout(ms).emit(event, toServer(payload), callback);
                else void client.handle(event, payload as HexPayload).then((ok) => callback(null, { ok }), callback);
            },
        }),
    };
}
