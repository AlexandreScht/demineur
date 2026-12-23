// Branche la réplique du Versus (versusLocal.ts) sur la socket et l'écran : envoi des actions, reprise, « prêt »
// réémis, autre onglet, sursis. Sans DOM ni React : testé par node (tests/versusSession.test.mjs).
import {
    VersusLocal, type Blocked, type LocalAction, type LocalAdvance, type LocalBoard, type LocalResult,
    type LocalStart, type PlayAck,
} from './versusLocal.ts';
import type { VersusBoardState, VersusConfig, VersusOvertime } from '../utils/types.ts';

export interface SessionSocket {
    connected: boolean;
    emit(event: string, payload: unknown, ack?: (reply: PlayAck) => void): unknown;
}

export interface VersusView {
    state: VersusBoardState;
    boardIndex: number;
    boardsCleared: number;
    blocked: Blocked | null;
}

export interface SessionUi {
    /** null : la réplique n'est plus aux commandes (avant le go, serveur d'un autre moteur, partie finie). */
    show(view: VersusView | null): void;
    advanced(info: LocalAdvance): void;
    /** « Match ouvert dans un autre onglet ». */
    superseded(value: boolean): void;
    warn?(message: string): void;
}

export interface StartCell { x?: number; y?: number; col?: number; row?: number }

/** Contenu de versus:match_start utile ici. */
export interface SessionStart {
    roomId: string;
    config: VersusConfig;
    state?: { startCell?: StartCell | null; startSync?: { myReady: boolean; done: boolean } | null } | null;
    overtime?: VersusOvertime | null;
    local?: LocalStart;
}

/** Heures du serveur (`now` à l'envoi) ramenées à l'horloge de l'appareil : le décompte n'en dépend plus. */
export function toLocalClock<T extends VersusOvertime>(overtime: T, now?: number): T {
    if (now === undefined) return overtime;
    const drift = Date.now() - now;
    return { ...overtime, startedAt: overtime.startedAt + drift, endsAt: overtime.endsAt + drift };
}

export class VersusSession {
    private socket: SessionSocket;
    private ui: SessionUi;
    private client: VersusLocal | null = null;
    private match: { roomId: string; config: VersusConfig } | null = null;
    /** Salon où le joueur a cliqué « prêt », tant que le serveur ne l'a pas confirmé. */
    private wantsReady: string | null = null;
    private takenOver = false;
    private timer: ReturnType<typeof setTimeout> | null = null;

    constructor(socket: SessionSocket, ui: SessionUi) {
        this.socket = socket;
        this.ui = ui;
    }

    /** La réplique est aux commandes : les gestes passent par `play`. */
    get local() { return this.client !== null; }
    /** Un autre onglet tient la partie. */
    get elsewhere() { return this.takenOver; }
    get replicaState() { return this.client?.state() ?? null; }
    get unconfirmed() { return this.client?.unconfirmed ?? 0; }

    /** versus:match_start (lancement, revanche ou reprise). true : la réplique tient l'écran. */
    matchStart(data: SessionStart, myKey: string | null): boolean {
        const sameRoom = this.match?.roomId === data.roomId;
        this.match = { roomId: data.roomId, config: data.config };
        this.setElsewhere(false);
        const sync = data.state?.startSync;
        if (this.wantsReady === data.roomId && sync && !sync.myReady && !sync.done) {
            this.sendReady(data.state?.startCell ?? null);
        }
        if (!data.local) {
            this.drop();
            return false;
        }
        this.wantsReady = null;
        if (sameRoom && this.client?.matchNo === data.local.m) this.client.reconnected(data.local);
        else this.replicate(data.local);
        if (data.overtime) this.overtime(data.overtime, myKey, data.local.now);
        this.show();
        return true;
    }

    /** versus:start_sync_go. */
    startGo(data: { roomId: string; local?: LocalStart }): boolean {
        this.wantsReady = null;
        if (!data.local || this.match?.roomId !== data.roomId) return false;
        this.replicate(data.local);
        this.show();
        return true;
    }

