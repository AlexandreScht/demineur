// Démineur : réception de init_game et update_grid côté client (voir page.tsx).
// Fichier sans import de valeur : testé directement par node (tests/msInit.test.mjs).

/**
 * Clé de la partie annoncée par init_game (`roomId#gameId`, fournie par le serveur) et comparaison avec la
 * précédente. `same` est absent quand on ne peut pas savoir (init du moteur local, serveur plus ancien, aucune
 * partie connue auparavant) : l'état local (chrono, fin de partie) est alors conservé comme avant.
 */
export function initIdentity(
    prevKey: string | null,
    data: { roomId?: unknown; gameId?: unknown },
): { key: string | null; same?: boolean } {
    if (typeof data.roomId !== 'string' || typeof data.gameId !== 'number') return { key: prevKey };
    const key = `${data.roomId}#${data.gameId}`;
    return prevKey === null ? { key } : { key, same: key === prevKey };
}

/**
 * Applique des cellules reçues à la grille (mêmes lignes réutilisées qu'avant). Renvoie null, sans rien
 * modifier, si l'une d'elles sort de la grille courante : message d'une autre partie ou d'une grille dont
 * l'init n'est pas encore arrivée.
 */
export function patchGrid<T extends { x: number; y: number }>(grid: T[][], cells: readonly T[]): T[][] | null {
    const fits = (cell: T) => {
        const row = Number.isInteger(cell.y) ? grid[cell.y] : undefined;
        return Array.isArray(row) && Number.isInteger(cell.x) && cell.x >= 0 && cell.x < row.length;
    };
    if (!cells.every(fits)) return null;
    const next = [...grid];
    for (const cell of cells) next[cell.y][cell.x] = cell;
    return next;
}
