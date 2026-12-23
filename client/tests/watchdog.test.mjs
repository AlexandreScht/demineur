// Coupure silencieuse : deux pings sans réponse de suite recréent la connexion, sans fausse coupure.
import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { watchConnection } from '../src/utils/watchdog.ts';

const flush = () => new Promise((resolve) => setImmediate(resolve));
const stops = [];
afterEach(() => {
    stops.splice(0).forEach((stop) => stop());
    mock.timers.reset();
});

/** Socket factice : `replies` dit, ping après ping, si le serveur répond (true ensuite). */
function setup(replies = []) {
    mock.timers.enable({ apis: ['setInterval'] });
    const socket = {
        connected: true,
        pings: 0,
        restarts: 0,
        timeout: () => ({
            emitWithAck: () => {
                socket.pings++;
                return (replies.shift() ?? true) ? Promise.resolve() : Promise.reject(new Error('timeout'));
            },
        }),
        disconnect() { socket.connected = false; socket.restarts++; return socket; },
        connect() { socket.connected = true; return socket; },
    };
    const page = {
        window: new EventTarget(),
        document: Object.assign(new EventTarget(), { visibilityState: 'visible' }),
    };
    stops.push(watchConnection(socket, page));
    const tick = async () => { mock.timers.tick(5000); await flush(); await flush(); };
    return { socket, page, tick };
}

test('le serveur répond : la connexion reste en place', async () => {
    const { socket, tick } = setup();
    await tick();
    await tick();
    assert.equal(socket.pings, 2);
    assert.equal(socket.restarts, 0);
});

test('un seul ping perdu (réseau lent) : un second part aussitôt, la connexion reste', async () => {
    const { socket, tick } = setup([false, true]);
    await tick();
    assert.equal(socket.pings, 2);
    assert.equal(socket.restarts, 0);
});

test('deux pings perdus de suite : la connexion est recréée une fois', async () => {
    const { socket, tick } = setup([false, false]);
    await tick();
    assert.equal(socket.restarts, 1);
    await tick();
    assert.equal(socket.restarts, 1);
});

test('déconnecté : aucun ping, la reconnexion de socket.io suffit', async () => {
    const { socket, tick } = setup();
    socket.connected = false;
    await tick();
    assert.equal(socket.pings, 0);
});

test('réseau retrouvé ou retour au premier plan : vérification immédiate', async () => {
    const { socket, page } = setup();
    page.window.dispatchEvent(new Event('online'));
    await flush();
    assert.equal(socket.pings, 1);
    page.document.dispatchEvent(new Event('visibilitychange'));
    await flush();
    assert.equal(socket.pings, 2);
    page.document.visibilityState = 'hidden';
    page.document.dispatchEvent(new Event('visibilitychange'));
    await flush();
    assert.equal(socket.pings, 2);
});