    /** versus:state_update portant `local` : réponse à une resynchronisation. */
    resynced(data: { roomId: string; local?: LocalStart }) {
        if (!data.local || data.roomId !== this.match?.roomId) return;
        this.client?.resynced(data.local);
        this.show();
    }

    /** versus:board. */
    board(message: LocalBoard & { roomId: string }) {
        if (message.roomId !== this.match?.roomId) return;
        this.client?.board(message);
        this.show();
    }

    play(action: LocalAction): LocalResult {
        if (!this.client) return { ok: false };
        const result = this.client.play(action);
        if (result.ok) this.show();
        return result;
    }

    /** Clic « prêt » du départ synchronisé : réémis à la reprise s'il s'est perdu dans une coupure. */
    ready(roomId: string, startCell: StartCell | null) {
        if (this.match?.roomId !== roomId) return;
        this.wantsReady = roomId;
        if (this.socket.connected) this.sendReady(startCell);
    }

    /** versus:overtime_started (`now` dans le message) ou sursis repris (`now` à part). Rend le sursis à l'heure de l'appareil. */
    overtime<T extends VersusOvertime>(data: T & { now?: number }, myKey: string | null, now = data.now): T {
        const overtime = toLocalClock<T>(data, now);
        const client = this.client;
        if (!client) return overtime;
        if (overtime.survivorKey === myKey) client.survive(overtime.targetBoardsCleared);
        this.stopTimer();
        this.timer = setTimeout(() => {
            client.lock('overtime');
            this.show();
        }, Math.max(0, overtime.endsAt - Date.now()));
        this.show();
        return overtime;
    }

    /** Un autre onglet a pris la main. */
    superseded() {
        this.setElsewhere(true);
        this.client?.lock('superseded');
        this.show();
    }

    /** « Reprendre ici » : la nouvelle adhésion redonne la main à cet onglet. */
    reclaim(roomId: string) {
        this.setElsewhere(false);
        this.socket.emit('versus:join_room', { roomId });
    }

    disconnected() { this.client?.disconnected(); }

    /** Fin de partie, retour au salon ou au menu. */
    end() {
        this.drop();
        this.match = null;
        this.wantsReady = null;
        this.setElsewhere(false);
    }

    private replicate(local: LocalStart) {
        const { roomId, config } = this.match!;
        this.stopTimer();
        const client: VersusLocal = new VersusLocal(config, {
            send: message => {
                // Hors ligne, rien n'est mis en tampon : la reprise renvoie ce qui manque.
                if (!this.socket.connected) return;
                this.socket.emit('versus:play', { roomId, ...message }, reply => {
                    if (this.client !== client) return;
                    client.ack(reply);
                    if (client.blocked === 'superseded') this.setElsewhere(true);
                    this.show();
                });
            },
            resync: () => this.socket.emit('versus:resync', { roomId }),
            advanced: info => this.ui.advanced(info),
            warn: message => this.ui.warn?.(message),
        });
        this.client = client;
        client.start(local);
    }

    private setElsewhere(value: boolean) {
        this.takenOver = value;
        this.ui.superseded(value);
    }

    private sendReady(startCell: StartCell | null) {
        const { roomId, config } = this.match!;
        if (config.style === 'flash') this.socket.emit('versus:start_ready', { roomId });
        else if (!startCell) return;
        else if (config.gameType === 'hexcells') {
            this.socket.emit('versus:hex_reveal', { roomId, col: startCell.col, row: startCell.row });
        } else this.socket.emit('versus:ms_click', { roomId, x: startCell.x, y: startCell.y });
    }

    private show() {
        const client = this.client;
        if (!client) return;
        const state = client.state();
        this.ui.show({
            state, boardIndex: client.boardIndex,
            boardsCleared: (state as { boardsCleared?: number }).boardsCleared ?? 0, blocked: client.blocked,
        });
    }

    private drop() {
        this.stopTimer();
        if (!this.client) return;
        this.client = null;
        this.ui.show(null);
    }

    private stopTimer() {
        if (this.timer !== null) clearTimeout(this.timer);
        this.timer = null;
    }
}
