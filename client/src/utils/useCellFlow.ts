"use client";
import { useLayoutEffect, useState, useSyncExternalStore } from 'react';
import type { RefObject } from 'react';
import { createCellFlow, setPressed } from './cellFlow';
import type { CellKey, CellState } from './cellRules';

interface Options {
    /** Dernier état serveur d'une case (relu à chaque appel : toujours la vue la plus récente). */
    cellState: (key: CellKey) => CellState | undefined;
    /** Élément qui contient les cases `data-cell` (pour l'aspect « enfoncé », sans rendu React). */
    root: RefObject<Element | null>;
    /** La vue serveur affichée : chaque nouvelle valeur réconcilie les actions en vol. */
    view: unknown;
    /** Change avec le plateau (nouvelle partie, niveau suivant) : les actions en vol sont oubliées. */
    resetKey?: string | number;
    canSend?: () => boolean;
}

/**
 * Actions en vol d'un plateau serveur (voir utils/cellFlow.ts) : renvoie la file et les marques optimistes à
 * poser sur la vue serveur. Seul un changement de marque re-rend le composant ; « enfoncé » est posé sur le DOM.
 */
export function useCellFlow({ cellState, root, view, resetKey, canSend }: Options) {
    const [flow] = useState(() => createCellFlow());
    // Rebranché à chaque rendu : la file lit toujours la dernière vue serveur et le dernier état de connexion.
    useLayoutEffect(() => {
        flow.configure({
            cellState,
            canSend,
            onPressed: (key, pressed) => setPressed(root.current, key, pressed),
        });
    });
    const marks = useSyncExternalStore(flow.subscribe, flow.marks, flow.marks);

    useLayoutEffect(() => { flow.reconcile(); }, [flow, view]);
    useLayoutEffect(() => { flow.reset(); }, [flow, resetKey]);
    useLayoutEffect(() => () => flow.reset(), [flow]);

    return { flow, marks };
}
