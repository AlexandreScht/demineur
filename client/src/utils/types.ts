export type GameType = 'minesweeper' | 'hexcells';
export type PlayMode = 'classic' | 'infinite';
export type RoomKind = 'coop' | 'versus';
export type ThemeKey = 'cyan' | 'violet' | 'mint' | 'amber' | 'coral';

export interface InfiniteOptions {
    restoreTool: boolean;
    restoreHeart: boolean;
    heartEvery: 3 | 4 | 5;
}

export interface CellView {
    x: number;
    y: number;
    isOpen: boolean;
    flag: number; // 0: none, 1: flag, 2: question
    scanned?: 'mine' | 'safe' | null;
    isMine?: boolean;
    neighborCount?: number;
    lyingNumbers?: number[] | null;
    given?: boolean;
}

// Compat alias: isMine / neighborCount are optional (hidden server view).
export type CellData = CellView;

export type GridData = CellData[][];

export interface GameInitData {
    grid: GridData;
    hp: number;
    rows: number;
    cols: number;
    mines: number;
    scansAvailable?: number;
    role?: 'P1' | 'P2';
    mode?: string;
    difficulty?: string;
    level?: number;
    maxScans?: number;
    maxHp?: number;
    infinite?: InfiniteOptions;
    infiniteOptions?: InfiniteOptions;
    noGuess?: boolean;
    boardsCompleted?: number;
    /** Identité de la partie (serveur) : salle, numéro de partie dans la salle et victoire déjà acquise. */
    roomId?: string;
    gameId?: number;
    won?: boolean;
}

export interface LevelCompleteData {
    grid: GridData;
    score: number;
    level?: number;
    mines: number;
    scansAvailable?: number;
    hp?: number;
    rewards?: { scan?: number; heart?: number };
    boardsCompleted?: number;
}

export interface Account {
    pseudo: string;
    tag: string;
}

export interface AccountInfo extends Account {
    currentRoomId: string | null;
    gameMode: string | null;
    gameDifficulty: string | null;
    gameLevel: number | null;
    gameType?: GameType | null;
    roomKind?: RoomKind | null;
    notFound?: boolean;
}

export interface Friend {
    pseudo: string;
    tag: string;
    online: boolean;
    inGame: boolean;
    gameMode: string | null;
    gameDifficulty: string | null;
    gameLevel: number | null;
    roomId: string | null;
    gameType?: GameType | null;
    roomKind?: RoomKind | null;
    notFound?: boolean;
}

export interface IncomingJoinRequest {
    fromPseudo: string;
    fromTag: string;
    roomId: string;
    receivedAt: number;
    expiresAt: number;
}

export interface IncomingFriendRequest {
    fromPseudo: string;
    fromTag: string;
    receivedAt: number;
}

export type HexOrientation = 'pointy' | 'flat';
export type HexOrientChoice = 'pointy' | 'flat' | 'random';
export type HexSymmetry = 'none' | 'horizontal' | 'radial';
export type HexPreset = 'easy' | 'medium' | 'hard' | 'custom';

export interface HexSettings {
    cols: number;
    rows: number;
    mineDensity: number;
    holeDensity: number;
    orientation: HexOrientChoice;
    symmetry: HexSymmetry;
    showLineHints: boolean;
    showConsecutive: boolean;
    mistakesAllowed: number;
    hintsCount: number;
    noGuess: boolean;
    distantIndices: boolean;
    givenRatio: number;
    distantRatio: number;
}

export interface HexLineSegment {
    startIdx: number;
    length: number;
    mineCount: number;
    consecutive: boolean;
}

export interface HexCellView {
    col: number;
    row: number;
    active: boolean;
    revealed: boolean;
    flagged: boolean;
    /** "?" note on a closed cell: protects it, never counts as a flag. */
    questioned?: boolean;
    isMine?: boolean;
    adjacentMines?: number;
    adjacentConsecutive?: boolean;
    isGiven?: boolean;
    isDistant?: boolean;
    distantMines?: number;
    autoFlagged?: boolean;
}

export type HexLineHints =
    | HexLineSegment[][]
    | { cols?: HexLineSegment[][] | null; rows?: HexLineSegment[][] | null }
    | null;

export interface HexBoardView {
    orient: HexOrientation;
    cols: number;
    rows: number;
    grid: HexCellView[][];
    lineHints?: HexLineHints;
    minesPlaced: boolean;
    gameState: 'idle' | 'playing' | 'won' | 'lost';
    totalMines: number;
    minesLeft?: number;
    mistakes: number;
    livesRemaining?: number;
    hintsLeft: number;
    initialHints?: number;
    level?: number;
    score?: number;
    settings?: HexSettings;
    mode?: PlayMode;
    infiniteOptions?: InfiniteOptions;
    startedAt?: number | null;
}

export interface HexInitData {
    roomId: string;
    /** Révision de base des hex:delta suivants (envoyée aux clients qui annoncent les deltas). */
    rev?: number;
    role?: 'P1' | 'P2';
    mode: PlayMode;
    settings: HexSettings;
    infiniteOptions?: InfiniteOptions;
    level?: number;
    score?: number;
    view: HexBoardView;
}

