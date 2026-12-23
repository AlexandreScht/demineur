// Coop Démineur local-first côté client : `confirmed` est l'état du serveur à la révision `rev`, `pending` les coups pas encore
// confirmés ; l'écran montre confirmed + pending rejoués (mêmes règles des deux côtés, engine/coopOps.js). Victoire,
// défaite et niveau suivant ne viennent que du serveur. Sans DOM ni React : testé par node (tests/coopClient.test.mjs).
import Game from './gameLogic.js';
import { applyOp } from './engine/coopOps.js';
import { unpackMs, applyCounters } from './engine/boardWire.js';
import { compactBoard, snapshot } from './engine/compactBoard.js';
import { extractGameConfig } from './engine/msRoom.js';
import { initPayload } from './engine/msJournal.js';
import { toCellView, toGridView } from './views.js';
import { localId } from './localStore.ts';
import { generateTask } from './workerClient.ts';
import type { Cell, LocalEngine, Move, Result, Snapshot } from './types';

const MAX_BATCH = 64;
const RESYNC_GAP_MS = 1100; // le serveur en accepte une par seconde
const RETRY_MS = 2000;
const RETRY_FOR_MS = 20000;

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- même signature que les écouteurs de socket.io
type Listener = (...args: any[]) => void;

export interface CoopSocket {
    connected: boolean;
    on(event: string, listener: Listener): unknown;
    off(event: string, listener: Listener): unknown;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- socket.io : accusé de forme libre
    emit(event: string, ...args: any[]): unknown;
}

export type CoopState = {
    roomId: string;
    b: number;
    l: string | null;
    rev: number;
    seq: number;
    seen: Record<string, number>;
    reason: 'join' | 'generated' | 'level' | 'restart' | 'resync';
    role: string;
    meta: { config: ReturnType<typeof extractGameConfig>; start: number[] | null; gameId: number };
    wire: object;
    counters: object;
    rewards?: unknown;
};

type CoopOp = {
    roomId: string; b: number; rev: number; seq: number; by: string; n: number | null;
    k: 'c' | 'f' | 's'; x: number; y: number; mark?: number;
};

/** Coup en attente : `b` numéro de plateau, `l` disposition des mines vue par le joueur. */
export type PendingOp = {
    n: number; b: number; l: string | null; k: 'c' | 'f' | 's' | 'g' | 'r';
    x?: number; y?: number; mark?: number; board?: object;
};

type Reply = { n?: number; need?: number; error?: string };
type Hit = { x: number; y: number };
type Shown = { key: string; codes: string[]; hp: number; scans: number; mines: number };
type Job = { b: number; x: number; y: number; controller: AbortController; result?: Promise<Result> };

// Copie indépendante d'une partie : mêmes méthodes, données copiées.
const clone = (game: LocalEngine): LocalEngine =>
    Object.assign(Object.create(Object.getPrototypeOf(game)), structuredClone({ ...game }));
// Disposition des mines d'un plateau : ce qui ne change pas quand une salle est recréée.
const layout = (game: LocalEngine) =>
    `${game.level}:${game.isGenerated}:${game.grid.flat().map(c => +c.isMine).join('')}`;
const cellCode = (c: Cell) => `${c.flag}${c.isOpen ? 1 : 0}${c.scanned ?? ''}`;
const classicWin = (game: LocalEngine) => game.mode === 'classic' && game.isGenerated && game.checkWin();

