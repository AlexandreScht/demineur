import Game from './gameLogic.js';
import type { Generation, Task, GenerationOptions } from './types';

self.onmessage = ({ data }: MessageEvent<{ id: number; type: Task; payload: Generation }>) => {
    const {
        id,
        type,
        payload: { config: c, seed, start, lastRow },
    } = data;
    try {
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
