// Options du serveur Socket.IO. Les transports ne sont volontairement pas forcés
// (polling + websocket par défaut) : le client décide de la montée en websocket.
module.exports = {
  cors: {
    origin: "*", // A restreindre en prod
    methods: ["GET", "POST"]
  },
  // Compresse seulement les gros messages (grilles, états de match) ; les petits
  // (curseurs, marques) restent bruts pour ne pas payer le coût de zlib.
  perMessageDeflate: { threshold: 1024 },
  // Ping plus fréquent que le défaut (25 s) pour garder les connexions mobiles/proxys vivantes,
  // timeout plus tolérant (défaut 20 s) ; détection d'une connexion morte inchangée (45 s max).
  pingInterval: 20000,
  pingTimeout: 25000,
};
