import { useLayoutEffect } from 'react';

/**
 * Publie la taille de la minimap dans `--overview-h` / `--overview-w` (racine du document) tant qu'elle est affichée :
 * la scène de jeu réserve cette hauteur sous le plateau (globals.css), pour que la minimap, fixe,
 * ne recouvre jamais une case, quel que soit le défilement du plateau. La largeur (facultative) permet au plateau
 * Démineur sur PC de ne réserver cette hauteur que s'il passe sous la minimap en largeur.
 */
export function useOverviewReserve(heightPx: number, widthPx = 0) {
    useLayoutEffect(() => {
        if (!heightPx) return;
        const root = document.documentElement.style;
        root.setProperty('--overview-h', `${heightPx}px`);
        if (widthPx) root.setProperty('--overview-w', `${widthPx}px`);
        return () => {
            root.removeProperty('--overview-h');
            root.removeProperty('--overview-w');
        };
    }, [heightPx, widthPx]);
}
