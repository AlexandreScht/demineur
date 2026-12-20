// Curseurs des partenaires, par identifiant (sans DOM ni React), testé par node (tests/partnerCursors.test.mjs).

export interface PartnerCursor {
    x: number;
    y: number;
    role: 'P1' | 'P2';
}

export type PartnerCursors = { [id: string]: PartnerCursor };

/** Nouvelle position d'un curseur ; renvoie `prev` tel quel si rien ne change (React ne re-rend pas). */
export function moveCursor(prev: PartnerCursors, id: string, { x, y, role }: PartnerCursor): PartnerCursors {
    const old = prev[id];
    if (old && old.x === x && old.y === y && old.role === role) return prev;
    return { ...prev, [id]: { x, y, role } };
}

/** Retire un curseur ; renvoie `prev` tel quel s'il n'y était pas. */
export function removeCursor(prev: PartnerCursors, id: string): PartnerCursors {
    if (!(id in prev)) return prev;
    const next = { ...prev };
    delete next[id];
    return next;
}
