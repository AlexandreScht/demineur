// Mesure de latence côté client : l'ack part dès réception, sans passer par le moindre état.
function registerNetHandlers(io, socket) {
  socket.on('net:ping', (sentAt, ack) => {
    if (typeof ack === 'function') ack(Date.now());
  });
}

module.exports = { registerNetHandlers };
