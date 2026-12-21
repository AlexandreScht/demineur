"use client";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useState, useRef } from 'react';
import { motion } from 'framer-motion';
import { CellData, GridData } from '@/utils/types';
import { socket } from '@/utils/socket';
import { roomPresence } from '@/utils/roomPresence';
import { cn } from '@/utils/cn';
import { closedCellGesture, parseCellKey, type CellGesture, type CellMark } from '@/utils/gestures';
import { lockOf, leftClickAction, sameCell, type CellLock } from '@/utils/cellLogic';
import { cellKey, msCanReveal, msCanScan, msCellState, msMarkTarget, overlayMsGrid } from '@/utils/cellRules';
import { emitWithAck, MARK_ACK_MS, REVEAL_ACK_MS, type AckResult } from '@/utils/ackEmit';
import type { CellFlow } from '@/utils/cellFlow';
import { useCellFlow } from '@/utils/useCellFlow';
import { useCellGestures } from '@/utils/useCellGestures';
import CellMarkMenu from '@/components/CellMarkMenu';
import PartnerCursors from '@/components/PartnerCursors';
import { Flag, HelpCircle, Bomb } from 'lucide-react';
import { MOBILE_CELL, PC_GAP, PC_MIN_CELL } from '@/utils/boardFit';

interface GridProps {
  grid: GridData;
  roomId: string;
  isScanning: boolean;
  onScan: () => void;
  myRole?: 'P1' | 'P2' | null;
  skipRows?: number[];
  mobileFlagMode?: boolean;
  /** In `optimistic` mode the callbacks return the server's acknowledgement (see utils/ackEmit.ts). */
  onCellClick?: (x: number, y: number) => void | Promise<AckResult>;
  /** Without `mark`: right click (cycle). With it: set that mark. */
  onCellFlag?: (x: number, y: number, mark?: CellMark) => void | Promise<AckResult>;
  onCellScan?: (x: number, y: number) => void | Promise<AckResult>;
  /**
   * Server-authoritative board (Démineur on the server, Versus): instant feedback, the server stays the truth.
   * Marks show at once and are sent explicit with an acknowledgement (rolled back if refused); a click on an
   * open or flagged cell, on a cell still waiting for its answer, or a scan on a scanned cell sends nothing;
   * a cell looks pressed until the server answers. Never anticipates a reveal. Off for the local engine.
   */
  optimistic?: boolean;
  /** Versus: marks are refused until the synchronized start is done (nothing is shown nor sent). */
  marksLocked?: boolean;
  disableCursors?: boolean;
  /** Versus start cell: yellow before and after it is clicked. */
  highlightCell?: { x: number; y: number } | null;
  lockToCell?: { x: number; y: number } | null;
  lockReady?: boolean;
  /** Board over or frozen: no touch gesture, mark menu closed. */
  disabled?: boolean;
  /** Changes with the board (new game, next level). */
  resetKey?: string | number;
}

// Every prop must keep the same identity between two renders of the grid while nothing changed
// for this cell: Cell is memoized, so the 700 cells are not all re-rendered by one update.
interface CellProps {
    x: number;
    y: number;
    cell: CellData;
    highlighted: boolean;
    lock?: CellLock;
    /** Stable across renders of the grid (takes the coordinates back). */
    onCellClick: (x: number, y: number) => void;
    /** Stable across renders of the grid (takes the coordinates back). */
    onCellContext: (e: React.MouseEvent, x: number, y: number) => void;
}

const START_CLASS = "border-amber-300/90 ring-2 ring-amber-300/70 bg-amber-400/25 shadow-[0_0_16px_rgba(251,191,36,0.65)]";
// Pressed look of a closed cell, immediate: `active:` for the mouse, `data-pressed` (set on pointerdown by
// useCellGestures) for a finger or a pen, whose :active is unreliable. No transition when it goes in.
const PRESSED_CLASS = "active:duration-0 active:bg-slate-600/90 active:shadow-[inset_0_2px_6px_rgba(0,0,0,0.55)] data-pressed:duration-0 data-pressed:bg-slate-600/90 data-pressed:shadow-[inset_0_2px_6px_rgba(0,0,0,0.55)]";

