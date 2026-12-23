import type { CSSProperties } from 'react';

/** Plus petite case (px) sur PC : en deçà, le plateau défile dans sa zone au lieu de rétrécir encore. */
export const PC_MIN_CELL = 28;
/** Case fixe (px) sur mobile : le plateau défile. */
export const MOBILE_CELL = 30;
/** Plafond de la case (px) sur PC. */
export const MAX_CELL = 40;
/** Plafond sur grand écran (1600 × 900 et plus, globals.css). */
export const MAX_CELL_LARGE = 48;
/** Écrans à cases fixes de `MOBILE_CELL` px : mobile, et paysage tactile (mêmes requêtes dans globals.css). */
export const MOBILE_BOARD_QUERY = '(max-width: 767px), (pointer: coarse) and (max-height: 500px)';
/** Écart entre cases (px) sur PC (`md:gap-x-1 md:gap-y-[4px]` dans Grid.tsx) et sur mobile (`gap-*-[2px]`). */
export const PC_GAP = 4;
export const MOBILE_GAP = 2;
/** Marge interne du plateau (px) sur PC (`.mine-board`, globals.css) et sur mobile (`p-1.5`). */
export const PC_PAD = 12;
export const MOBILE_PAD = 6;
/** Bordure du plateau (px, de chaque côté). */
const BORDER = 1;
/**
 * Largeur (px) réservée en plus quand le plateau PC défile en hauteur : sa barre verticale prend de la place dans la
 * largeur du plateau, sans quoi une barre horizontale apparaîtrait pour quelques pixels. Majore toutes les barres
 * (fines 4 à 11 px, classiques 15 px) ; un plateau sans barre (macOS) garde juste quelques pixels de marge à droite.
 */
export const SCROLLBAR_ROOM = 15;

/** Largeur d'un plateau Démineur à cases de `cell` px (écart, marge interne et bordures de PC comprises). */
export const boardMaxWidth = (cols: number, cell: number = MAX_CELL) =>
    cols ? cols * cell + (cols - 1) * PC_GAP + 2 * PC_PAD + 2 * BORDER : 340;

/** Plafond de largeur sous 768 px, inchangé : cases de 40 px, écart de 4 px, 40 px de marge (celles d'avant la réduction des marges PC). */
export const mobileBoardMaxWidth = (cols: number) => (cols ? cols * MAX_CELL + (cols - 1) * 4 + 40 : 340);

/**
 * Variables lues par `.mine-board` / `.mine-slot` (globals.css), toutes issues de ce fichier pour que TS et CSS ne
 * dérivent pas. Sur PC la largeur du plateau en découle pour qu'il tienne dans la zone libre en hauteur (cases entre
 * PC_MIN_CELL et MAX_CELL px) ; en deçà de PC_MIN_CELL il garde des cases de PC_MIN_CELL et défile ; sur mobile il
 * garde sa largeur.
 */
export const mineBoardStyle = (cols: number, rows: number): CSSProperties => ({
    '--board-w': `${boardMaxWidth(cols)}px`,
    '--board-w-xl': `${boardMaxWidth(cols, MAX_CELL_LARGE)}px`,
    '--board-w-m': `${mobileBoardMaxWidth(cols)}px`,
    '--cols': cols || 1,
    '--rows': rows || 1,
    '--cell-min': `${PC_MIN_CELL}px`,
    '--gap': `${PC_GAP}px`,
    '--pad': `${PC_PAD}px`,
    '--sb-room': `${SCROLLBAR_ROOM}px`,
    touchAction: 'pan-x pan-y',
} as CSSProperties);

/**
 * Hauteur de la grille dans son plateau (mêmes pistes que Grid.tsx : 30 px fixes sur mobile, sinon 1fr au plancher
 * PC_MIN_CELL), pour caler la fenêtre de la transition Infini sur la hauteur réelle. `boardClientWidth` exclut les
 * bordures et la barre de défilement : la grille remplit exactement le reste.
 */
export function gridHeight(boardClientWidth: number, cols: number, rows: number, isMobile: boolean): number {
    const gap = isMobile ? MOBILE_GAP : PC_GAP;
    const innerW = boardClientWidth - 2 * (isMobile ? MOBILE_PAD : PC_PAD);
    const cell = isMobile ? MOBILE_CELL : Math.max(PC_MIN_CELL, (innerW - (cols - 1) * gap) / cols);
    return rows * cell + (rows - 1) * gap;
}
