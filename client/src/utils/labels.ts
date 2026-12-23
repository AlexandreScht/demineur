// Libellés français des valeurs et des motifs d'erreur venus du serveur. Aucun import : testé par node
// (tests/labels.test.mjs).

const DIFFICULTIES: Record<string, string> = {
    easy: 'Facile',
    medium: 'Moyen',
    hard: 'Difficile',
    hardcore: 'Extrême',
    custom: 'Personnalisé',
};

export const difficultyLabel = (difficulty?: string | null): string =>
    difficulty ? DIFFICULTIES[difficulty] ?? difficulty : '';

const ERRORS: Record<string, string> = {
    // Versus (server/versus/match.js, server/handlers/versus.js)
    FULL: 'Ce salon est complet',
    STARTED: 'La partie a déjà commencé',
    ALREADY_STARTED: 'La partie a déjà commencé',
    NOT_FOUND: 'Salon introuvable',
    NOT_HOST: "Seul l'hôte peut lancer le duel",
    NOT_ENOUGH_PLAYERS: 'Il faut deux joueurs pour lancer le duel',
    INTERNAL: 'Erreur du serveur, réessayez',
    // Comptes, amis, invitations, salles (messages anglais du serveur)
    'Room not found': 'Salle introuvable',
    'Server error': 'Erreur du serveur, réessayez',
    'Pseudo cannot be empty': 'Le pseudo ne peut pas être vide',
    'Could not allocate a unique tag, please retry': 'Aucun tag disponible, réessayez',
    'Not logged in': 'Connectez-vous pour continuer',
    'Invalid friend identifier': 'Identifiant invalide',
    "Can't add yourself": 'Vous ne pouvez pas vous ajouter vous-même',
    'Too many requests, slow down': 'Trop de demandes, réessayez dans un instant',
    'Too many invites, slow down': "Trop d'invitations, réessayez dans un instant",
    'Account not found': 'Compte introuvable',
    'Already in your list': 'Déjà dans votre liste',
    'Request already pending': 'Demande déjà en attente',
    'Friend is not in a game': "Cet ami n'est pas en partie",
    'Friend is offline': 'Cet ami est hors ligne',
    'Invalid invite payload': 'Invitation invalide',
    "Can't invite yourself": 'Vous ne pouvez pas vous inviter vous-même',
    'Invite not found': 'Invitation introuvable',
    'Invite expired': 'Invitation expirée',
    'Room is no longer active': "La salle n'est plus active",
};

/** Motif à afficher : sa traduction, sinon le message tel quel. Un code inconnu (MAJUSCULES) n'est jamais montré brut. */
export function errorLabel(reason: string | undefined | null, fallback = 'Erreur serveur'): string {
    if (!reason) return fallback;
    if (Object.hasOwn(ERRORS, reason)) return ERRORS[reason];
    return /^[A-Z0-9_]+$/.test(reason) ? fallback : reason;
}

/** Gains d'un plateau Versus terminé. Démineur : { toolRestored, heartRestored } ; Hexcells : { hint, heart }. */
export function rewardGains(rewards: unknown): string[] {
    const r = (rewards ?? {}) as { heart?: number; heartRestored?: boolean; scan?: number; toolRestored?: boolean; hint?: number };
    return [
        (r.heart || r.heartRestored) && '+1 ♥',
        (r.scan || r.toolRestored) && '+1 scanner',
        r.hint && '+1 aide',
    ].filter((gain): gain is string => Boolean(gain));
}
