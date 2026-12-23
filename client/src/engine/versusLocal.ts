// Versus chez le client : réplique du plateau du joueur (mêmes règles que le serveur, engine/versusPlayer.js).
// Chaque geste s'affiche tout de suite, puis part numéroté sans attendre l'accusé précédent ; le serveur rejoue
// et reste l'arbitre. Aucune sauvegarde sur disque : un rechargement avant envoi perd les coups non confirmés.
// Sans DOM ni socket : testé par node (tests/versusLocal.test.mjs).
import { act, advance, restore, summary, unpackBoard, view } from './engine/versusPlayer.js';
import type { VersusBoardState, VersusConfig } from '../utils/types.ts';

/** 'o' ouvrir, 'f' marquer (`mark` toujours explicite), 's' scanner, 'h' aide. Hexcells : x colonne, y ligne. */
export interface LocalAction { k: 'o' | 'f' | 's' | 'h'; x?: number; y?: number; mark?: 0 | 1 | 2 }
export interface SentAction extends LocalAction { n: number; b: number }
export interface LocalBoard { m?: number; b: number; wire: unknown }

/** `local` des messages versus:start_sync_go, versus:match_start et versus:state_update. */
export interface LocalStart {
    m: number;
    /** Dernier numéro d'action reçu par le serveur. */
    n: number;
    /** Heure du serveur. */
    now: number;
    b: number;
    cleared: number;
    alive: boolean;
    opened: boolean;
    startCell: unknown;
    wire: unknown;
    counters: Record<string, unknown>;
    next: LocalBoard | null;
}

export interface PlayAck {
    ok?: boolean;
    m?: number;
    n?: number;
    sum?: unknown[];
    need?: number;
    error?: string;
}

export interface LocalAdvance {
    boardIndex: number;
    boardsCleared: number;
    rewards?: Record<string, unknown>;
    /** Plateau terminé, tel qu'affiché juste avant de passer au suivant. */
    previous: VersusBoardState;
    state: VersusBoardState;
}

export interface LocalResult {
    ok: boolean;
    exploded?: boolean;
    died?: boolean;
    lastHint?: unknown;
}

export interface LocalIo {
    /** Émet versus:play ; l'accusé est rendu par `ack()`. */
    send: (message: { m: number; actions: SentAction[] }) => void;
    resync: () => void;
    advanced?: (info: LocalAdvance) => void;
    warn?: (message: string) => void;
}

/** Pourquoi les gestes sont ignorés : plateau suivant attendu, résultat attendu, sursis écoulé, autre onglet. */
export type Blocked = 'next_board' | 'result' | 'overtime' | 'superseded';

// Comme le serveur (versus/localPlay.js).
const MAX_BATCH = 64;

interface Replica {
    boardIndex: number;
    boardsCleared: number;
    alive: boolean;
    game: { boardsCleared: number };
}

export class VersusLocal {
    private config: VersusConfig;
    private io: LocalIo;
    private player!: Replica;
    private m = 0;
    private n = 0;
    private sent = 0;
    private online = true;
    private pending: SentAction[] = [];
    /** Résumé attendu après chaque action, comparé à celui de l'accusé. */
    private sums = new Map<number, string>();
    /** Plateaux reçus et pas encore joués. */
    private boards = new Map<number, unknown>();
    /** Plateau terminé, le suivant n'est pas arrivé. */
    private waiting = false;
    /** Dernière manche finie ou cible du sursis dépassée. */
    private done = false;
    private locked: 'overtime' | 'superseded' | null = null;
    /** Survivant d'un sursis : nombre de plateaux à dépasser. */
    private target: number | null = null;
    private announced = 0;

    constructor(config: VersusConfig, io: LocalIo) {
        this.config = config;
        this.io = io;
    }

    get matchNo() { return this.m; }
    get boardIndex() { return this.player.boardIndex; }
    get unconfirmed() { return this.pending.length; }

    get blocked(): Blocked | null {
        if (this.locked) return this.locked;
        if (!this.player.alive || this.done) return 'result';
        return this.waiting ? 'next_board' : null;
    }

    /** Nouvelle partie, ou page rechargée : on repart de l'état du serveur. */
    start(local: LocalStart) {
        this.m = local.m;
        this.n = local.n;
        this.online = true;
        this.locked = null;
        this.target = null;
        this.announced = local.b;
        this.boards.clear();
        this.adopt(local, []);
    }

    disconnected() { this.online = false; }

    /** Retour dans la salle (versus:match_start) : même partie, l'affichage reste et le reste est renvoyé. */
    reconnected(local: LocalStart) {
        // Repris à un autre onglet : ce qu'il a joué fait foi, même numéroté comme les actions en attente ici.
        if (local.m !== this.m || local.n > this.n || this.locked === 'superseded') return this.start(local);
        this.online = true;
        this.drop(local.n);
        this.remember(local);
        this.sent = local.n;
        // Le serveur est déjà sur le plateau attendu : il est vierge, puisque rien n'a pu y être joué.
        if (this.waiting && local.b === this.player.boardIndex + 1) this.boards.set(local.b, local.wire);
        this.resume();
        if (!this.pending.length && !this.waiting
            && this.sumKey() !== JSON.stringify(summary(restore({}, local, this.config)))) {
            this.io.warn?.('versus : état différent à la reprise');
            this.adopt(local, []);
        }
        this.flush();
    }

    /** versus:state_update avec `local` (réponse à versus:resync) : état du serveur puis actions en attente. */
    resynced(local: LocalStart) {
        if (local.m !== this.m) return this.start(local);
        this.adopt(local, this.pending);
        this.flush();
    }

