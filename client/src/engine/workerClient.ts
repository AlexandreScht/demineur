import { randomSeed } from './rng.js';
import type { Generation, Result, Task } from './types';

let serial = 0;
let idle: Worker | undefined;
const spawn = () => new Worker(new URL('./generator.worker.ts', import.meta.url));

// Fetch the worker chunk while online and retain it across infinite boards.
export function warmWorker() {
    if (idle || typeof Worker === 'undefined') return;
    try {
        const worker = spawn();
        idle = worker;
        worker.onerror = () => {
            if (idle === worker) idle = undefined;
            worker.terminate();
        };
    } catch {
        /* runTask will trigger the normal fallback */
    }
}

export function runTask(type: Task, payload: Generation, signal?: AbortSignal): Promise<Result> {
    return new Promise((resolve, reject) => {
        const worker = idle ?? spawn();
        idle = undefined;
        const id = ++serial;
        const timeout = setTimeout(() => fail('Délai de génération dépassé'), 5000);
        const cancel = () => fail('Annulé');
        function dispose(reuse = false) {
            clearTimeout(timeout);
            signal?.removeEventListener('abort', cancel);
            worker.onmessage = worker.onerror = null;
            if (reuse && !idle) idle = worker;
            else worker.terminate();
        }
        function fail(reason: string) {
            dispose();
            reject(new Error(reason));
        }
        signal?.addEventListener('abort', cancel);
        worker.onerror = (event) => {
            event.preventDefault();
            fail(event.message);
        };
        worker.onmessage = ({ data }) => {
            if (data.id !== id) return;
            dispose(data.ok);
            if (data.ok) resolve(data.result);
            else reject(new Error(data.error));
        };
        try {
            worker.postMessage({ id, type, payload: { seed: randomSeed(), ...payload } });
        } catch (err) {
            fail(String(err));
        }
    });
}
