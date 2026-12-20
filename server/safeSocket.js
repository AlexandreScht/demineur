// Filet de sécurité des listeners Socket.IO : une exception (synchrone ou promesse rejetée) levée par un
// handler ne doit jamais arrêter le processus, donc toutes les parties en cours. Elle est journalisée et,
// si le client attend un accusé, il reçoit { ok: false, reason: 'INTERNAL' } (une seule réponse par ack).
function guardSocket(socket, log = console.error) {
  const on = socket.on.bind(socket);
  socket.on = (event, handler) => on(event, (...args) => {
    const last = args.length - 1;
    let acked = false;
    if (last >= 0 && typeof args[last] === 'function') {
      const ack = args[last];
      args[last] = (...reply) => {
        if (acked) return;
        acked = true;
        ack(...reply);
      };
    }
    const fail = (err) => {
      log(`Socket handler error (${event}):`, err);
      if (!acked && last >= 0 && typeof args[last] === 'function') args[last]({ ok: false, reason: 'INTERNAL' });
    };
    try {
      const out = handler(...args);
      if (out && typeof out.then === 'function') out.then(undefined, fail);
    } catch (err) {
      fail(err);
    }
  });
  return socket;
}

// Dernier recours (timers, callbacks hors listener) : journaliser sans arrêter le serveur.
function installProcessGuards(proc = process, log = console.error) {
  proc.on('unhandledRejection', (reason) => log('Unhandled rejection:', reason));
  proc.on('uncaughtException', (err) => log('Uncaught exception:', err));
}

module.exports = { guardSocket, installProcessGuards };
