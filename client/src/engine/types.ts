import type { CellData, HexSettings, InfiniteOptions } from '../utils/types';
import type Game from './gameLogic.js';
import type { createHexGame } from './engine/hexRoom.js';

export interface Config {
    difficulty: string;
    mode: string;
    hp: number;
    infiniteOptions?: InfiniteOptions;
    rows?: number;
    cols?: number;
    mines?: number;
    scansAvailable?: number;
    allowLying?: boolean;
    lyingChance?: number;
    noGuess?: boolean;
}
export interface Cell extends CellData {
    isMine: boolean;
    neighborCount: number;
}
export type Board = {
    rows: number;
    cols: number;
    mines: string;
    start: number[] | null;
    seed: number;
    given: number[];
    lying: number[][];
};
export type Snapshot = {
    seq: number;
    board: Board | null;
    marks: number[];
    counters: { hp: number; level: number; scansAvailable: number };
};
export type Action = {
    seq: number;
    t: number;
    k: 'c' | 's' | 'f' | 'gen' | 'lvl' | 'r';
    x?: number;
    y?: number;
    m?: number;
    transient?: number[];
    board?: Board;
    next?: Board;
};
export type LocalGame = {
    v: 1;
    gameId: string;
    engine: string;
    kind: 'ms';
    config: Config;
    roomId: string | null;
    writer: string;
    started: number;
    ackSeq: number;
    log: Action[];
    base?: Snapshot;
    hash?: number;
    coop?: boolean;
};
export type HexConfig = { mode: string; settings: HexSettings; infiniteOptions?: InfiniteOptions; seed: string };
export type HexAction = {
    seq: number;
    t: number;
    k: 'c' | 'f' | 'h' | 'r';
    col?: number;
    row?: number;
    m?: number;
    s?: string;
};
export type HexLocalGame = {
    v: 1;
    gameId: string;
    engine: string;
    kind: 'hex';
    config: HexConfig;
    roomId: string | null;
    writer: string;
    started: number;
    ackSeq: number;
    log: HexAction[];
    base?: undefined;
    hash?: number;
    coop?: boolean;
};
export type SyncData = LocalGame | HexLocalGame;
export type Task = 'ms:generate' | 'ms:nextLevel' | 'hex:reveal' | 'hex:nextBoard' | 'hex:replay';
export type Generation = {
    config: Required<Omit<Config, 'mines' | 'scansAvailable'>> & { minesCount: number; customScans: number };
    seed?: number;
    start?: { x: number; y: number };
    lastRow?: Cell[];
};
export type Result = { grid: Cell[][]; minesCount: number; meta?: { seed?: number; fallback?: boolean } };
export type HexEngine = ReturnType<typeof createHexGame>;
export type LocalEngine = Omit<Game, 'grid'> & {
    grid: Cell[][];
    level: number;
    start?: number[] | null;
    pending?: boolean;
    _nextLevelPromise?: Promise<Result | null>;
};
export type Move = { type: 'click_cell' | 'scan_cell' | 'flag_cell'; x: number; y: number; mark?: number };
export type GameEvent = { name: string; payload?: unknown };

// The JS engine infers only the destructured defaults, omitting seed and noGuess.
export type GenerationOptions = { seed?: number; noGuess?: boolean; maxAttempts?: number };
