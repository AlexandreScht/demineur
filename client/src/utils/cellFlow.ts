// Actions en vol d'un plateau autoritatif serveur : révélations « enfoncées » en attente de réponse, et marques
// optimistes avec retour arrière. Logique pure (sans DOM ni React), testée par node (tests/cellFlow.test.mjs).
//
// - press(key, send)  : une révélation/un scan part ; la case reste « enfoncée » jusqu'à la réponse du serveur.
//                       Une case déjà en attente ne repart pas (no-op).
// - mark(key, m, send): la marque `m` (explicite) s'affiche tout de suite par-dessus la vue serveur et part avec
//                       un accusé. Accusé `ok: false`, échéance ou erreur : la surcouche disparaît et la case
//                       montre de nouveau ce que dit le serveur (retour arrière exact, rien n'a été « défait »).
// - reconcile()       : à appeler à chaque nouvelle vue serveur ; le serveur fait foi.
//
// Jamais d'optimisme sur une révélation : seul l'état « enfoncé » est anticipé.
import type { CellMark } from './gestures';
import type { AckResult } from './ackEmit';
import type { CellKey, CellState } from './cellRules';

/** Après l'accusé, la surcouche reste jusqu'à ce que la vue serveur de la case ait bougé (au plus ce délai). */
export const SETTLE_MS = 1500;

export interface CellFlowDeps {
    /** Dernier état serveur de la case ; undefined si elle n'existe plus. */
    cellState: (key: CellKey) => CellState | undefined;
    /** Aspect « enfoncé » d'une case en attente : directement sur le DOM, sans rendu. */
    onPressed?: (key: CellKey, pressed: boolean) => void;
    /** Faux : hors ligne, rien ne part et rien ne s'affiche. */
    canSend?: () => boolean;
    setTimer?: (run: () => void, ms: number) => unknown;
    clearTimer?: (timer: unknown) => void;
}

export interface CellFlow {
    /** Remplace tout ou partie des dépendances (un composant les rebranche à chaque rendu, une fois monté). */
    configure(deps: Partial<CellFlowDeps>): void;
    /** 'noop' : case déjà en attente (ou hors ligne), rien n'est émis. */
    press(key: CellKey, send: () => Promise<AckResult>): 'sent' | 'noop';
    /** 'noop' : case inconnue ou ouverte (ou hors ligne), rien n'est émis ni affiché. */
    mark(key: CellKey, mark: CellMark, send: () => Promise<AckResult>): 'sent' | 'noop';
    isPending(key: CellKey): boolean;
    /** Une nouvelle vue serveur est arrivée : libère les cases ouvertes et les marques que le serveur a rattrapées. */
    reconcile(): void;
    /** Nouveau plateau : tout est oublié, les accusés encore en route sont ignorés. */
    reset(): void;
    /** Marques optimistes affichées ; la Map est remplacée à chaque changement (comparable par référence). */
    marks(): ReadonlyMap<CellKey, CellMark>;
    subscribe(listener: () => void): () => void;
}

interface Entry {
    mark: CellMark;
    /** Envois non encore acquittés. */
    ops: Set<number>;
    /** Tous acquittés `ok`, mais la vue serveur n'a pas encore rattrapé la marque. */
    settling?: { from: CellMark; timer: unknown };
}

const FAILED: AckResult = { ok: false };

function run(send: () => Promise<AckResult>): Promise<AckResult> {
    try {
        return Promise.resolve(send()).catch(() => FAILED);
    } catch {
        return Promise.resolve(FAILED);
    }
}