// Constant motion props: a new object at each render would be re-processed by framer-motion.
const CELL_INITIAL = { scale: 0.8, opacity: 0 };
const CELL_ANIMATE = { scale: 1, opacity: 1 };
const CELL_HOVER = { scale: 1.06, zIndex: 10 };
const CELL_TAP = { scale: 0.94 };
const CELL_STYLE: React.CSSProperties = { touchAction: 'manipulation' };

const sameCellProps = (a: CellProps, b: CellProps) =>
    (Object.keys(a) as (keyof CellProps)[]).every(k => k === 'cell' ? sameCell(a.cell, b.cell) : a[k] === b[k]);

const Cell = memo(function Cell({ x, y, cell, highlighted, lock, onCellClick, onCellContext }: CellProps) {
    const onClick = useCallback(() => onCellClick(x, y), [onCellClick, x, y]);
    const onRightClick = useCallback((e: React.MouseEvent) => onCellContext(e, x, y), [onCellContext, x, y]);
    const inert = lock === 'out' || lock === 'ready';
    let content = null;
    // Closed cell — solid raised slate tile with subtle top highlight (frosted but opaque)
    let styleClass = cn(
        "bg-slate-700/80 hover:bg-slate-600/80 border-slate-500/40 shadow-[inset_0_1px_0_rgba(255,255,255,0.12),inset_0_-1px_0_rgba(0,0,0,0.25)]",
        !inert && PRESSED_CLASS,
    );

    if (cell.isOpen) {
        // Open cell — recessed but still solid, calm slate
        styleClass = "bg-slate-800/70 border-slate-600/60 shadow-[inset_0_1px_2px_rgba(0,0,0,0.3)]";
        if (cell.isMine) {
            styleClass = "bg-rose-900/40 border-rose-700/40";
            if (cell.flag === 1) {
                styleClass = "bg-rose-950/30 border-rose-800/40";
                content = (
                    <div className="relative flex items-center justify-center w-full h-full">
                        <Flag className="w-4 h-4 md:w-5 md:h-5 text-rose-400/90 relative z-10" />
                    </div>
                );
            } else {
                content = <Bomb className="w-4 h-4 md:w-5 md:h-5 text-rose-400/90" />;
            }
        } else if (cell.lyingNumbers || (cell.neighborCount ?? 0) > 0) {
            if (cell.lyingNumbers) {
                content = (
                    <div className="flex items-center justify-center gap-[0.12rem] w-full h-full">
                        <span className="text-[10px] md:text-sm font-bold text-amber-400/90">{cell.lyingNumbers[0]}</span>
                        <span className="text-[0.4rem] md:text-[0.6rem] font-bold text-amber-400/70">/</span>
                        <span className="text-[10px] md:text-sm font-bold text-amber-400/90">{cell.lyingNumbers[1]}</span>
                    </div>
                );
            } else {
                // Muted palette inspired by the original — cohesive with the dark slate cell
                const colors = [
                    '',
                    'text-sky-400',
                    'text-emerald-400',
                    'text-rose-400',
                    'text-violet-400',
                    'text-amber-500',
                    'text-pink-400',
                    'text-teal-300',
                    'text-slate-300',
                ];
                content = <span className={`text-xs md:text-sm font-bold ${colors[cell.neighborCount ?? 0]}`}>{cell.neighborCount}</span>;
            }
        }
    } else {
        if (cell.flag === 1) content = <Flag className="w-4 h-4 md:w-5 md:h-5 text-rose-400/90" />;
        if (cell.flag === 2) content = <HelpCircle className="w-4 h-4 md:w-6 md:h-6 text-violet-300/90" />;
        if (cell.scanned === 'mine') {
            styleClass = "bg-rose-800/40 border-rose-700/50";
        } else if (cell.scanned === 'safe') {
            styleClass = "bg-emerald-700/40 border-emerald-600/50";
        }
    }

    // Start cell: pulses only while it waits for the click.
    if (highlighted && (cell.isOpen || cell.flag === 0)) {
        styleClass = cn(START_CLASS, !cell.isOpen && lock !== 'ready' && "animate-pulse");
        content ??= <span className="block w-2 h-2 rounded-full bg-amber-300 shadow-[0_0_8px_rgba(251,191,36,0.9)]" />;
    }

    if (lock === 'ready' && !cell.isOpen) {
        content = <span className="text-amber-200 font-bold text-base md:text-lg leading-none drop-shadow-[0_0_6px_rgba(251,191,36,0.9)]">✓</span>;
    }
    const cursorClass = lock === 'out' ? "opacity-50 cursor-not-allowed" : lock === 'ready' ? "cursor-default" : "cursor-pointer";

    return (
        <motion.div
            initial={CELL_INITIAL}
            animate={CELL_ANIMATE}
            className={cn(
                cursorClass,
                "w-full min-h-0 aspect-square border rounded-md flex items-center justify-center select-none transition-colors duration-100",
                styleClass
            )}
            style={CELL_STYLE}
            data-cell={`${x},${y}`}
            onClick={onClick}
            onContextMenu={onRightClick}
            whileHover={inert ? undefined : CELL_HOVER}
            whileTap={inert ? undefined : CELL_TAP}
        >
            {content}
        </motion.div>
    );
}, sameCellProps);

