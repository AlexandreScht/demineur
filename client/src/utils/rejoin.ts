// Quelle salle serveur rejoindre quand la socket se reconnecte ? (voir page.tsx)
// Fichier sans import : testé directement par node (tests/rejoin.test.mjs).

export interface ActiveRoom {
    /** Salle Versus (lobby ou match). */
    versusRoomId?: string | null;
    /** Salle Hexcells en cours. */
    hexRoomId?: string | null;
    /** Salle Démineur, seulement une fois la partie initialisée. */
    roomId?: string | null;
}

export interface RejoinAccount { pseudo: string; tag: string }

/** Événement et arguments à ré-émettre, ou null si aucune salle n'est active. */
export function rejoinCall(
    active: ActiveRoom,
    account?: RejoinAccount | null,
): { event: string; args: unknown[] } | null {
    if (active.versusRoomId) return { event: 'versus:join_room', args: [{ roomId: active.versusRoomId }] };
    if (active.hexRoomId) return { event: 'hex:join_room', args: [{ roomId: active.hexRoomId }] };
    if (active.roomId) return { event: 'join_room', args: [active.roomId, account?.pseudo, account?.tag] };
    return null;
}
