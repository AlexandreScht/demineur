import Game from './gameLogic.js';
import { replayBatch, buildNextBoard, restoreHex, revealCell, serializeHex } from './engine/hexRoom.js';
import type { Generation, Task, GenerationOptions } from './types';

// Hexcells : les mêmes fonctions que sur le fil principal, sur une copie de la partie.
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- messages internes, produits par localHexRoom.ts
function hexTask(type: Task, payload: any) {
    if (type === 'hex:replay') return replayBatch(payload);
    if (type === 'hex:nextBoard') return { board: buildNextBoard(payload.config, payload.seed) };
    const game = restoreHex(payload.config, payload.state);
    const result = revealCell(game, payload.col, payload.row);
    return { state: serializeHex(game), result };
}

self.onmessage = ({ data }: MessageEvent<{ id: number; type: Task; payload: Generation }>) => {
    const { id, type, payload } = data;
    if ((type as string) === 'ping') return self.postMessage({ id, ok: true }); // chargé : voir rewarmWorker
    try {
        if (type.startsWith('hex:')) {
            self.postMessage({ id, ok: true, result: hexTask(type, payload) });
            return;
        }
        const { config: c, seed, start, lastRow } = payload;
        const game = new Game(
            c.rows,
            c.cols,
            c.minesCount,
            c.mode,
            c.hp,
            c.difficulty,
            c.customScans,
            c.allowLying,
            c.lyingChance,
            c,
        );
        game.initializeEmptyGrid();
        const meta =
            type === 'ms:generate'
                ? game.generateNoGuess(start!.x, start!.y, { seed } as GenerationOptions)
                : game.initializeNextLevel(lastRow, { seed, noGuess: c.noGuess } as GenerationOptions);
        self.postMessage({ id, ok: true, result: { grid: game.grid, minesCount: game.minesCount, meta } });
    } catch (error) {
        self.postMessage({ id, ok: false, error: String(error) });
    }
};
