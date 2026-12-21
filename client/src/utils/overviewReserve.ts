import { useLayoutEffect } from 'react';

/**
 * Publie la hauteur de la minimap dans `--overview-h` (racine du document) tant qu'elle est affichée. Démineur : la
 * minimap flotte au-dessus du plateau (qui ne change pas de taille) et la page gagne une marge basse de cette hauteur
 * pour la dégager (globals.css). Hexcells : la scène réserve cette hauteur sous le plateau.
 */
export function useOverviewReserve(heightPx: number) {
    useLayoutEffect(() => {
        if (!heightPx) return;
        const root = document.documentElement.style;
        root.setProperty('--overview-h', `${heightPx}px`);
        return () => {
            root.removeProperty('--overview-h');
        };
    }, [heightPx]);
}
