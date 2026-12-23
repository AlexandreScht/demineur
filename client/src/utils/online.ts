import { toast } from 'sonner';

// Compte créé sur l'appareil, pas encore enregistré au serveur : amis, coop et Versus sont « Hors ligne ».
let unconfirmed = false;
export const setUnconfirmed = (value: boolean) => { unconfirmed = value; };
export const isUnconfirmed = () => unconfirmed;

/**
 * Commande de jeu : rien n'est mis en tampon hors ligne. socket.io rejouerait l'envoi au retour du réseau,
 * sur l'écran du moment (partie lancée en différé par-dessus une autre, B1) : on le dit et on n'envoie rien.
 */
export function requireOnline(socket: { connected: boolean }): boolean {
    const online = socket.connected && !unconfirmed;
    if (!online) toast.error('Hors ligne', { id: 'offline' });
    return online;
}