/** Everything the click handlers read; the stable callbacks of the cells get the latest one through a ref. */
interface ClickState {
    /** The server's view (the displayed one adds the pending marks, see `shownCell`). */
    grid: GridData;
    flow: CellFlow;
    optimistic: boolean;
    marksLocked: boolean;
    roomId: string;
    isScanning: boolean;
    onScan: () => void;
    isMobile: boolean;
    mobileFlagMode?: boolean;
    lockToCell?: { x: number; y: number } | null;
    lockReady?: boolean;
    onCellClick?: (x: number, y: number) => void | Promise<AckResult>;
    onCellFlag?: (x: number, y: number, mark?: CellMark) => void | Promise<AckResult>;
    onCellScan?: (x: number, y: number) => void | Promise<AckResult>;
}

/** The cell as displayed: the server's, with the mark the player has just set and the server has not confirmed yet. */
const shownCell = (s: ClickState, x: number, y: number): CellData | undefined => {
    const cell = s.grid[y]?.[x];
    const mark = s.flow.marks().get(cellKey(x, y));
    return cell && mark !== undefined && !cell.isOpen ? { ...cell, flag: mark } : cell;
};

// A handler that answers nothing (void) is taken for a success: the cell is released at once.
const answered = (sent: void | Promise<AckResult>): Promise<AckResult> => Promise.resolve(sent ?? { ok: true });

const emitClick = (s: ClickState, x: number, y: number) => {
    if (!s.optimistic) {
        if (s.onCellClick) s.onCellClick(x, y);
        else socket.emit('click_cell', { x, y, roomId: s.roomId });
        return;
    }
    // Open or flagged cell: the server would ignore it. Already waiting for its answer: nothing more to say.
    if (!msCanReveal(shownCell(s, x, y))) return;
    s.flow.press(cellKey(x, y), () => answered(s.onCellClick
        ? s.onCellClick(x, y)
        : emitWithAck(socket, 'click_cell', { x, y, roomId: s.roomId }, REVEAL_ACK_MS)));
};

