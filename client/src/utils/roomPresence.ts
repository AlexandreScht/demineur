// Nombre de membres de chaque salle, tel qu'annoncé par le serveur (`room_presence`).
// Sert à ne pas émettre les curseurs quand personne ne peut les recevoir.
// Fichier sans import : testé directement par node (tests/roomPresence.test.mjs).

export interface RoomPresence {
    set(roomId: string, count: number): void;
    /** Faux seulement si le serveur a annoncé que le joueur est seul ; sans information, on suppose du monde. */
    hasPeers(roomId: string): boolean;
    forget(roomId: string): void;
    reset(): void;
}

export function createRoomPresence(): RoomPresence {
    const counts = new Map<string, number>();
    return {
        set: (roomId, count) => { counts.set(roomId, count); },
        hasPeers: roomId => (counts.get(roomId) ?? 2) > 1,
        forget: roomId => { counts.delete(roomId); },
        reset: () => counts.clear(),
    };
}

/** Instance unique, alimentée par page.tsx. */
export const roomPresence = createRoomPresence();