export class CoopClient {
    generate = generateTask;
    now = () => Date.now();
    /** Un état confirmé a changé (sauvegarde de l'hôte). */
    changed: () => void = () => {};
    roomId = '';
    private socket: CoopSocket;
    private ui: (name: string, payload?: unknown) => void;
    private cid = localId();
    private n = 0;
    private pending: PendingOp[] = [];
    private confirmed: LocalEngine | null = null;
    private view: LocalEngine | null = null;
    private meta?: CoopState['meta'];
    private role = 'P2';
    private b = 0;
    private l: string | null = null;
    private rev = 0;
    private seq = 0;
    /** Plus grand numéro envoyé sur la connexion courante ; `ready` : état reçu depuis la (re)connexion. */
    private sent = 0;
    private ready = false;
    private generation = 0;
    /** Génération du premier plateau en cours, et celle commencée à l'appui (spéculative). */
    private job?: Job;
    private spare?: Job;
    private shown?: Shown;
    private seeded = false;
    private announced?: number;
    private resyncAt = 0;
    private resyncTimer?: ReturnType<typeof setTimeout>;
    private interrupted = false;
    private deadline?: number;
    private retryTimer?: ReturnType<typeof setTimeout>;

    constructor(socket: CoopSocket, ui: (name: string, payload?: unknown) => void) {
        this.socket = socket;
        this.ui = ui;
    }

    /** La réplique tient l'écran. */
    get active() { return this.confirmed !== null; }
    /** Ce que le joueur voit. */
    get game() { return this.view!; }
    pendingMoves() { return [...this.pending]; }

    start() {
        this.socket.on('coop:op', this.onOp);
        this.socket.on('disconnect', this.onDisconnect);
    }

    stop() {
        this.reset();
        this.socket.off('coop:op', this.onOp);
        this.socket.off('disconnect', this.onDisconnect);
    }

    /** Rend la main : les coups encore en attente sur ce plateau (clic en cours de génération compris), réplique oubliée. */
    release(): PendingOp[] {
        const moves = this.pending.filter(p => p.b === this.b && p.k !== 'r');
        if (this.job) {
            const { b, x, y } = this.job;
            this.ui('board_generating', { active: false });
            moves.push({ n: this.n + 1, b, l: null, k: 'c', x, y });
        }
        this.reset();
        return moves;
    }

    private reset() {
        this.generation++;
        this.abortJob();
        this.spare?.controller.abort();
        this.spare = undefined;
        clearTimeout(this.resyncTimer);
        clearTimeout(this.retryTimer);
        this.resyncTimer = undefined;
        this.confirmed = this.view = null;
        this.pending = [];
        // Nouvel identifiant : le serveur n'attend pas la suite des numéros abandonnés.
        this.cid = localId();
        this.n = this.sent = 0;
        this.ready = this.seeded = this.interrupted = false;
        this.shown = this.announced = this.deadline = undefined;
    }

    /** L'écran montre déjà cette partie (jouée en local) : le premier état ne le réinitialise pas. */
    seed(game: LocalEngine) {
        this.shown = { key: '', codes: [], mines: -1, hp: game.hp, scans: game.scansAvailable };
        this.seeded = true;
    }

    /** Dernier état confirmé, à sauvegarder : la base d'une salle à recréer. */
    saveState(): { game: LocalEngine; base: Snapshot } | null {
        const game = this.confirmed;
        return game && { game, base: snapshot(game, this.seq) as Snapshot };
    }

    // --- Ce qui vient du serveur ---

    private build({ meta, wire, counters }: CoopState): LocalEngine {
        const c = meta.config;
        const game = new Game(c.rows, c.cols, c.minesCount, c.mode, c.hp, c.difficulty, c.customScans, c.allowLying,
            c.lyingChance, c) as unknown as LocalEngine;
        game.grid = unpackMs(wire).grid as LocalEngine['grid'];
        applyCounters(game, counters);
        game.start = meta.start;
        return game;
    }

    // Salle recréée (serveur redémarré) : `b` change, le plateau non. Les coups jamais envoyés le suivent ; ceux
    // déjà partis restent sur l'ancien `b`, l'hôte les a peut-être dans sa base (au plus une fois).
    private carryOver(replica: LocalEngine, { b, l }: CoopState) {
        if (!this.confirmed || b === this.b || layout(this.confirmed) !== layout(replica)) return;
        for (const p of this.pending) {
            if (p.b !== this.b || p.n <= this.sent) continue;
            if (p.l === this.l) p.l = l;
            p.b = b;
        }
    }

