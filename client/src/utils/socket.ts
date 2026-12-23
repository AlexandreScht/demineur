import { io } from 'socket.io-client';
import { watchConnection } from './watchdog.ts';
import manifest from '../engine/manifest.json' with { type: 'json' };

const URL = process.env.NEXT_PUBLIC_SOCKET_URL || 'http://localhost:3005';
const localFirst = process.env.NEXT_PUBLIC_LOCAL_FIRST === '1' || process.env.NEXT_PUBLIC_LOCAL_FIRST === 'true';

export const socket = io(URL, {
    autoConnect: false,
    // WebSocket d'emblée (plus de négociation polling puis montée à chaque (re)connexion),
    // avec repli sur le polling si le WebSocket est bloqué.
    transports: ['websocket', 'polling'],
    tryAllTransports: true,
    // Annonce que ce client applique versus:delta / hex:delta (renvoyé à chaque reconnexion). Un serveur
    // ou un client plus ancien s'en tient aux états complets. `board` : version du moteur, qui active le Versus
    // joué chez le client si le serveur a la même (coupe-circuit : NEXT_PUBLIC_LOCAL_FIRST).
    auth: localFirst ? { deltas: 1, board: manifest.engineVersion } : { deltas: 1 },
    // Après une coupure : reprise rapide, et une tentative restée sans réponse est abandonnée pour la suivante.
    reconnectionDelay: 300,
    reconnectionDelayMax: 3000,
    timeout: 8000,
});

if (typeof window !== 'undefined') watchConnection(socket, { window, document });
