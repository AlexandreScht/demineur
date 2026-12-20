import { createGame } from './engine/msJournal.js';
import { toCellView } from './views.js';
import type { LocalRoom } from './localRoom.ts';
import type { LocalEngine, Move, Snapshot } from './types';

export type Frame = Pick<Snapshot, 'marks' | 'counters'> & {
    roomId: string;
    ack?: number;
    boundary: boolean;
    generated: boolean;
};

// Rebuild from confirmed marks, then reapply only moves still in flight. Once
// the server generates a different board we only know enough to predict marks.
export class Prediction {
    room: LocalRoom;
    private serial = 0;
    private pending: (Move & { prediction: number })[] = [];
    private known: boolean;
    constructor(room: LocalRoom, resumed = false) {
        this.room = room;
        this.known = !resumed && room.game.isGenerated;
    }

    enqueue(move: Move) {
        const { type, x, y } = move;
        const mark = type === 'flag_cell' ? (move.mark ?? (this.room.game.grid[y][x].flag + 1) % 3) : undefined;
        const action = { ...move, mark, prediction: ++this.serial };
        this.pending.push(action);
        this.apply(action);
        return action;
    }

    private apply({ type, x, y, mark }: Move) {
        const { game, emit } = this.room;
        if (game.hp <= 0) return;
        if (type === 'flag_cell') {
            const cell = game.toggleFlag(x, y, mark);
            if (cell) emit('update_grid', [toCellView(cell)]);
        } else if (this.known && type === 'scan_cell') {
            const scan = game.scanCell(x, y);
            if (scan) {
                emit('update_grid', [toCellView(scan.cell)]);
                emit('update_scans', { scansAvailable: game.scansAvailable });
            }
        } else if (this.known) {
            const { changes, hitMine } = game.processClick(x, y);
            if (hitMine) emit('sync:hp', --game.hp);
            else if (changes.length)
                emit(
                    'update_grid',
                    changes.map((c) => toCellView(c)),
                );
        }
    }

    confirm(frame: Frame) {
        if (frame.boundary) {
            this.pending = [];
            this.known = false;
            this.room.game = createGame(this.room.data.config) as unknown as LocalEngine;
        }
        const { game, emit } = this.room;
        if (frame.ack) this.pending = this.pending.filter((a) => a.prediction > frame.ack!);
        if (!frame.generated) this.known = false;
        const corrections = [];
        for (const [i, c] of game.grid.flat().entries()) {
            const m = frame.marks[i];
            const scanned = m & 8 ? 'safe' : m & 16 ? 'mine' : null;
            const isOpen = !!(m & 4);
            const flag = m & 3;
            if (c.flag === flag && c.scanned === scanned && c.isOpen === isOpen) continue;
            Object.assign(c, { flag, scanned, isOpen });
            if (!isOpen || this.known) corrections.push(toCellView(c));
        }
        Object.assign(game, frame.counters);
        if (corrections.length && game.hp > 0) emit('update_grid', corrections);
        emit('sync:hp', game.hp);
        emit('update_scans', { scansAvailable: game.scansAvailable });
        for (const move of this.pending) this.apply(move);
    }
}
