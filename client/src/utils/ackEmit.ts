// Émission Socket.IO avec accusé de réception. Fichier sans import de valeur : testé par node
// (tests/ackEmit.test.mjs) avec une socket factice.
//
// Contrat avec le serveur : `ack({ ok: true })` quand l'action a été prise en compte, `ack({ ok: false, reason })`
// quand elle est refusée ou sans effet. Un serveur plus ancien n'appelle jamais l'accusé : l'émission expire
// alors (`timeout`), ce qui n'empêche pas l'action d'avoir été appliquée (l'état serveur fait foi).

export interface AckResult {
    ok: boolean;
    reason?: string;
    /** Aucun accusé avant l'échéance (serveur plus ancien, coupure, erreur côté serveur). */
    timeout?: boolean;
    /** Socket hors ligne : rien n'a été émis. */
    offline?: boolean;
}

export interface AckSocket {
    connected: boolean;
    timeout(ms: number): { emit(event: string, ...args: unknown[]): unknown };
}

/** Une marque est traitée tout de suite par le serveur : un accusé qui tarde est un échec. */
export const MARK_ACK_MS = 4000;
/** Une révélation peut attendre la génération du plateau (No-Guess) : échéance plus large. */
export const REVEAL_ACK_MS = 6000;

/** `ack()` ou `ack({ ok: true })` valent succès ; seul `{ ok: false }` est un refus. */
export function parseAck(response: unknown): AckResult {
    if (response && typeof response === 'object' && (response as { ok?: unknown }).ok === false) {
        const { reason } = response as { reason?: unknown };
        return typeof reason === 'string' ? { ok: false, reason } : { ok: false };
    }
    return { ok: true };
}

/** Émet `event` et résout avec l'issue de l'accusé. Ne rejette jamais. */
export function emitWithAck(socket: AckSocket, event: string, payload: unknown, timeoutMs = MARK_ACK_MS): Promise<AckResult> {
    // Hors ligne, socket.io mettrait l'émission en tampon pour l'envoyer avant la ré-adhésion à la salle : inutile.
    if (!socket.connected) return Promise.resolve({ ok: false, offline: true });
    return new Promise(resolve => {
        socket.timeout(timeoutMs).emit(event, payload, (error: unknown, response?: unknown) => {
            resolve(error ? { ok: false, timeout: true } : parseAck(response));
        });
    });
}