export function createCellFlow(initial: Partial<CellFlowDeps> = {}): CellFlow {
    let deps = initial;
    const cellState = (key: CellKey) => deps.cellState?.(key);
    const setTimer = (run: () => void, ms: number) => (deps.setTimer ?? ((fn, delay) => setTimeout(fn, delay)))(run, ms);
    const clearTimer = (timer: unknown) => (deps.clearTimer ?? (t => clearTimeout(t as ReturnType<typeof setTimeout>)))(timer);
    const canSend = () => deps.canSend?.() ?? true;

    let seq = 0;
    const pending = new Map<CellKey, number>(); // case -> jeton de l'envoi en cours
    const entries = new Map<CellKey, Entry>();
    const opCell = new Map<number, CellKey>(); // envoi de marque en cours -> case
    const listeners = new Set<() => void>();
    let snapshot: ReadonlyMap<CellKey, CellMark> = new Map();

    const publish = () => {
        if (entries.size === 0 && snapshot.size === 0) return;
        snapshot = new Map([...entries].map(([key, entry]) => [key, entry.mark]));
        for (const listener of [...listeners]) listener();
    };

    const release = (key: CellKey, token: number) => {
        if (pending.get(key) !== token) return;
        pending.delete(key);
        deps.onPressed?.(key, false);
    };

    const stopSettling = (entry: Entry) => {
        if (entry.settling) clearTimer(entry.settling.timer);
        entry.settling = undefined;
    };

    const drop = (key: CellKey) => {
        const entry = entries.get(key);
        if (!entry) return;
        stopSettling(entry);
        for (const id of entry.ops) opCell.delete(id);
        entries.delete(key);
        publish();
    };

    const answer = (id: number, result: AckResult) => {
        const key = opCell.get(id);
        if (key === undefined) return; // plateau changé, case ouverte entre-temps, retour arrière déjà fait
        opCell.delete(id);
        const entry = entries.get(key);
        if (!entry || !entry.ops.delete(id)) return;
        if (!result.ok) {
            drop(key); // refus, échéance, erreur : la case reprend la valeur du serveur
            return;
        }
        if (entry.ops.size > 0) return; // un envoi plus récent est encore en route : sa marque reste affichée
        const state = cellState(key);
        if (!state || state.open || state.mark === entry.mark) {
            drop(key);
            return;
        }
        // Le serveur a accepté mais la vue reçue ne le montre pas encore (état complet en retard) : on garde la
        // marque jusqu'à ce que la case bouge côté serveur, pour ne pas clignoter.
        entry.settling = {
            from: state.mark,
            timer: setTimer(() => { if (entries.get(key) === entry) drop(key); }, SETTLE_MS),
        };
    };

    return {
        configure(next) {
            deps = { ...deps, ...next };
        },

        press(key, send) {
            if (pending.has(key) || !canSend()) return 'noop';
            const token = ++seq;
            pending.set(key, token);
            deps.onPressed?.(key, true);
            void run(send).then(() => release(key, token));
            return 'sent';
        },

        mark(key, mark, send) {
            const state = cellState(key);
            if (!state || state.open || !canSend()) return 'noop';
            const id = ++seq;
            let entry = entries.get(key);
            if (entry) stopSettling(entry);
            else entries.set(key, entry = { mark, ops: new Set() });
            entry.mark = mark;
            entry.ops.add(id);
            opCell.set(id, key);
            publish();
            void run(send).then(result => answer(id, result));
            return 'sent';
        },

        isPending: key => pending.has(key),

        reconcile() {
            for (const key of [...entries.keys()]) {
                const entry = entries.get(key);
                const state = cellState(key);
                if (!entry) continue;
                if (!state || state.open || (entry.settling && state.mark !== entry.settling.from)) drop(key);
            }
            for (const [key, token] of [...pending]) {
                const state = cellState(key);
                if (!state || state.open) release(key, token);
            }
        },

        reset() {
            for (const key of pending.keys()) deps.onPressed?.(key, false);
            pending.clear();
            for (const entry of entries.values()) stopSettling(entry);
            const hadMarks = entries.size > 0;
            entries.clear();
            opCell.clear();
            if (hadMarks) publish();
        },

        marks: () => snapshot,

        subscribe(listener) {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
    };
}

/**
 * Aspect « enfoncé » d'une case, posé directement sur son élément (`data-pressed` fait le rendu ; `data-pending`
 * empêche le geste tactile de le retirer au relâchement tant que la réponse n'est pas arrivée).
 */
export function setPressed(root: { querySelector(selector: string): Element | null } | null, key: CellKey, pressed: boolean): void {
    const element = root?.querySelector(`[data-cell="${key}"]`);
    if (!element) return;
    if (pressed) {
        element.setAttribute('data-pending', '');
        element.setAttribute('data-pressed', '');
    } else {
        element.removeAttribute('data-pending');
        element.removeAttribute('data-pressed');
    }
}
