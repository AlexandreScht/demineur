import { applyMsAction, extractGameConfig, clickCell } from './engine/msRoom.js';
import { compactBoard } from './engine/compactBoard.js';
import { createGame, initPayload, ended, applyGeneration } from './engine/msJournal.js';
import { toCellView } from './views.js';
import { append } from './localStore.ts';
import { generateTask } from './workerClient.ts';
import type {
    Board,
    GenerationOptions,
    Action,
    GameEvent,
    Generation,
    LocalEngine,
    LocalGame,
    Move,
    Result,
} from './types';

export class LocalRoom {
    game: LocalEngine;
    data: LocalGame;
    by?: string;
    generate = generateTask;
    emit: (name: string, payload?: unknown) => void;
    changed: (urgent: boolean) => void = () => {};
    private speculative?: { x: number; y: number; result: Promise<Result>; controller: AbortController };
    private controller = new AbortController();
    // The reducer captures references to already marked cells before awaiting the worker.
    // Later marks on previously untouched cells affect the empty grid only.
    private captured = new Set<number>();
    private transient = new Set<number>();

    constructor(data: LocalGame, emit: LocalRoom['emit'], restored?: LocalEngine) {
        this.data = data;
        this.emit = emit;
        this.game = restored ?? (createGame(data.config) as unknown as LocalEngine);
    }

    init() {
        this.emit('init_game', initPayload(this.game, 'P1'));
        if (!this.game.hp) {
            this.emit('game_over', {
                mines: this.game.grid
                    .flat()
                    .filter((c) => c.isMine)
                    .map((c) => toCellView(c, { reveal: true })),
            });
        } else if (ended(this.game)) this.emit('game_win');
        this.warmNext();
    }

    warmNext() {
        if (this.game.mode === 'infinite' && this.game.isGenerated && !this.data.coop) {
            const lastRow = this.game.grid.at(-1)!.map((c) => ({ ...c, isOpen: true, flag: 0 }));
            this.game._nextLevelPromise = this.precompute({ config: extractGameConfig(this.game), lastRow });
        }
    }

    speculate(x: number, y: number) {
        if (this.game.isGenerated || this.game.pending || !this.game.noGuess || this.data.coop) return;
        if (this.speculative?.x === x && this.speculative.y === y) return;
        this.speculative?.controller.abort();
        const controller = new AbortController();
        const result = this.generate(
            'ms:generate',
            { config: extractGameConfig(this.game), start: { x, y } },
            controller.signal,
        );
        // A long press or a scroll can discard this promise before a click consumes it.
        result.catch(() => {});
        this.speculative = { x, y, controller, result };
    }

    private precompute = (payload: Generation) =>
        this.generate('ms:nextLevel', payload, this.controller.signal).catch(() => null);

    stop() {
        this.controller.abort();
        this.speculative?.controller.abort();
        this.speculative = undefined;
        this.transient.clear();
    }

    restart() {
        this.stop();
        this.controller = new AbortController();
        this.game = createGame(this.data.config) as unknown as LocalEngine;
        append(this.data, this.game, { k: 'r' });
        this.init();
        this.changed(true);
    }

    /** Premier clic généré en coop mais jamais confirmé : même plateau, journalisé comme un premier clic local. */
    adopt(x: number, y: number, board: Board) {
        if (this.game.isGenerated) return void this.play({ type: 'click_cell', x, y });
        applyGeneration(this.game, board, [x, y]);
        clickCell(this.game, x, y);
        append(this.data, this.game, { k: 'gen', x, y, board });
        this.emit('update_mines', { mines: this.game.minesCount });
        this.emit('update_grid', this.game.grid.flat().map((c) => toCellView(c)));
        this.warmNext();
        this.changed(true);
    }

    async play(move: Move) {
        const game = this.game;
        if (this.controller.signal.aborted || ended(game) || !game.isValid(move.x, move.y)) return;
        const { type, x, y } = move;
        // Pending on a generated board = next Infini level being loaded. The rewards are already
        // applied: a scan logged now would be replayed before them and restore a tool on reload.
        if (game.pending && (type === 'click_cell' || game.isGenerated)) return;
        if (!game.isGenerated && type === 'click_cell') {
            this.captured.clear();
            game.grid.flat().forEach((cell, i) => {
                if (cell.flag || cell.scanned) this.captured.add(i);
            });
        }
        if (game.pending && !game.isGenerated && !this.captured.has(y * game.cols + x)) {
            this.transient.add(y * game.cols + x);
        }
        const mark = type === 'flag_cell' ? (move.mark ?? (game.grid[y][x].flag + 1) % 3) : undefined;
        const action: Omit<Action, 'seq' | 't'> = {
            k: type === 'flag_cell' ? 'f' : type === 'scan_cell' ? 's' : 'c',
            x,
            y,
            m: mark,
        };
        const first = !game.isGenerated;
        const current = () => game === this.game && !this.controller.signal.aborted;
        let seed = 0;
        let generated = false;
        const onEvent = ({ name, payload }: GameEvent) => {
            if (!current()) return;
            if (name === 'update_mines' && first) {
                game.start = [x, y];
                action.k = 'gen';
                action.board = compactBoard(game, game.start, seed);
                if (generated && this.transient.size) action.transient = [...this.transient];
                this.transient.clear();
            } else if (name === 'level_complete') {
                game.start = null;
                if (!action.board) action.k = 'lvl';
                action.next = compactBoard(game);
            }
            this.emit(name, payload);
        };
        const result = applyMsAction(
            game,
            { ...move, mark, by: this.by },
            {
                onEvent,
                isCurrent: current,
                generate: async () => {
                    const job = this.speculative;
                    const same = job?.x === x && job.y === y;
                    if (!same) job?.controller.abort();
                    const result = await (same
                        ? job.result
                        : this.generate(
                              'ms:generate',
                              { config: extractGameConfig(this.game), start: { x, y } },
                              this.controller.signal,
                          ));
                    generated = true;
                    seed = result.meta?.seed ?? 0;
                    if (result.meta?.fallback && current()) this.emit('board_fallback', { reason: 'No-Guess' });
                    return result;
                },
                scheduleNextLevelPrecompute: this.precompute,
                generateNextLevel: (g: LocalEngine, row: LocalEngine['grid'][number]) => {
                    g.initializeNextLevel(row, { noGuess: false } as GenerationOptions);
                    this.emit('board_fallback', { reason: 'Worker indisponible' });
                },
            },
        );
        if (game.pending && type === 'click_cell') await result;
        if (!current()) return;
        if (action.board) this.speculative = undefined;
        append(this.data, game, action);
        this.changed(!!action.board || !!action.next || ended(game));
    }
}