const emitFlag = (s: ClickState, x: number, y: number, mark?: CellMark) => {
    if (!s.optimistic) {
        if (s.onCellFlag) s.onCellFlag(x, y, mark);
        else socket.emit('flag_cell', { x, y, roomId: s.roomId, mark });
        return;
    }
    if (s.marksLocked) return;
    // The cycle continues from what is displayed; the mark leaves explicit, so a replay is harmless.
    const target = msMarkTarget(shownCell(s, x, y), mark);
    if (target === null) return;
    s.flow.mark(cellKey(x, y), target, () => answered(s.onCellFlag
        ? s.onCellFlag(x, y, target)
        : emitWithAck(socket, 'flag_cell', { x, y, roomId: s.roomId, mark: target }, MARK_ACK_MS)));
};

const emitScan = (s: ClickState, x: number, y: number) => {
    if (!s.optimistic) {
        if (s.onCellScan) s.onCellScan(x, y);
        else socket.emit('scan_cell', { x, y, roomId: s.roomId });
        return;
    }
    if (!msCanScan(shownCell(s, x, y))) return;
    s.flow.press(cellKey(x, y), () => answered(s.onCellScan
        ? s.onCellScan(x, y)
        : emitWithAck(socket, 'scan_cell', { x, y, roomId: s.roomId }, REVEAL_ACK_MS)));
};

// Desktop mouse: left-click reveals (or scans). On mobile devices that
// synthesize click events (rare since touchend preventDefault suppresses them),
// honour the flag-mode toggle so tapping flags instead of revealing.
// Lock (Versus synchronized start): only the target cell is clickable, and
// only until the player is ready.
const leftClick = (s: ClickState, x: number, y: number) => {
    switch (leftClickAction(lockOf(s, x, y), s)) {
        case 'reveal': emitClick(s, x, y); break;
        case 'scan': emitScan(s, x, y); s.onScan(); break;
        case 'flag': emitFlag(s, x, y); break;
    }
};

const rightClick = (e: React.MouseEvent, s: ClickState, x: number, y: number) => {
    e.preventDefault();
    if (lockOf(s, x, y)) return;
    emitFlag(s, x, y);
};