    play(action: LocalAction): LocalResult {
        if (this.blocked) return { ok: false };
        const sent: SentAction = { ...action, n: this.n + 1, b: this.player.boardIndex };
        const result = this.apply(sent);
        // Sans effet ici, donc sans effet sur le serveur : rien à envoyer.
        if (!result.ok) return result;
        this.n = sent.n;
        this.pending.push(sent);
        if (!this.waiting) this.sums.set(sent.n, this.sumKey());
        this.flush();
        return result;
    }

    board({ m, b, wire }: LocalBoard) {
        if (m !== this.m || b <= this.player.boardIndex) return;
        this.boards.set(b, wire);
        this.resume();
    }

    ack(reply: PlayAck | undefined) {
        if (!reply) return;
        if (reply.need !== undefined) {
            if (!this.pending.some(a => a.n === reply.need)) return this.resync('actions perdues');
            this.sent = reply.need - 1;
            return this.flush();
        }
        if (reply.error === 'NOT_PILOT') return this.lock('superseded');
        // La suite vient du serveur (versus:match_start ou versus:error).
        if (reply.error === 'STALE_MATCH' || reply.error === 'NOT_FOUND') return;
        if (!reply.ok) return this.resync(`refus ${reply.error ?? ''}`);
        if (reply.m !== this.m || reply.n === undefined) return;
        const expected = this.sums.get(reply.n);
        this.drop(reply.n);
        if (expected !== undefined && reply.sum && expected !== JSON.stringify(reply.sum)) {
            this.resync(`divergence ${expected} / ${JSON.stringify(reply.sum)}`);
        }
    }

    lock(reason: 'overtime' | 'superseded') { this.locked = reason; }

    /** Sursis : le survivant gagne dès qu'il dépasse `boardsCleared` plateaux. */
    survive(boardsCleared: number) { this.target = boardsCleared; }

    state(): VersusBoardState {
        const startSync = this.player.boardIndex === 0
            ? {
                mode: this.config.style === 'flash' ? 'ready_button' : 'cell',
                myReady: true, opponentReady: true, done: true,
            }
            : null;
        return view(this.player, this.config, { startSync } as object) as unknown as VersusBoardState;
    }

    private resync(reason: string) {
        this.io.warn?.(`versus : ${reason}`);
        this.io.resync();
    }

    private sumKey() { return JSON.stringify(summary(this.player)); }

    private drop(n: number) {
        this.pending = this.pending.filter(a => a.n > n);
        for (const key of this.sums.keys()) if (key <= n) this.sums.delete(key);
    }

    // Le plateau attendu est arrivé : l'action qui avait terminé le précédent n'a son résumé que maintenant.
    private resume() {
        if (!this.waiting) return;
        this.arrive();
        const last = this.pending.at(-1);
        if (!this.waiting && last && last.n === this.n) this.sums.set(last.n, this.sumKey());
    }

    private remember(local: LocalStart) {
        if (local.next) this.boards.set(local.next.b, local.next.wire);
    }

    private adopt(local: LocalStart, replay: SentAction[]) {
        this.player = restore({}, local, this.config) as unknown as Replica;
        this.waiting = false;
        this.done = this.config.format === 'rounds' && local.cleared >= (this.config.rounds ?? Infinity);
        this.sums.clear();
        this.remember(local);
        this.sent = local.n;
        this.pending = replay.filter(a => a.n > local.n);
        for (const action of this.pending) {
            if (this.blocked || action.b !== this.player.boardIndex) continue;
            this.apply(action);
            if (!this.waiting) this.sums.set(action.n, this.sumKey());
        }
    }

    private apply(action: LocalAction): LocalResult {
        const result = act(this.player, action) as LocalResult & { cleared?: boolean };
        if (result.ok && result.cleared) this.finishBoard();
        return result;
    }

    private finishBoard() {
        const cleared = this.player.boardsCleared + 1;
        const { format, rounds } = this.config;
        const last = format === 'rounds' && cleared >= (rounds ?? Infinity);
        if (last || (format === 'infinite' && this.target !== null && cleared > this.target)) {
            // Pas de plateau suivant : le serveur annonce le résultat.
            this.player.boardsCleared = cleared;
            this.player.game.boardsCleared = cleared;
            this.done = true;
            return;
        }
        this.waiting = true;
        this.arrive();
    }

    /** Passe au plateau suivant s'il est attendu et arrivé. */
    private arrive() {
        const next = this.player.boardIndex + 1;
        if (!this.waiting || !this.boards.has(next)) return;
        const previous = this.state();
        const { rewards, boardIndex, boardsCleared } = advance(
            this.player, unpackBoard(this.boards.get(next), this.config), this.config, undefined,
        );
        this.waiting = false;
        for (const key of this.boards.keys()) if (key <= boardIndex) this.boards.delete(key);
        // Rejouée après une resynchronisation, la transition n'est pas annoncée deux fois.
        if (boardIndex <= this.announced) return;
        this.announced = boardIndex;
        this.io.advanced?.({
            boardIndex, boardsCleared, rewards: rewards as Record<string, unknown> | undefined,
            previous, state: this.state(),
        });
    }

    private flush() {
        if (!this.online) return;
        const unsent = this.pending.filter(a => a.n > this.sent);
        for (let i = 0; i < unsent.length; i += MAX_BATCH) {
            const actions = unsent.slice(i, i + MAX_BATCH);
            this.sent = actions[actions.length - 1].n;
            this.io.send({ m: this.m, actions });
        }
    }
}
