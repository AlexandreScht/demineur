// Règles de jeu connues du client dans les modes autoritatifs serveur (Versus, Hexcells, Démineur coop) :
// ce que le serveur refuserait ou ignorerait. Elles servent à ne rien émettre d'inutile (no-ops locaux) et à
// n'afficher une marque optimiste que si le serveur l'accepterait. Le serveur reste la référence : ces règles
// sont comparées à son moteur par tests/cellRules.test.mjs.
//
// Seules les MARQUES se prédisent. Une révélation ou un scan montrerait une information cachée : jamais d'optimisme.
// Fichier sans import de valeur : testé directement par node.
import type { CellMark } from './gestures';
import type { CellData, GridData, HexBoardView, HexCellView } from './types';

export type CellKey = string;
/** Marques en attente de confirmation, par case (`x,y` en Démineur, `col,row` en Hexcells). */
export type MarkOverrides = ReadonlyMap<CellKey, CellMark>;
/** Ce que le dernier état serveur dit d'une case. */
export interface CellState { mark: CellMark; open: boolean }

export const cellKey = (a: number, b: number): CellKey => `${a},${b}`;

export const isCellMark = (value: unknown): value is CellMark => value === 0 || value === 1 || value === 2;

/** vide → drapeau → « ? » → vide (même cycle que le serveur sans marque explicite). */
export const nextMark = (mark: CellMark): CellMark => ((mark + 1) % 3) as CellMark;

const msMark = (cell: CellData): CellMark => (isCellMark(cell.flag) ? cell.flag : 0);
const hexMark = (cell: HexCellView): CellMark => (cell.flagged ? 1 : cell.questioned ? 2 : 0);

/** Avant le « go » synchronisé du Versus (startSync non terminé), le serveur refuse marques, scans et indices. */
export function startBlocksMarks(startSync: { done: boolean } | null | undefined): boolean {
    return !!startSync && !startSync.done;
}

// --- Démineur ---

/** Marque que porterait la case après l'action, ou null si le serveur la refuserait (case ouverte, marque invalide). */
export function msMarkTarget(cell: CellData | undefined, mark?: CellMark): CellMark | null {
    if (!cell || cell.isOpen) return null;
    if (mark !== undefined) return isCellMark(mark) ? mark : null;
    return nextMark(msMark(cell));
}

/** Un clic ouvre une case fermée sans drapeau (le « ? » ne protège pas en Démineur). */
export function msCanReveal(cell: CellData | undefined): boolean {
    return !!cell && !cell.isOpen && cell.flag !== 1;
}

/** Un scan vise une case fermée pas encore scannée. */
export function msCanScan(cell: CellData | undefined): boolean {
    return !!cell && !cell.isOpen && !cell.scanned;
}

// --- Hexcells ---

/** Marque après l'action, ou null : case inactive, ouverte, drapeau automatique (non retirable), partie non en cours. */
export function hexMarkTarget(
    cell: HexCellView | undefined, gameState: HexBoardView['gameState'], mark?: CellMark,
): CellMark | null {
    if (!cell || !cell.active || cell.revealed || cell.autoFlagged) return null;
    if (gameState !== 'playing') return null;
    if (mark !== undefined) return isCellMark(mark) ? mark : null;
    return nextMark(hexMark(cell));
}

/** Un clic ouvre une case fermée sans drapeau ni « ? » (le « ? » protège la case). */
export function hexCanReveal(cell: HexCellView | undefined, gameState: HexBoardView['gameState']): boolean {
    if (gameState === 'won' || gameState === 'lost') return false;
    return !!cell && cell.active && !cell.revealed && !cell.flagged && !cell.questioned;
}

// --- État d'une case, pour la file d'actions ---

export function msCellState(grid: GridData, key: CellKey): CellState | undefined {
    const [x, y] = key.split(',').map(Number);
    const cell = grid[y]?.[x];
    return cell ? { mark: msMark(cell), open: cell.isOpen } : undefined;
}

export function hexCellState(grid: HexCellView[][], key: CellKey): CellState | undefined {
    const [col, row] = key.split(',').map(Number);
    const cell = grid[col]?.[row];
    return cell && cell.active ? { mark: hexMark(cell), open: cell.revealed } : undefined;
}

// --- Marques optimistes posées sur la vue serveur ---

/**
 * Vue Démineur avec les marques en attente. Ne touche que le champ `flag` de cases fermées (aucune donnée
 * cachée ne passe par là) ; renvoie la grille d'origine, même référence, quand rien ne change.
 */
export function overlayMsGrid(grid: GridData, marks: MarkOverrides): GridData {
    let out: GridData | null = null;
    for (const [key, mark] of marks) {
        const [x, y] = key.split(',').map(Number);
        const cell = grid[y]?.[x];
        if (!cell || cell.isOpen || cell.flag === mark) continue;
        out ??= grid.slice();
        if (out[y] === grid[y]) out[y] = grid[y].slice();
        out[y][x] = { ...cell, flag: mark };
    }
    return out ?? grid;
}

/** Idem pour Hexcells (grille par colonnes) : `flagged` / `questioned`, jamais une case ouverte ni un drapeau automatique. */
export function overlayHexGrid(grid: HexCellView[][], marks: MarkOverrides): HexCellView[][] {
    let out: HexCellView[][] | null = null;
    for (const [key, mark] of marks) {
        const [col, row] = key.split(',').map(Number);
        const cell = grid[col]?.[row];
        if (!cell || !cell.active || cell.revealed || cell.autoFlagged) continue;
        if (hexMark(cell) === mark) continue;
        out ??= grid.slice();
        if (out[col] === grid[col]) out[col] = grid[col].slice();
        const next: HexCellView = { ...cell, flagged: mark === 1 };
        // Comme la vue serveur : `questioned` n'existe que lorsqu'il est vrai.
        if (mark === 2) next.questioned = true;
        else delete next.questioned;
        out[col][row] = next;
    }
    return out ?? grid;
}
