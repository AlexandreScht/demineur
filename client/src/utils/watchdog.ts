// Coupure silencieuse (Wi-Fi perdu sans fermeture) : socket.io ne s'en aperçoit qu'à son propre délai de ping
// (20 + 25 s). Deux `net:ping` sans réponse de suite recréent la connexion, en une dizaine de secondes au plus.
import { PING_INTERVAL_MS, PING_TIMEOUT_MS } from './connectionStatus.ts';

export interface Watched {
    connected: boolean;
    timeout(ms: number): { emitWithAck(event: 'net:ping', sentAt: number): Promise<unknown> };
    disconnect(): unknown;
    connect(): unknown;
}

export interface Page {
    window: EventTarget;
    document: EventTarget & { visibilityState: string };
}

export function watchConnection(socket: Watched, page: Page): () => void {
    let checking = false;
    const answers = () => socket.timeout(PING_TIMEOUT_MS).emitWithAck('net:ping', Date.now()).then(() => true, () => false);

    const check = async () => {
        if (checking || !socket.connected) return;
        checking = true;
        try {
            // Le second ping distingue un paquet perdu d'une liaison morte ; une socket déjà fermée n'a rien à faire.
            if (await answers() || !socket.connected || await answers() || !socket.connected) return;
            // Une nouvelle connexion part tout de suite, sans attendre la fermeture de l'ancienne.
            socket.disconnect();
            socket.connect();
        } finally {
            checking = false;
        }
    };
    const visible = () => {
        if (page.document.visibilityState === 'visible') void check();
    };
    const online = () => void check();

    const timer = setInterval(online, PING_INTERVAL_MS);
    page.window.addEventListener('online', online);
    page.document.addEventListener('visibilitychange', visible);
    return () => {
        clearInterval(timer);
        page.window.removeEventListener('online', online);
        page.document.removeEventListener('visibilitychange', visible);
    };
}
