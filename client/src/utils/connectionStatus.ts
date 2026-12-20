// Qualité de la connexion au serveur, déduite de la latence du dernier `net:ping`.
// Fichier sans import : testé directement par node (tests/connectionStatus.test.mjs).

export const PING_INTERVAL_MS = 5000;
export const PING_TIMEOUT_MS = 3000;
export const GOOD_LATENCY_MS = 150;
export const WARN_LATENCY_MS = 400;

export type ConnectionLevel = 'good' | 'warn' | 'bad' | 'offline' | 'unknown';

export interface ConnectionState {
    connected: boolean;
    /** Aller-retour du dernier ping en ms ; PING_TIMEOUT_MS si le serveur n'a pas répondu à temps ; null avant la première mesure. */
    latency: number | null;
}

export function connectionLevel({ connected, latency }: ConnectionState): ConnectionLevel {
    if (!connected) return 'offline';
    if (latency === null) return 'unknown';
    if (latency < GOOD_LATENCY_MS) return 'good';
    if (latency < WARN_LATENCY_MS) return 'warn';
    return 'bad';
}

export function connectionLabel(state: ConnectionState): string {
    const level = connectionLevel(state);
    if (level === 'offline') return 'Hors ligne';
    if (level === 'unknown' || state.latency === null) return 'Connexion…';
    return state.latency >= PING_TIMEOUT_MS ? 'Réseau lent' : `${Math.round(state.latency)} ms`;
}
