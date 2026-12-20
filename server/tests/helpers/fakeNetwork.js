'use strict';
// Réseau Socket.IO factice pour les tests de deltas : sockets, salles, diffusion, et l'annonce
// « deltas » de l'auth de connexion. Chaque message reçu est recopié via JSON, comme sur le fil
// (undefined disparaît, Infinity devient null) et sa taille est mesurée.

function wire(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function createFakeNetwork() {
  const sockets = new Map(); // id -> socket factice
  const rooms = new Map(); // salle -> Set d'ids (chaque socket est aussi dans la salle de son id)

  const expand = (target) => {
    const ids = new Set();
    for (const name of Array.isArray(target) ? target : [target]) {
      for (const id of rooms.get(name) ?? []) ids.add(id);
    }
    return ids;
  };

  const deliver = (ids, event, payload, except = null) => {
    const json = JSON.stringify(payload);
    for (const id of ids) {
      if (id === except) continue;
      const socket = sockets.get(id);
      if (!socket) continue;
      socket.inbox.push({ event, payload: json === undefined ? undefined : JSON.parse(json), bytes: json ? Buffer.byteLength(json) : 0 });
    }
  };

  const io = {
    sockets: { sockets, adapter: { rooms } },
    to: target => ({ emit: (event, payload) => deliver(expand(target), event, payload) }),
  };

  // `handlers` : fonctions (io, socket) qui enregistrent les handlers sur la socket.
  function connect(id, { deltas = false, account = null, handlers = [] } = {}) {
    const listeners = new Map();
    const socket = {
      id,
      userAccount: account,
      handshake: { auth: deltas ? { deltas: 1 } : {} },
      rooms: new Set([id]),
      inbox: [],
      on: (event, handler) => listeners.set(event, handler),
      emit: (event, payload) => deliver([id], event, payload),
      to: target => ({ emit: (event, payload) => deliver(expand(target), event, payload, id) }),
      join: (room) => {
        socket.rooms.add(room);
        if (!rooms.has(room)) rooms.set(room, new Set());
        rooms.get(room).add(id);
      },
      leave: (room) => {
        socket.rooms.delete(room);
        rooms.get(room)?.delete(id);
      },
      receive: (event, ...args) => listeners.get(event)(...args),
      // Messages reçus depuis la dernière lecture (la boîte est vidée).
      drain: () => socket.inbox.splice(0),
      events: (name) => socket.inbox.filter(entry => entry.event === name),
    };
    sockets.set(id, socket);
    rooms.set(id, new Set([id]));
    for (const register of handlers) register(io, socket);
    return socket;
  }

  function disconnect(socket) {
    for (const room of [...socket.rooms]) socket.leave(room);
    sockets.delete(socket.id);
    rooms.delete(socket.id);
  }

  return { io, sockets, rooms, connect, disconnect };
}

module.exports = { createFakeNetwork, wire };
