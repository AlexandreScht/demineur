import { useLayoutEffect } from 'react';

/**
 * Publie la hauteur de la minimap dans `--overview-h` (racine du document) tant qu'elle est affichée :
 * la scène de jeu réserve cette hauteur sous le plateau (globals.css), pour que la minimap, fixe,
 * ne recouvre jamais une case, quel que soit le défilement du plateau.
 */
export function useOverviewReserve(heightPx: number) {
    useLayoutEffect(() => {
        if (!heightPx) return;
        const root = document.documentElement.style;
        root.setProperty('--overview-h', `${heightPx}px`);
        return () => { root.removeProperty('--overview-h'); };
    }, [heightPx]);
}