export interface HexLevelCompleteData {
    roomId: string;
    rev?: number;
    level: number;
    score: number;
    rewards?: { hint?: number; heart?: number };
    view: HexBoardView;
}

export interface IncomingRoomInvite {
    fromPseudo: string;
    fromTag: string;
    roomId: string;
    gameType: GameType;
    roomKind: RoomKind;
    mode: string;
    receivedAt: number;
    expiresAt: number;
}

// ---------------------------------------------------------------------------
// Versus
// ---------------------------------------------------------------------------

export type VersusFormat = 'infinite' | 'rounds';
export type VersusStyle = 'full' | 'flash';

export interface VersusMinesweeperConfig {
    difficulty: string;
    hp: number;
    rows?: number;
    cols?: number;
    mines?: number;
    scansAvailable?: number;
    allowLying?: boolean;
    lyingChance?: number;
}

export interface VersusOvertime {
    roomId?: string;
    fallenKey: string;
    survivorKey: string;
    targetBoardsCleared: number;
    targetProgressPct?: number;
    startedAt: number;
    endsAt: number;
    durationMs: number;
}

export interface VersusConfig {
    overtimeSeconds?: number;
    gameType: GameType;
    format: VersusFormat;
    rounds?: number;
    style: VersusStyle;
    minesweeperConfig?: VersusMinesweeperConfig;
    hexSettings?: HexSettings;
    infiniteOptions?: InfiniteOptions;
}

export interface VersusPlayer {
    accountKey: string;
    pseudo: string;
    tag: string;
    role: 'P1' | 'P2';
    connected: boolean;
    rematchWanted: boolean;
}

export interface VersusLobbyState {
    roomId: string;
    status: 'waiting' | 'playing' | 'finished';
    config: VersusConfig;
    hostKey: string;
    players: VersusPlayer[];
}

export interface VersusMinesweeperState {
    gameType?: 'minesweeper';
    grid: GridData;
    hp: number;
    maxHp?: number;
    rows: number;
    cols: number;
    mines: number;
    scansAvailable: number;
    maxScans?: number;
    startCell?: { x: number; y: number } | null;
    started?: boolean;
    alive?: boolean;
    status?: 'playing' | 'won' | 'lost';
    progressPct?: number;
    startSync?: VersusStartSync | null;
}

export interface VersusStartSync {
    mode: 'cell' | 'ready_button';
    myReady: boolean;
    opponentReady: boolean;
    done: boolean;
}

export interface VersusHexState {
    gameType?: 'hexcells';
    view?: HexBoardView;
    cols?: number;
    rows?: number;
    orient?: HexOrientation;
    grid?: HexCellView[][];
    totalMines?: number;
    minesPlaced?: boolean;
    lineHints?: HexLineHints;
    gameState?: 'idle' | 'playing' | 'won' | 'lost';
    mistakes?: number;
    hintsLeft?: number;
    hp?: number;
    maxHp?: number;
    settings?: HexSettings;
    startCell?: { col: number; row: number } | null;
    started?: boolean;
    alive?: boolean;
    progressPct?: number;
    startSync?: VersusStartSync | null;
}

export type VersusBoardState = VersusMinesweeperState | VersusHexState;

export interface VersusStartReadyPayload {
    roomId: string;
    readyKey: string;
    startSync: VersusStartSync;
}

export interface VersusStartSyncGoPayload {
    roomId: string;
    boardIndex: number;
    state: VersusBoardState;
    opponent: OpponentSummary;
    /** Révision de base des versus:delta suivants (envoyée aux clients qui annoncent les deltas). */
    rev?: number;
}

export interface OpponentSummary {
    pseudo: string;
    tag: string;
    boardIndex: number;
    boardsCleared: number;
    totalRounds: number | null;
    hp: number;
    maxHp: number;
    alive: boolean;
    connected: boolean;
    progressPct: number;
}

export interface VersusMatchStart {
    roomId: string;
    config: VersusConfig;
    myRole: 'P1' | 'P2';
    boardIndex: number;
    totalRounds: number | null;
    state: VersusBoardState;
    opponent: OpponentSummary;
    overtime?: VersusOvertime | null;
    boardsCleared?: number;
    rev?: number;
}

export interface VersusStateUpdate {
    roomId: string;
    boardIndex: number;
    state: VersusBoardState;
    rev?: number;
    exploded?: boolean;
    lastHint?: { col?: number; row?: number; action?: string; hintsLeft?: number; none?: boolean } | null;
}

export interface VersusBoardAdvance {
    roomId: string;
    boardIndex: number;
    boardsCleared: number;
    rewards?: { scan?: number; hint?: number; heart?: number };
    state: VersusBoardState;
    rev?: number;
}

export interface VersusMatchEnd {
    roomId: string;
    winnerKey: string | null;
    loserKey: string | null;
    reason: 'rounds_completed' | 'opponent_died' | 'surpassed_opponent' | 'overtime_expired' | 'forfeit' | 'disconnect_timeout' | (string & {});
    myResult: 'win' | 'loss' | 'draw';
    myRevealState?: VersusBoardState | null;
    stats: {
        myBoards: number;
        opponentBoards: number;
        durationMs: number;
        myProgressPct?: number;
        opponentProgressPct?: number;
    };
}
