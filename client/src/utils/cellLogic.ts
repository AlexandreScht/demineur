// Logique pure de la grille Démineur (sans DOM ni React), testée par node (tests/cellLogic.test.mjs).
// Aucun import à l'exécution : `import type` uniquement.
import type { CellData } from './types';

/** Verrou du départ synchronisé en Versus : seule la case cible est cliquable, jusqu'à ce que le joueur soit prêt. */
export type CellLock = 'out' | 'target' | 'ready';

export interface LockState {
    lockToCell?: { x: number; y: number } | null;
    lockReady?: boolean;
}

export function lockOf({ lockToCell, lockReady }: LockState, x: number, y: number): CellLock | undefined {
    if (lockToCell == null) return undefined;
    if (lockToCell.x !== x || lockToCell.y !== y) return 'out';
    return lockReady ? 'ready' : 'target';
}

export type LeftClickAction = 'ignore' | 'reveal' | 'scan' | 'flag';

/**
 * Ce que fait un clic gauche (ou un tap) sur une case.
 * `flag` : mode « Tap = drapeau » sur mobile uniquement ; le scan prime sur lui.
 */
export function leftClickAction(
    lock: CellLock | undefined,
    { isScanning, isMobile, mobileFlagMode }: { isScanning: boolean; isMobile: boolean; mobileFlagMode?: boolean },
): LeftClickAction {
    if (lock === 'out' || lock === 'ready') return 'ignore';
    if (lock === 'target') return 'reveal';
    if (isScanning) return 'scan';
    if (isMobile && mobileFlagMode) return 'flag';
    return 'reveal';
}

const sameList = (a: unknown, b: unknown) =>
    Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]);

/**
 * Deux vues de case donnent-elles le même rendu ? Comparaison par valeur de tous les champs
 * (les listes comme `lyingNumbers` élément par élément), donc sûre quand un champ s'ajoute :
 * en cas de doute elle répond « non » et la case est simplement re-rendue.
 */
export function sameCell(a: CellData, b: CellData): boolean {
    if (a === b) return true;
    const keys = Object.keys(a) as (keyof CellData)[];
    if (keys.length !== Object.keys(b).length) return false;
    return keys.every(k => a[k] === b[k] || sameList(a[k], b[k]));
}
