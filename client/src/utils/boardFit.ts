import type { CSSProperties } from 'react';

/** Plus petite case (px) sur PC : en deçà, le plateau défile au lieu de rétrécir encore. */
export const PC_MIN_CELL = 16;
/** Case fixe (px) sur mobile : le plateau défile. */
export const MOBILE_CELL = 30;
/** Plafond de la case (px) sur PC. */
const MAX_CELL = 40;

/** Largeur d'un plateau Démineur à cases de `MAX_CELL` px (écart de 4 px, marge interne de 2 × 20 px comprise). */
export const boardMaxWidth = (cols: number) => (cols ? cols * MAX_CELL + (cols - 1) * 4 + 40 : 340);

/**
 * Variables lues par `.mine-board` / `.mine-slot` (globals.css) : sur PC, la largeur du plateau en découle pour qu'il
 * tienne dans la zone libre en hauteur (cases entre PC_MIN_CELL et MAX_CELL px), sur mobile il garde sa largeur.
 */
export const mineBoardStyle = (cols: number, rows: number): CSSProperties => ({
    '--board-w': `${boardMaxWidth(cols)}px`,
    '--cols': cols || 1,
    '--rows': rows || 1,
    '--cell-min': `${PC_MIN_CELL}px`,
    touchAction: 'pan-x pan-y',
} as CSSProperties);

/**
 * Hauteur de la grille dans son plateau (mêmes pistes que Grid.tsx : 30 px fixes sur mobile, sinon 1fr au plancher
 * PC_MIN_CELL), pour caler la fenêtre de la transition Infini sur la hauteur réelle.
 */
export function gridHeight(boardClientWidth: number, cols: number, rows: number, isMobile: boolean): number {
    const gap = isMobile ? 2 : 4;
    const innerW = boardClientWidth - (isMobile ? 12 : 40);
    const cell = isMobile ? MOBILE_CELL : Math.max(PC_MIN_CELL, (innerW - (cols - 1) * gap) / cols);
    return rows * cell + (rows - 1) * gap;
}
