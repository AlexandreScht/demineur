// Chronomètre du Démineur (solo, Infini, coop) : 100 % local, aucun échange avec le serveur.
// Fichier sans import : testé directement par node (tests/chrono.test.mjs).
//
// Règles :
//  - démarre à la première cellule ouverte (update_grid contenant une cellule `isOpen`), jamais à l'arrivée
//    sur l'écran : un drapeau ou un scan avant le premier clic n'y change rien ;
//  - se fige à game_over / game_win ; en Infini level_complete n'a aucun effet : le temps cumule sur toute la partie ;
//  - repart de zéro au restart / nouvelle partie (init_game sur une grille vierge) ou en quittant la salle ;
//  - en coop chaque client démarre à la réception du premier update_grid de la partie, diffusé à toute la salle
//    (écart entre clients = latence réseau, quelques centaines de ms au plus) ;
//  - reprise (init_game rejoué après reconnexion, rechargement, arrivée en cours de partie) : le serveur ne
//    transmet pas l'heure de début, donc une grille déjà entamée ne permet pas de connaître le temps passé.
//    Un chrono vierge démarre alors À LA RÉCEPTION, à 00:00, et ne prétend pas connaître le temps écoulé avant.
//    Un chrono déjà lancé ou figé localement (simple reconnexion) n'est pas touché. Une partie déjà perdue
//    sans durée mesurée reste figée sur « --:-- ». Le serveur joint à init_game l'identité de la partie
//    (`same` = même salle et même partie que l'init précédente) : une autre partie (restart par le partenaire,
//    changement de salle) repart de zéro même sur une grille déjà entamée ; une partie gagnée arrive `over`.

export type ChronoStatus = 'idle' | 'running' | 'stopped';

export interface ChronoState {
    status: ChronoStatus;
    /** Temps accumulé avant la période en cours (ms). */
    accMs: number;
    /** Date (ms) de début de la période en cours ; null hors `running`. */
    startedAt: number | null;
    /** Faux tant qu'aucune durée n'a été mesurée (partie déjà terminée à l'arrivée) : affiché « --:-- ». */
    measured: boolean;
}

export type ChronoEvent =
    /**
     * init_game : `opened` = la grille reçue contient une cellule ouverte, `over` = partie déjà terminée,
     * `same` = même partie que l'init précédente (absent : identité inconnue, l'état local est conservé).
     */
    | { type: 'init'; opened: boolean; over: boolean; same?: boolean }
    /** update_grid contenant une cellule ouverte. */
    | { type: 'open' }
    /** game_over ou game_win. */
    | { type: 'end' }
    /** Nouvelle partie, restart ou sortie de la salle. */
    | { type: 'reset' };

export const CHRONO_IDLE: ChronoState = Object.freeze({ status: 'idle', accMs: 0, startedAt: null, measured: false });

const STOPPED_UNMEASURED: ChronoState = Object.freeze({ status: 'stopped', accMs: 0, startedAt: null, measured: false });

/** Temps affiché (ms), ou null quand la partie était déjà terminée sans qu'aucune durée n'ait été mesurée. */
export function chronoElapsedMs(state: ChronoState, now: number): number | null {
    if (state.status === 'stopped' && !state.measured) return null;
    if (state.status === 'running' && state.startedAt !== null) return state.accMs + Math.max(0, now - state.startedAt);
    return state.accMs;
}

/** Transition pure. Renvoie le MÊME objet quand rien ne change (le snapshot reste stable pour React). */
export function chronoReduce(state: ChronoState, event: ChronoEvent, now: number): ChronoState {
    switch (event.type) {
        case 'reset':
            return state.status === 'idle' ? state : CHRONO_IDLE;
        case 'open':
            return state.status === 'idle'
                ? { status: 'running', accMs: 0, startedAt: now, measured: true }
                : state;
        case 'end':
            if (state.status === 'running') {
                return { status: 'stopped', accMs: chronoElapsedMs(state, now) ?? 0, startedAt: null, measured: true };
            }
            return state.status === 'idle' ? STOPPED_UNMEASURED : state;
        case 'init':
            if (event.same === false && state.status !== 'idle') {
                return chronoReduce(CHRONO_IDLE, { ...event, same: undefined }, now);
            }
            if (event.over) return chronoReduce(state, { type: 'end' }, now);
            // Grille vierge : nouvelle partie ou restart, quel que soit l'état précédent.
            if (!event.opened) return chronoReduce(state, { type: 'reset' }, now);
            // Grille entamée : un chrono déjà lancé ou figé est conservé, un chrono vierge démarre maintenant.
            return chronoReduce(state, { type: 'open' }, now);
    }
}

/** Délai (ms) avant le prochain changement d'affichage, aligné sur les secondes du chrono ; null s'il ne tourne pas. */
export function chronoNextTickMs(state: ChronoState, now: number): number | null {
    if (state.status !== 'running') return null;
    const elapsed = chronoElapsedMs(state, now) ?? 0;
    return 1000 - (elapsed % 1000);
}

/** mm:ss comme le chrono Hexcells ; h:mm:ss à partir d'une heure (parties Infini) ; « --:-- » si inconnu. */
export function formatChrono(ms: number | null): string {
    if (ms === null) return '--:--';
    const total = Math.floor(Math.max(0, ms) / 1000);
    const pad = (n: number) => String(n).padStart(2, '0');
    const hours = Math.floor(total / 3600);
    const minutes = pad(Math.floor((total % 3600) / 60));
    const seconds = pad(total % 60);
    return hours > 0 ? `${hours}:${minutes}:${seconds}` : `${minutes}:${seconds}`;
}

export function hasOpenCell(cells: ReadonlyArray<{ isOpen: boolean }>): boolean {
    return cells.some(cell => cell.isOpen);
}

export function gridHasOpenCell(grid: ReadonlyArray<ReadonlyArray<{ isOpen: boolean }>>): boolean {
    return grid.some(hasOpenCell);
}

export interface Chrono {
    dispatch(event: ChronoEvent): void;
    /** Snapshot immuable, remplacé seulement quand l'état change. */
    getState(): ChronoState;
    subscribe(listener: () => void): () => void;
}

/**
 * Chronomètre hors React : la page l'alimente depuis les handlers socket sans jamais se re-rendre ;
 * seul le sous-composant d'affichage s'y abonne (useSyncExternalStore).
 */
export function createChrono(clock: () => number = Date.now): Chrono {
    let state = CHRONO_IDLE;
    const listeners = new Set<() => void>();
    return {
        dispatch(event) {
            const next = chronoReduce(state, event, clock());
            if (next === state) return;
            state = next;
            listeners.forEach(listener => listener());
        },
        getState: () => state,
        subscribe(listener) {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
    };
}

/** Instance unique du Démineur, alimentée par page.tsx et affichée par MinesweeperChrono. */
export const minesweeperChrono: Chrono = createChrono();
