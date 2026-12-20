"use client";
import { useEffect, useState } from 'react';
import { socket } from './socket';
import { PING_INTERVAL_MS, PING_TIMEOUT_MS, type ConnectionState } from './connectionStatus';

/** État de la connexion au serveur : connecté ou non, et latence mesurée par `net:ping` toutes les 5 s. */
export function useConnection(): ConnectionState {
    const [state, setState] = useState<ConnectionState>(() => ({ connected: socket.connected, latency: null }));

    useEffect(() => {
        let timer: ReturnType<typeof setInterval> | null = null;

        const ping = () => {
            if (!socket.connected) return;
            const sentAt = performance.now();
            socket.timeout(PING_TIMEOUT_MS).emit('net:ping', Date.now(), (err: Error | null) => {
                setState(s => ({ ...s, latency: err ? PING_TIMEOUT_MS : performance.now() - sentAt }));
            });
        };
        const stop = () => {
            if (timer !== null) clearInterval(timer);
            timer = null;
        };
        const start = () => {
            stop();
            ping();
            timer = setInterval(ping, PING_INTERVAL_MS);
        };
        const onConnect = () => {
            setState({ connected: true, latency: null });
            start();
        };
        const onDisconnect = () => {
            stop();
            setState({ connected: false, latency: null });
        };

        socket.on('connect', onConnect);
        socket.on('disconnect', onDisconnect);
        // Monté alors que la socket est déjà connectée : démarrer tout de suite.
        if (socket.connected) start();
        return () => {
            stop();
            socket.off('connect', onConnect);
            socket.off('disconnect', onDisconnect);
        };
    }, []);

    return state;
}