export default function Grid({ grid: serverGrid, roomId, isScanning, onScan, myRole, skipRows, mobileFlagMode, onCellClick, onCellFlag, onCellScan, optimistic = false, marksLocked = false, disableCursors, highlightCell, lockToCell, lockReady, disabled, resetKey }: GridProps) {
    const lastEmit = useRef(0);
    const boardRef = useRef<HTMLDivElement | null>(null);
    const [isMobile, setIsMobile] = useState(false);

    // Actions in flight (pressed cells, optimistic marks): only a mark change re-renders, and then a single cell.
    const { flow, marks } = useCellFlow({
        cellState: key => msCellState(serverGrid, key),
        root: boardRef,
        view: serverGrid,
        resetKey: `${roomId}|${resetKey ?? ''}`,
        canSend: () => socket.connected,
    });
    const grid = useMemo(() => (optimistic ? overlayMsGrid(serverGrid, marks) : serverGrid), [optimistic, serverGrid, marks]);

    useEffect(() => {
        const check = () => setIsMobile(window.innerWidth < 768);
        check();
        window.addEventListener('resize', check);
        return () => window.removeEventListener('resize', check);
    }, []);

    const state: ClickState = {
        grid: serverGrid, flow, optimistic, marksLocked,
        roomId, isScanning, onScan, isMobile, mobileFlagMode, lockToCell, lockReady, onCellClick, onCellFlag, onCellScan,
    };
    // The parent passes new closures at each render: the cells get callbacks of constant identity instead,
    // which read the latest state when the click happens.
    const latest = useRef(state);
    useLayoutEffect(() => { latest.current = state; });
    const handleCellClick = useCallback((x: number, y: number) => leftClick(latest.current, x, y), []);
    const handleCellContext = useCallback((e: React.MouseEvent, x: number, y: number) => rightClick(e, latest.current, x, y), []);

    const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
        // Seul dans la salle : personne ne peut recevoir le curseur (le serveur annonce room_presence).
        if (disableCursors || !roomPresence.hasPeers(roomId)) return;
        const now = Date.now();
        if (now - lastEmit.current < 30) return;

        const rect = e.currentTarget.getBoundingClientRect();
        const x = ((e.clientX - rect.left) / rect.width) * 100;
        const y = ((e.clientY - rect.top) / rect.height) * 100;

        socket.emit('cursor_move', { x, y, roomId, role: myRole ?? undefined });
        lastEmit.current = now;
    };

    const handleMouseLeave = () => {
        if (disableCursors || !roomPresence.hasPeers(roomId)) return;
        socket.emit('cursor_leave', { roomId });
    };

    // Touch and pen: a tap is exactly the mouse left click, a double tap the right click,
    // a long press opens the mark menu.
    const gestureFor = (key: string): CellGesture | null => {
        const [x, y] = parseCellKey(key);
        const cell = grid[y]?.[x];
        const lock = lockOf(state, x, y);
        if (!cell || lock === 'out' || lock === 'ready') return null;
        const tap = () => leftClick(state, x, y);
        if (lock === 'target' || cell.isOpen) return { tap };
        return closedCellGesture({
            leftClick: tap,
            rightClick: () => emitFlag(state, x, y),
            flagMode: !!mobileFlagMode,
            mark: { current: cell.flag as CellMark, set: mark => emitFlag(state, x, y, mark) },
        });
    };
    const gestures = useCellGestures({ cell: gestureFor, disabled, resetKey });
    // The board element serves both the touch gestures and the pressed look of the cells waiting for the server.
    const { ref: gesturesRef, ...boardHandlers } = gestures.boardProps;
    const setBoard = useCallback((node: HTMLDivElement | null) => {
        boardRef.current = node;
        const detach = gesturesRef(node);
        return () => { boardRef.current = null; detach?.(); };
    }, [gesturesRef]);

    const cols = grid[0]?.length || 0;

    return (
        <>
        <div
            {...boardHandlers}
            ref={setBoard}
            // minWidth: when the column floor (30px on mobile, PC_MIN_CELL on PC) makes the tracks overflow, the board
            // takes the grid's real width (whatever scrolls in .board-scroll), so the partner cursors (percentages of
            // this element) land on the same cell for everyone. (Not min-w-max on PC: the max-content of 1fr tracks
            // would swell the cells.)
            className="game-board relative w-full h-full"
            style={{ minWidth: isMobile ? 'max-content' : `${cols * PC_MIN_CELL + (cols - 1) * PC_GAP}px` }}
            onMouseMove={handleMouseMove}
            onMouseLeave={handleMouseLeave}
        >
            {/* The md: gaps are PC_GAP (boardFit.ts), kept in step by tests/boardFit.test.mjs. */}
            <div
                className="grid gap-x-[2px] gap-y-[2px] md:gap-x-1 md:gap-y-[4px]"
                style={{
                    gridTemplateColumns: isMobile
                        ? `repeat(${cols}, ${MOBILE_CELL}px)`
                        // 1fr as before Astra: the board's width (page.tsx / VersusGame: .mine-board) sets the cell size,
                        // down to PC_MIN_CELL, below which the board scrolls inside .board-scroll (cells stay square).
                        : `repeat(${cols}, minmax(${PC_MIN_CELL}px, 1fr))`
                }}
            >
                {grid.map((row, y) => (
                    (skipRows?.includes(y)) ? null :
                    row.map((cell, x) => (
                        <Cell
                            key={`${x}-${y}`}
                            x={x}
                            y={y}
                            cell={cell}
                            highlighted={!!highlightCell && highlightCell.x === x && highlightCell.y === y}
                            lock={lockOf(state, x, y)}
                            onCellClick={handleCellClick}
                            onCellContext={handleCellContext}
                        />
                    ))
                ))}
            </div>

            <PartnerCursors disabled={disableCursors} />
        </div>
        {gestures.menu && <CellMarkMenu {...gestures.menu} />}
        </>
    );
}
