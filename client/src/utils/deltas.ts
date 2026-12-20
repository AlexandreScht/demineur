// Application côté client des deltas du serveur (versus:delta, hex:delta) et contrôle de leur révision.
// Fichier sans import de valeur : testé directement par node (tests/deltas.test.mjs), y compris contre
// les états complets produits par le vrai serveur.
import type {
    CellData, HexBoardView, HexCellView, VersusBoardState, VersusHexState, VersusMinesweeperState,
} from './types';

/** Dernier indice de Versus, tel que le serveur l'envoie. */
export type VersusLastHint = { col?: number; row?: number; action?: string; hintsLeft?: number; none?: boolean };

/** Champs Hexcells communs à hex:delta et versus:delta. */
export interface HexDeltaFields {
    changes: HexCellView[];
    minesLeft?: number;
    mistakes?: number;
    hintsLeft?: number;
    gameState?: HexBoardView['gameState'];
}

export interface HexDelta extends HexDeltaFields {
    roomId: string;
    rev: number;
    exploded?: boolean;
}

export interface VersusDelta {
    roomId: string;
    boardIndex: number;
    rev: number;
    changes: CellData[] | HexCellView[];
    hp?: number;
    scansAvailable?: number;
    mistakes?: number;
    hintsLeft?: number;
    minesLeft?: number;
    progressPct: number;
    exploded?: boolean;
    lastHint?: VersusLastHint;
}

/**
 * Que faire d'un delta de révision `deltaRev` quand la dernière révision connue est `lastRev` ?
 * - `apply` : c'est la suivante ;
 * - `stale` : déjà vue (doublon, ancien) : on l'ignore ;
 * - `gap` : une révision manque (ou aucune base connue) : il faut redemander l'état complet.
 */
export type RevCheck = 'apply' | 'stale' | 'gap';

export function checkRev(lastRev: number | null | undefined, deltaRev: number): RevCheck {
    if (typeof lastRev !== 'number' || !Number.isInteger(deltaRev)) return 'gap';
    if (deltaRev <= lastRev) return 'stale';
    return deltaRev === lastRev + 1 ? 'apply' : 'gap';
}

/** Révision portée par un état complet, ou null si le serveur n'en envoie pas. */
export function revOf(payload: { rev?: unknown } | null | undefined): number | null {
    return typeof payload?.rev === 'number' && Number.isInteger(payload.rev) ? payload.rev : null;
}

/**
 * Une init Hexcells arrive deux fois : par le listener du composant puis par la prop du parent, rendue après un
 * éventuel delta plus récent. La même init (même objet) ou une init d'une révision antérieure à la dernière
 * appliquée ne doit pas écraser ce delta.
 */
export function shouldApplyInit(applied: unknown, lastRev: number | null, init: { rev?: unknown }): boolean {
    if (init === applied) return false;
    const rev = revOf(init);
    return rev === null || lastRev === null || rev >= lastRev;
}

/**
 * Applique à une vue Hexcells les cases et compteurs d'un delta. Renvoie null si une case sort de la
 * grille (le client est désynchronisé : il doit redemander l'état complet).
 */
export function applyHexDelta(view: HexBoardView, delta: HexDeltaFields): HexBoardView | null {
    if (!view || !Array.isArray(view.grid)) return null;
    const grid = view.grid.slice();
    const copied = new Set<number>();
    for (const cell of delta.changes) {
        const column = grid[cell.col];
        if (!column || cell.row < 0 || cell.row >= column.length) return null;
        if (!copied.has(cell.col)) {
            grid[cell.col] = column.slice();
            copied.add(cell.col);
        }
        grid[cell.col][cell.row] = cell;
    }
    const next: HexBoardView = { ...view, grid };
    if (delta.minesLeft !== undefined) next.minesLeft = delta.minesLeft;
    if (delta.hintsLeft !== undefined) next.hintsLeft = delta.hintsLeft;
    if (delta.gameState !== undefined) next.gameState = delta.gameState;
    if (delta.mistakes !== undefined) {
        next.mistakes = delta.mistakes;
        const allowed = view.settings?.mistakesAllowed;
        // Vies illimitées : le serveur n'envoie pas de nombre, la valeur de la vue complète reste valable.
        if (typeof allowed === 'number' && allowed >= 0) next.livesRemaining = Math.max(0, allowed - delta.mistakes + 1);
    }
    return next;
}

function applyMinesweeperDelta(state: VersusMinesweeperState, delta: VersusDelta): VersusMinesweeperState | null {
    if (!Array.isArray(state.grid)) return null;
    const grid = state.grid.slice();
    const copied = new Set<number>();
    for (const cell of delta.changes as CellData[]) {
        const row = grid[cell.y];
        if (!row || cell.x < 0 || cell.x >= row.length) return null;
        if (!copied.has(cell.y)) {
            grid[cell.y] = row.slice();
            copied.add(cell.y);
        }
        grid[cell.y][cell.x] = cell;
    }
    const next: VersusMinesweeperState = { ...state, grid, progressPct: delta.progressPct };
    if (delta.hp !== undefined) next.hp = delta.hp;
    if (delta.scansAvailable !== undefined) next.scansAvailable = delta.scansAvailable;
    return next;
}

function applyVersusHexDelta(state: VersusHexState, delta: VersusDelta): VersusHexState | null {
    if (!state.view) return null; // le serveur imbrique toujours la vue sous `view`
    const view = applyHexDelta(state.view, {
        changes: delta.changes as HexCellView[],
        minesLeft: delta.minesLeft,
        mistakes: delta.mistakes,
        hintsLeft: delta.hintsLeft,
    });
    if (!view) return null;
    const next: VersusHexState = { ...state, view, progressPct: delta.progressPct };
    if (delta.mistakes !== undefined) next.mistakes = delta.mistakes;
    if (delta.hintsLeft !== undefined) next.hintsLeft = delta.hintsLeft;
    return next;
}

/**
 * Applique un versus:delta à l'état du plateau. Renvoie null si l'état n'a pas la forme attendue ou
 * si une case sort de la grille : le client doit alors redemander l'état complet (versus:resync).
 */
export function applyVersusDelta(state: VersusBoardState | null, delta: VersusDelta): VersusBoardState | null {
    if (!state || !Array.isArray(delta.changes)) return null;
    return state.gameType === 'hexcells' || 'view' in state
        ? applyVersusHexDelta(state as VersusHexState, delta)
        : applyMinesweeperDelta(state as VersusMinesweeperState, delta);
}
