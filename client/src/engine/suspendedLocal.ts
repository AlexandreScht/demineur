// Partie locale mise de côté le temps de rejoindre une autre salle (invitation, demande acceptée, code saisi).
// Sa sauvegarde n'est supprimée qu'une fois l'init de la destination reçue ; si l'adhésion échoue (« Hôte
// injoignable », salle introuvable), la page la rouvre depuis cette sauvegarde intacte.

export interface Suspendable {
    suspend(): void;
    discard(): void;
    room: { data: { roomId: string | null } };
}

export class SuspendedLocal {
    private held: { client: Suspendable; roomId: string } | null = null;

    get pending() {
        return this.held !== null;
    }

    hold(client: Suspendable) {
        client.suspend();
        this.held ??= { client, roomId: client.room.data.roomId ?? '' }; // la première reste celle à restaurer
    }

    /** La destination a envoyé son init : la partie locale est abandonnée pour de bon. */
    confirm() {
        const held = this.held;
        this.held = null;
        held?.client.discard();
    }

    /** L'adhésion a échoué : renvoie la salle locale à restaurer, ou null si rien n'était suspendu. */
    abort(): string | null {
        const held = this.held;
        this.held = null;
        return held ? held.roomId : null;
    }
}