    /** `coop:state` : état complet (adhésion, génération, niveau, rejouer, resynchronisation). */
    receive(state: CoopState) {
        const replica = this.build(state);
        if (state.reason === 'join') this.carryOver(replica, state);
        this.roomId = state.roomId;
        this.role = state.role;
        this.meta = state.meta;
        this.confirmed = replica;
        ({ b: this.b, l: this.l, rev: this.rev, seq: this.seq } = state);
        const seen = state.seen[this.cid] ?? 0;
        this.pending = this.pending.filter(p => p.n > seen);
        if (state.reason === 'join') this.sent = seen;
        this.ready = true;
        this.interrupted = false;
        this.deadline = undefined;
        clearTimeout(this.retryTimer);
        // Plateau généré par un autre, ou changé : le calcul en cours ne sert plus.
        if (this.job && (this.job.b !== state.b || replica.isGenerated)) {
            this.abortJob();
            this.ui('board_generating', { active: false });
        }
        this.rebuild();
        this.present(state);
        this.announce();
        this.changed();
        this.flush();
    }

    private onOp = (op: CoopOp) => {
        if (!this.ready || op.roomId !== this.roomId) return;
        if (op.b !== this.b || op.rev !== this.rev + 1) return this.resync();
        this.rev = op.rev;
        this.seq = op.seq;
        const mine = op.by === this.cid;
        const head = mine && this.pending[0]?.n === op.n;
        const result = applyOp(this.confirmed!, op);
        if (head) this.pending.shift();
        else if (mine) this.pending = this.pending.filter(p => p.n > op.n!);
        // Mon coup confirmé, en tête de file : l'écran le montre déjà.
        if (!this.pending.length) this.view = this.confirmed;
        else if (!head) this.rebuild();
        this.render(result.hitMine ? { x: op.x, y: op.y } : undefined);
        this.announce();
        this.changed();
    };

    private onDisconnect = () => {
        this.generation++;
        this.ready = false;
        this.interrupted = true;
        clearTimeout(this.resyncTimer);
        this.resyncTimer = undefined;
        // « Rejouer » ne s'exécute jamais en différé : envoyé pour sa seule place dans la file.
        for (const p of this.pending) if (p.k === 'r') p.b = -1;
    };

    private resync() {
        if (this.resyncTimer) return;
        const send = () => {
            this.resyncTimer = undefined;
            if (!this.ready || !this.socket.connected) return;
            this.resyncAt = this.now();
            this.socket.emit('coop:resync', { roomId: this.roomId });
        };
        const wait = this.resyncAt + RESYNC_GAP_MS - this.now();
        if (wait <= 0) send();
        else this.resyncTimer = setTimeout(send, wait);
    }

    /**
     * Invité : la salle est introuvable après une coupure (serveur redémarré, hôte pas encore revenu). `join` est
     * relancé toutes les 2 s pendant 20 s. null : pas de coupure, l'erreur n'est pas à traiter ici.
     */
    retry(join: () => void): 'retrying' | 'lost' | null {
        if (!this.interrupted) return null;
        this.deadline ??= this.now() + RETRY_FOR_MS;
        clearTimeout(this.retryTimer);
        if (this.now() >= this.deadline) {
            this.interrupted = false;
            this.deadline = undefined;
            return 'lost';
        }
        this.retryTimer = setTimeout(join, RETRY_MS);
        return 'retrying';
    }

    private flush() {
        if (!this.ready || !this.socket.connected) return;
        const actions = this.pending.filter(p => p.n > this.sent).slice(0, MAX_BATCH);
        if (!actions.length) return;
        this.sent = actions.at(-1)!.n;
        const { generation } = this;
        this.socket.emit('coop:play', { roomId: this.roomId, cid: this.cid, actions }, (reply: Reply) => {
            if (generation === this.generation && this.confirmed) this.acknowledged(reply);
        });
        this.flush();
    }

