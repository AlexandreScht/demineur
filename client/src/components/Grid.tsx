"use client";
import { useEffect, useState, useRef } from 'react';
import { motion } from 'framer-motion';
import { CellData, GridData } from '@/utils/types';
import { socket } from '@/utils/socket';
import { cn } from '@/utils/cn';
import { closedCellGesture, parseCellKey, type CellGesture, type CellMark } from '@/utils/gestures';
import { useCellGestures } from '@/utils/useCellGestures';
import CellMarkMenu from '@/components/CellMarkMenu';
import { Flag, HelpCircle, Bomb } from 'lucide-react';
import { MousePointer2 } from 'lucide-react';

interface GridProps {
  grid: GridData;
  roomId: string;
  isScanning: boolean;
  onScan: () => void;
  myRole?: 'P1' | 'P2' | null;
  skipRows?: number[];
  mobileFlagMode?: boolean;
  onCellClick?: (x: number, y: number) => void;
  /** Without `mark`: right click (cycle). With it: set that mark. */
  onCellFlag?: (x: number, y: number, mark?: CellMark) => void;
  onCellScan?: (x: number, y: number) => void;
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

interface CellProps {
    cellKey: string;
    cell: CellData;
    highlighted?: boolean;
    lock?: 'out' | 'target' | 'ready';
    onClick: () => void;
    onRightClick: (e: React.MouseEvent) => void;
}

const START_CLASS = "border-amber-300/90 ring-2 ring-amber-300/70 bg-amber-400/25 shadow-[0_0_16px_rgba(251,191,36,0.65)]";

const Cell = ({ cellKey, cell, highlighted, lock, onClick, onRightClick }: CellProps) => {
    let content = null;
    // Closed cell — solid raised slate tile with subtle top highlight (frosted but opaque)
    let styleClass = "bg-slate-700/80 hover:bg-slate-600/80 border-slate-500/40 shadow-[inset_0_1px_0_rgba(255,255,255,0.12),inset_0_-1px_0_rgba(0,0,0,0.25)]";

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
    const inert = lock === 'out' || lock === 'ready';
    const cursorClass = lock === 'out' ? "opacity-50 cursor-not-allowed" : lock === 'ready' ? "cursor-default" : "cursor-pointer";

    return (
        <motion.div
            initial={{ scale: 0.8, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            className={cn(
                cursorClass,
                "w-full aspect-square border rounded-md flex items-center justify-center select-none transition-colors duration-100",
                styleClass
            )}
            style={{ touchAction: 'manipulation' }}
            data-cell={cellKey}
            onClick={onClick}
            onContextMenu={onRightClick}
            whileHover={inert ? undefined : { scale: 1.06, zIndex: 10 }}
            whileTap={inert ? undefined : { scale: 0.94 }}
        >
            {content}
        </motion.div>
    );
};

export default function Grid({ grid, roomId, isScanning, onScan, myRole, skipRows, mobileFlagMode, onCellClick, onCellFlag, onCellScan, disableCursors, highlightCell, lockToCell, lockReady, disabled, resetKey }: GridProps) {
    const [cursors, setCursors] = useState<{ [id: string]: { x: number, y: number, role: 'P1'|'P2' } }>({});
    const lastEmit = useRef(0);
    const [isMobile, setIsMobile] = useState(false);

    useEffect(() => {
        const check = () => setIsMobile(window.innerWidth < 768);
        check();
        window.addEventListener('resize', check);
        return () => window.removeEventListener('resize', check);
    }, []);

    const emitClick = (x: number, y: number) => onCellClick ? onCellClick(x, y) : socket.emit('click_cell', { x, y, roomId });
    const emitFlag = (x: number, y: number, mark?: CellMark) => onCellFlag ? onCellFlag(x, y, mark) : socket.emit('flag_cell', { x, y, roomId, mark });
    const emitScan = (x: number, y: number) => onCellScan ? onCellScan(x, y) : socket.emit('scan_cell', { x, y, roomId });

    useEffect(() => {
        if (disableCursors) return;
        socket.on('partner_cursor', ({ id, x, y, role }) => {
            setCursors(prev => ({ ...prev, [id]: { x, y, role } }));
        });

        socket.on('partner_leave', ({ id }) => {
            setCursors(prev => {
                const newCursors = { ...prev };
                delete newCursors[id];
                return newCursors;
            });
        });

        return () => {
            socket.off('partner_cursor');
            socket.off('partner_leave');
        };
    }, [disableCursors]);

    const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
        if (disableCursors) return;
        const now = Date.now();
        if (now - lastEmit.current < 30) return;

        const rect = e.currentTarget.getBoundingClientRect();
        const x = ((e.clientX - rect.left) / rect.width) * 100;
        const y = ((e.clientY - rect.top) / rect.height) * 100;

        socket.emit('cursor_move', { x, y, roomId, role: myRole ?? undefined });
        lastEmit.current = now;
    };

    const handleMouseLeave = () => {
        if (disableCursors) return;
        socket.emit('cursor_leave', { roomId });
    };

    // Desktop mouse: left-click reveals (or scans). On mobile devices that
    // synthesize click events (rare since touchend preventDefault suppresses them),
    // honour the flag-mode toggle so tapping flags instead of revealing.
    // Lock (Versus synchronized start): only the target cell is clickable, and
    // only until the player is ready. Returns the lock state for a cell.
    const lockOf = (x: number, y: number): 'out' | 'target' | 'ready' | undefined => {
        if (lockToCell == null) return undefined;
        if (lockToCell.x !== x || lockToCell.y !== y) return 'out';
        return lockReady ? 'ready' : 'target';
    };

    const handleMouseClick = (x: number, y: number) => {
        const lock = lockOf(x, y);
        if (lock === 'out' || lock === 'ready') return;
        if (lock === 'target') { emitClick(x, y); return; }
        if (isScanning) {
            emitScan(x, y);
            onScan();
        } else if (isMobile && mobileFlagMode) {
            emitFlag(x, y);
        } else {
            emitClick(x, y);
        }
    };

    const handleRightClick = (e: React.MouseEvent, x: number, y: number) => {
        e.preventDefault();
        if (lockOf(x, y)) return;
        emitFlag(x, y);
    };

    // Touch and pen: a tap is exactly the mouse left click, a double tap the right click,
    // a long press opens the mark menu.
    const gestureFor = (key: string): CellGesture | null => {
        const [x, y] = parseCellKey(key);
        const cell = grid[y]?.[x];
        const lock = lockOf(x, y);
        if (!cell || lock === 'out' || lock === 'ready') return null;
        const leftClick = () => handleMouseClick(x, y);
        if (lock === 'target' || cell.isOpen) return { tap: leftClick };
        return closedCellGesture({
            leftClick,
            rightClick: () => emitFlag(x, y),
            flagMode: !!mobileFlagMode,
            mark: { current: cell.flag as CellMark, set: mark => emitFlag(x, y, mark) },
        });
    };
    const gestures = useCellGestures({ cell: gestureFor, disabled, resetKey });

    return (
        <>
        <div
            {...gestures.boardProps}
            className="game-board relative w-full h-full"
            onMouseMove={handleMouseMove}
            onMouseLeave={handleMouseLeave}
        >
            <div
                className="grid gap-x-[2px] gap-y-[2px] md:gap-x-1 md:gap-y-[4px]"
                style={{
                    gridTemplateColumns: isMobile
                        ? `repeat(${grid[0]?.length || 0}, 30px)`
                        : `repeat(${grid[0]?.length || 0}, minmax(0, 1fr))`
                }}
            >
                {grid.map((row, y) => (
                    (skipRows?.includes(y)) ? null :
                    row.map((cell, x) => (
                        <Cell
                            key={`${x}-${y}`}
                            cellKey={`${x},${y}`}
                            cell={cell}
                            highlighted={!!highlightCell && highlightCell.x === x && highlightCell.y === y}
                            lock={lockOf(x, y)}
                            onClick={() => handleMouseClick(x, y)}
                            onRightClick={(e) => handleRightClick(e, x, y)}
                        />
                    ))
                ))}
            </div>

            {Object.entries(cursors).map(([id, pos]) => (
                <div
                    key={id}
                    className="absolute pointer-events-none z-50 transition-all duration-75 ease-linear hidden md:block"
                    style={{ left: `${pos.x}%`, top: `${pos.y}%` }}
                >
                    <MousePointer2
                        className="w-7 h-7 drop-shadow-[0_0_10px_rgba(167,139,250,0.7)] text-violet-300 fill-violet-300/30"
                        strokeWidth={1.5}
                    />
                </div>
            ))}
        </div>
        {gestures.menu && <CellMarkMenu {...gestures.menu} />}
        </>
    );
}
