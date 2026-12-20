import { io } from 'socket.io-client';

const URL = process.env.NEXT_PUBLIC_SOCKET_URL || 'http://localhost:3005';

export const socket = io(URL, {
    autoConnect: false,
    // WebSocket d'emblée (plus de négociation polling puis montée à chaque (re)connexion),
    // avec repli sur le polling si le WebSocket est bloqué.
    transports: ['websocket', 'polling'],
    tryAllTransports: true,
    // Annonce que ce client applique versus:delta / hex:delta (renvoyé à chaque reconnexion). Un serveur
    // ou un client plus ancien s'en tient aux états complets.
    auth: { deltas: 1 },
});