    private acknowledged({ n, need, error }: Reply) {
        if (need && this.pending.some(p => p.n === need)) {
            this.sent = need - 1;
            return this.flush();
        }
        const before = this.pending.length;
        if (error || need) {
            this.pending = [];
            this.resync();
        } else this.pending = this.pending.filter(p => p.n > n!);
        if (this.pending.length === before) return;
        this.rebuild(); // coups sans effet au serveur : l'écran revient à ce qui est confirmé
        this.render();
    }

    // --- Coups du joueur ---

    private get viewL() {
        const g = !this.confirmed!.isGenerated && this.pending.find(p => p.k === 'g' && p.b === this.b);
        return g ? g.l : this.l;
    }

    private rebuild() {
        const queue = this.pending.filter(p => p.b === this.b && p.k !== 'r');
        if (!queue.length) {
            this.view = this.confirmed;
            return;
        }
        const view = clone(this.confirmed!);
        const l = this.viewL;
        for (const p of queue) {
            // Les marques et la génération passent toujours ; le reste vise la disposition affichée.
            if (p.k === 'f' || p.k === 'g' || p.l === l || (p.l === null && !view.isGenerated)) applyOp(view, p);
        }
        this.view = view;
    }

    private push(k: PendingOp['k'], extra: Partial<PendingOp> = {}) {
        const n = this.n + 1;
        const op: PendingOp = { ...extra, n, b: this.b, k, l: k === 'g' ? `${this.cid}:${n}` : this.viewL };
        let result: ReturnType<typeof applyOp> | undefined;
        if (k !== 'r') {
            const view = this.view === this.confirmed ? clone(this.confirmed!) : this.view!;
            result = applyOp(view, op);
            if (!result.effect) return;
            this.view = view;
        }
        this.n = n;
        this.pending.push(op);
        this.render(result?.hitMine ? { x: op.x!, y: op.y! } : undefined);
        this.flush();
    }

    play(move: Move) {
        const game = this.view;
        const { type, x, y } = move;
        if (!game || game.hp <= 0 || !game.isValid(x, y)) return;
        if (type === 'flag_cell') {
            this.push('f', { x, y, mark: move.mark ?? (game.grid[y][x].flag + 1) % 3 });
        } else if (this.job) {
            return; // premier plateau en cours de génération : comme en solo, on attend
        } else if (type === 'scan_cell') this.push('s', { x, y });
        else if (game.isGenerated) this.push('c', { x, y });
        else void this.generateMs(x, y);
    }

    restart() {
        if (!this.confirmed) return;
        if (!this.socket.connected || !this.ready) return this.ui('error', 'Hors ligne'); // jamais en file
        this.push('r');
    }

    // --- Premier plateau, généré par l'auteur du clic ---

    private abortJob() {
        this.job?.controller.abort();
        this.job = undefined;
    }

    private task(x: number, y: number, signal: AbortSignal) {
        return this.generate('ms:generate', { config: extractGameConfig(this.view!), start: { x, y } },
            signal) as Promise<Result>;
    }

    /** Appui sur une case d'une grille vierge : la génération No-Guess commence avant le relâchement. */
    speculate(x: number, y: number) {
        const game = this.view;
        if (!game || game.isGenerated || !game.noGuess || this.job) return;
        if (this.spare?.b === this.b && this.spare.x === x && this.spare.y === y) return;
        this.spare?.controller.abort();
        const controller = new AbortController();
        const result = this.task(x, y, controller.signal);
        result.catch(() => {});
        this.spare = { b: this.b, x, y, controller, result };
    }

