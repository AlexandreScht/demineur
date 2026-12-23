// L'auth Socket.IO annonce la version du moteur (mode local) seulement quand NEXT_PUBLIC_LOCAL_FIRST est actif :
// c'est le coupe-circuit du Versus chez le client.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import manifest from '../src/engine/manifest.json' with { type: 'json' };

const load = async (flag, key) => {
    if (flag === undefined) delete process.env.NEXT_PUBLIC_LOCAL_FIRST;
    else process.env.NEXT_PUBLIC_LOCAL_FIRST = flag;
    return (await import(`../src/utils/socket.ts?${key}`)).socket;
};

test('actif : deltas et version du moteur ; coupé : deltas seuls', async () => {
    for (const [flag, key] of [['1', 'on'], ['true', 'true']]) {
        assert.deepEqual((await load(flag, key)).auth, { deltas: 1, board: manifest.engineVersion });
    }
    for (const [flag, key] of [[undefined, 'absent'], ['0', 'off']]) {
        assert.deepEqual((await load(flag, key)).auth, { deltas: 1 });
    }
});
