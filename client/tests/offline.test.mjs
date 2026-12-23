// Coupe-circuit du hors-ligne (utils/offline.ts) : NEXT_PUBLIC_OFFLINE=0 désinscrit le service worker et vide ses
// caches, sans toucher à ceux des autres. Le service worker lui-même est prouvé par e2e/latence/70.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { removeOffline } from '../src/utils/offline.ts';

test('désinscrit tous les service workers et ne supprime que les caches deminor-', async () => {
    const unregistered = [];
    const caches = new Set(['deminor-page', 'deminor-static-1', 'deminor-static-2', 'autre']);
    await removeOffline(
        { getRegistrations: async () => ['a', 'b'].map((id) => ({ unregister: async () => unregistered.push(id) })) },
        { keys: async () => [...caches], delete: async (key) => caches.delete(key) },
    );
    assert.deepEqual(unregistered, ['a', 'b']);
    assert.deepEqual([...caches], ['autre']);
});