    private async generateMs(x: number, y: number) {
        const game = this.view!;
        if (!game.noGuess && game.grid[y][x].flag === 1) return;
        const spare = this.spare;
        this.spare = undefined;
        const same = spare?.b === this.b && spare.x === x && spare.y === y;
        if (!same) spare?.controller.abort();
        const controller = same ? spare!.controller : new AbortController();
        const job: Job = { b: this.b, x, y, controller };
        this.job = job;
        let draft = clone(game);
        let seed = 0;
        if (game.noGuess) {
            this.ui('board_generating', {});
            try {
                const result = await (same ? spare!.result! : this.task(x, y, controller.signal));
                if (this.job !== job) return;
                draft = clone(this.view!);
                draft.grid = result.grid;
                draft.minesCount = result.minesCount;
                draft.isGenerated = true;
                seed = result.meta?.seed ?? 0;
                if (result.meta?.fallback) this.ui('board_fallback', { reason: 'No-Guess' });
            } catch {
                if (this.job !== job) return;
                draft.generateMines(x, y);
                this.ui('board_fallback', { reason: 'Worker indisponible' });
            }
        } else {
            draft.processClick(x, y);
        }
        this.job = undefined;
        this.push('g', { x, y, board: compactBoard(draft, [x, y], seed) });
    }

    // --- Écran ---

    private present({ reason, rewards }: CoopState) {
        const seeded = this.seeded;
        this.seeded = false;
        if (this.shown && reason === 'level') return this.showLevel(rewards);
        if (reason === 'restart' || (reason === 'join' && !seeded) || !this.shown) return this.showInit();
        this.render();
    }

    private remember(game: LocalEngine) {
        this.shown = {
            key: `${this.b}:${this.viewL}`, codes: game.grid.flat().map(cellCode),
            hp: game.hp, scans: game.scansAvailable, mines: game.minesCount,
        };
    }

    private showInit() {
        this.announced = undefined;
        const view = this.view!;
        const confirmed = this.confirmed!;
        this.remember(view);
        // Une défaite n'est jamais annoncée avant confirmation.
        if (view.hp <= 0 && confirmed.hp > 0) this.shown!.hp = confirmed.hp;
        this.ui('init_game', {
            ...initPayload(view, this.role), hp: this.shown!.hp, roomId: this.roomId,
            gameId: this.meta!.gameId, won: classicWin(confirmed),
        });
        this.render();
    }

    private showLevel(rewards: unknown) {
        this.announced = undefined;
        const view = this.view!;
        this.remember(view);
        const { level, scansAvailable, hp, boardsCleared } = view;
        this.ui('level_complete', {
            grid: toGridView(view), score: level - 1, level, mines: view.minesCount, scansAvailable, hp, rewards,
            boardsCleared,
        });
    }

    private render(hit?: Hit) {
        const view = this.view;
        const shown = this.shown;
        if (!view || !shown) return;
        const codes = view.grid.flat().map(cellCode);
        // Autre disposition des mines : toutes les cases sont renvoyées.
        const same = shown.key === `${this.b}:${this.viewL}`;
        const cells = view.grid.flat().filter((_, i) => !same || codes[i] !== shown.codes[i]);
        const { hp, scans, mines } = shown;
        this.remember(view);
        if (view.minesCount !== mines) this.ui('update_mines', { mines: view.minesCount });
        if (cells.length) this.ui('update_grid', cells.map(c => toCellView(c)));
        if (view.hp < hp && hit) this.ui('explosion', { ...hit, hp: view.hp });
        else if (view.hp !== hp) this.ui('sync:hp', view.hp);
        if (view.scansAvailable !== scans) this.ui('update_scans', { scansAvailable: view.scansAvailable });
    }

    // Fin de partie : seulement sur l'état confirmé, une fois par plateau.
    private announce() {
        const game = this.confirmed!;
        if (this.announced === this.b || (game.hp > 0 && !classicWin(game))) return;
        this.announced = this.b;
        if (game.hp > 0) return this.ui('game_win');
        this.ui('game_over', {
            mines: game.grid.flat().filter(c => c.isMine).map(c => toCellView(c, { reveal: true })),
        });
    }
}
