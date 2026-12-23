// Génération dans un worker (engine/workerClient.ts) : un seul à la fois, gardé en réserve, arrêté à l'annulation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateTask } from '../src/engine/workerClient.ts';

const workers = [];
globalThis.Worker = class {
    constructor() {
        this.dead = false;
        workers.push(this);
    }
    postMessage(message) {
        this.task = message;
    }
    terminate() {
        this.dead = true;
    }
    reply(result) {
        this.onmessage({ data: { id: this.task.id, ok: true, result } });
    }
};

const payload = { config: { noGuess: true }, start: { x: 0, y: 0 } };

test('un seul worker même avec huit cœurs, réutilisé par la demande suivante', async () => {
    Object.defineProperty(globalThis, 'navigator', { value: { hardwareConcurrency: 8 }, configurable: true });
    const first = generateTask('ms:generate', payload);
    assert.equal(workers.length, 1);
    workers[0].reply({ name: 'plateau' });
    assert.equal((await first).name, 'plateau');
    const next = generateTask('ms:nextLevel', { lastRow: [] });
    assert.equal(workers.length, 1);
    workers[0].reply({});
    await next;
});

test('annulation : le worker est arrêté ; demande déjà annulée : aucun n’est créé', async () => {
    const controller = new AbortController();
    const result = generateTask('ms:generate', payload, controller.signal);
    const busy = workers.at(-1);
    controller.abort();
    await assert.rejects(result);
    assert.equal(busy.dead, true);
    const count = workers.length;
    await assert.rejects(generateTask('ms:generate', payload, controller.signal));
    assert.equal(workers.length, count);
});
