"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { RefObject } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  ArrowLeft, Bomb, Eye, EyeOff, Flag as FlagIcon, Heart, Lightbulb, Loader2,
  MousePointer2, Radar, Scale, Skull, Trophy, Users, Zap,
} from "lucide-react";
import { socket } from "@/utils/socket";
import GameContainer from "@/components/GameContainer";
import Grid from "@/components/Grid";
import MiniMap from "@/components/MiniMap";
import HexMiniMap from "@/components/HexMiniMap";
import SocialDrawer from "@/components/SocialDrawer";
import ConnectionBadge from "@/components/ConnectionBadge";
import NotificationStack, { type NotificationStackProps } from "@/components/NotificationStack";
import { useSessionStore } from "@/store/session";
import { hasValidHexGrid, hexMark, normalizeHexView, resolveHexLineSegments } from "@/utils/hexView";
import { closedCellGesture, parseCellKey, type CellGesture, type CellMark } from "@/utils/gestures";
import { useCellGestures } from "@/utils/useCellGestures";
import { cellKey, hexCanReveal, hexCellState, hexMarkTarget, overlayHexGrid, startBlocksMarks } from "@/utils/cellRules";
import { emitWithAck, MARK_ACK_MS, REVEAL_ACK_MS, type AckResult } from "@/utils/ackEmit";
import { useCellFlow } from "@/utils/useCellFlow";
import CellMarkMenu from "@/components/CellMarkMenu";
import type {
  Account, GridData, HexBoardView, HexCellView, HexLineSegment, HexOrientation, HexSettings,
  OpponentSummary, VersusBoardState, VersusHexState, VersusMatchEnd, VersusMatchStart,
  VersusMinesweeperState, VersusOvertime,
} from "@/utils/types";
import OpponentBar from "./OpponentBar";

export interface VersusGameProps {
  match: VersusMatchStart;
  boardIndex: number;
  boardState: VersusBoardState;
  boardsCleared: number;
  overtime: VersusOvertime | null;
  transitionGrid: GridData | null;
  isTransitioning: boolean;
  opponent: OpponentSummary;
  isExploding: boolean;
  lastHint: { col?: number; row?: number; action?: string; hintsLeft?: number; none?: boolean } | null;
  matchEnd: VersusMatchEnd | null;
  rematchWantedByMe: boolean;
  rematchWantedByOpponent: boolean;
  onForfeit: () => void;
  onRematch: () => void;
  onLeave: () => void;
  activeAccount: Account | null;
  notificationProps?: Omit<NotificationStackProps, "inGame">;
  pendingCount?: number;
}

type LastHint = NonNullable<VersusGameProps["lastHint"]>;

// The board is locked (match over, transition, eliminated): nothing leaves, nothing is shown.
const REFUSED: Promise<AckResult> = Promise.resolve({ ok: false });

// === Hex geometry (identical to HexGame.tsx) ===
const SQRT3 = Math.sqrt(3);
const NUM_COLORS = ["", "#7dd3fc", "#6ee7b7", "#fda4af", "#c4b5fd", "#fcd34d", "#67e8f9"];
const HEX_SIZE = 40;
const LABEL_H = 42;
const ROW_LW = 40;
const MARGIN = 12;
const HINT_HIGHLIGHT_MS = 1500;
const FORFEIT_CONFIRM_MS = 3000;

function formatLineHint(count: number, consecutive: boolean, showConsec: boolean): string {
  if (count <= 1 || !showConsec) return String(count);
  return consecutive ? `{${count}}` : `-${count}-`;
}

function hexPos(orient: HexOrientation, col: number, row: number, size: number, ox: number, oy: number): [number, number] {
  if (orient === "pointy") {
    const hw = SQRT3 * size;
    return [ox + hw * col + (row % 2 === 1 ? hw / 2 : 0), oy + 1.5 * size * row];
  }
  const hh = SQRT3 * size;
  return [ox + 1.5 * size * col, oy + hh * row + (col % 2 === 1 ? hh / 2 : 0)];
}

function hexPolygon(orient: HexOrientation, cx: number, cy: number, size: number): string {
  const startAngle = orient === "pointy" ? Math.PI / 6 : 0;
  return Array.from({ length: 6 }, (_, i) => {
    const a = (Math.PI / 3) * i + startAngle;
    return `${(cx + size * Math.cos(a)).toFixed(2)},${(cy + size * Math.sin(a)).toFixed(2)}`;
  }).join(" ");
}

function tintedFill(n: number): string {
  if (n <= 0) return "rgba(30,42,62,0.90)";
  const hex = NUM_COLORS[Math.min(n, 6)];
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  const baseR = 14, baseG = 21, baseB = 40;
  const t = 0.16;
  const mr = Math.round(baseR + (r - baseR) * t);
  const mg = Math.round(baseG + (g - baseG) * t);
  const mb = Math.round(baseB + (b - baseB) * t);
  return `rgba(${mr},${mg},${mb},0.88)`;
}

function tintedStroke(n: number): string {
  if (n <= 0) return "rgba(71,85,105,0.45)";
  const hex = NUM_COLORS[Math.min(n, 6)];
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r},${g},${b},0.28)`;
}

// The server may nest the board under `state.view` or flatten its fields on `state`.
function resolveHexView(s: VersusHexState): HexBoardView | null {
  const view = normalizeHexView({ ...s, ...s.view });
  return hasValidHexGrid(view) ? view : null;
}

function reasonLabel(reason: string): string {
  switch (reason) {
    case "opponent_died":
    case "opponent_dead":
    case "opponent_eliminated":
      return "Adversaire éliminé";
    case "all_rounds_cleared":
    case "rounds_completed":
    case "completed":
      return "Toutes les manches terminées";
    case "opponent_completed":
      return "L'adversaire a terminé toutes les manches";
    case "surpassed_opponent":
      return "Adversaire dépassé !";
    case "overtime_expired":
      return "Temps de sursis écoulé";
    case "forfeit":
    case "opponent_forfeit":
      return "Abandon";
    case "disconnect":
    case "disconnect_timeout":
    case "opponent_disconnected":
      return "Adversaire déconnecté";
    case "eliminated":
    case "dead":
    case "mine_hit":
      return "Vous avez été éliminé";
    default:
      return reason;
  }
}

function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

function subscribeResize(cb: () => void): () => void {
  window.addEventListener("resize", cb);
  return () => window.removeEventListener("resize", cb);
}
const getIsMobile = () => window.innerWidth < 768;
const getIsMobileServer = () => false;

// === Hearts ===
function Hearts({ hp, maxHp, infinite }: { hp: number; maxHp: number; infinite: boolean }) {
  if (infinite) {
    return (
      <span className="flex items-center gap-1 text-rose-300 font-black text-sm" title="Erreurs illimitées">
        <Heart className="w-3.5 h-3.5 text-rose-400 fill-rose-400/40" />∞
      </span>
    );
  }
  if (maxHp > 6) {
    return (
      <span className="flex items-center gap-1 text-rose-300 font-mono font-bold text-xs md:text-sm tabular-nums">
        <Heart className="w-3.5 h-3.5 text-rose-400 fill-rose-400/40" />{hp}/{maxHp}
      </span>
    );
  }
  return (
    <>
      {Array.from({ length: maxHp }, (_, i) => (
        <Heart
          key={i}
          className={`w-3.5 h-3.5 md:w-4 md:h-4 ${i < hp ? "text-rose-400 fill-rose-400/40" : "text-slate-700"}`}
        />
      ))}
    </>
  );
}

// === Hexcells board ===
interface VersusHexBoardProps {
  view: HexBoardView;
  settings: HexSettings | undefined;
  roomId: string;
  disabled: boolean;
  mobileFlagMode: boolean;
  isMobile: boolean;
  isExploding: boolean;
  hintKey: string | null;
  startCell: { col: number; row: number } | null;
  scrollRef: RefObject<HTMLDivElement | null>;
  /** Synchronized start (Full): only this cell is clickable, and only until `lockReady`. */
  lockToCell?: { col: number; row: number } | null;
  lockReady?: boolean;
  /** The server refuses marks until the synchronized start is done: nothing is shown nor sent. */
  marksLocked?: boolean;
  /** Changes with the board (next board of the match). */
  resetKey: number;
}

function VersusHexBoard({
  view, settings, roomId, disabled, mobileFlagMode, isMobile, isExploding, hintKey, startCell, scrollRef,
  lockToCell = null, lockReady = false, marksLocked = false, resetKey,
}: VersusHexBoardProps) {
  const { orient, gameState, minesPlaced } = view;
  const showConsecutive = settings?.showConsecutive ?? true;

  // Actions in flight (utils/cellFlow.ts): a revealed cell looks pressed until the server answers, a mark shows at
  // once and is rolled back if the server refuses it. The server's view stays the truth; no reveal is ever anticipated.
  const { flow, marks } = useCellFlow({
    cellState: key => hexCellState(view.grid, key),
    root: scrollRef,
    view: view.grid,
    resetKey: `${roomId}|${resetKey}`,
    canSend: () => socket.connected,
  });
  const grid = useMemo(() => overlayHexGrid(view.grid, marks), [view.grid, marks]);

  const reveal = (col: number, row: number) => {
    if (disabled || !hexCanReveal(grid[col]?.[row], gameState)) return;
    flow.press(cellKey(col, row), () => emitWithAck(socket, "versus:hex_reveal", { roomId, col, row }, REVEAL_ACK_MS));
  };

  const flag = (col: number, row: number, mark?: CellMark) => {
    if (disabled || marksLocked || lockToCell != null) return;
    const target = hexMarkTarget(grid[col]?.[row], gameState, mark);
    if (target === null) return;
    flow.mark(cellKey(col, row), target, () => emitWithAck(socket, "versus:hex_flag", { roomId, col, row, mark: target }, MARK_ACK_MS));
  };

  // Touch and pen gestures (the mouse keeps the click / contextmenu handlers of the cells).
  const gestureFor = (key: string): CellGesture | null => {
    const [col, row] = parseCellKey(key);
    const cell = grid[col]?.[row];
    if (!cell || !cell.active) return null;
    const leftClick = () => reveal(col, row);
    if (lockToCell != null) {
      // Locked start: only the yellow cell reveals, whatever the flag mode.
      const isTarget = lockToCell.col === col && lockToCell.row === row;
      return isTarget && !lockReady ? { tap: leftClick } : null;
    }
    if (cell.revealed) return { tap: leftClick };
    const rightClick = () => flag(col, row);
    // Nothing can be marked before the first reveal: a tap acts at once.
    if (gameState === "idle") return { tap: mobileFlagMode ? rightClick : leftClick };
    return closedCellGesture({
      leftClick, rightClick, flagMode: mobileFlagMode,
      mark: { current: hexMark(cell), set: mark => flag(col, row, mark) },
    });
  };
  const gestures = useCellGestures({ cell: gestureFor, disabled, resetKey });

  // === Layout ===
  const layoutCols = view.cols;
  const layoutRows = view.rows;
  let ox: number, oy: number, svgW: number, svgH: number;
  if (orient === "pointy") {
    const hw = SQRT3 * HEX_SIZE;
    ox = MARGIN + ROW_LW + hw / 2;
    oy = MARGIN + HEX_SIZE;
    svgW = MARGIN + ROW_LW + hw * layoutCols + hw / 2 + MARGIN;
    svgH = 2 * MARGIN + 1.5 * HEX_SIZE * (layoutRows - 1) + 2 * HEX_SIZE;
  } else {
    const hh = SQRT3 * HEX_SIZE;
    ox = MARGIN + HEX_SIZE;
    oy = MARGIN + LABEL_H + hh / 2;
    svgW = 2 * MARGIN + 1.5 * HEX_SIZE * (layoutCols - 1) + 2 * HEX_SIZE;
    svgH = MARGIN + LABEL_H + hh * layoutRows + hh / 2 + MARGIN;
  }

  const lineSegments = (settings?.showLineHints ?? true) ? resolveHexLineSegments(view) : null;
  const colSegments = orient === "flat" ? lineSegments : null;
  const rowSegments = orient === "pointy" ? lineSegments : null;

  const startKey = startCell ? `${startCell.col},${startCell.row}` : null;

  const hintText = (key: string, seg: HexLineSegment, hx: number, hy: number) => {
    const display = minesPlaced ? formatLineHint(seg.mineCount, seg.consecutive, showConsecutive) : "·";
    const fill = !minesPlaced ? "#334155" : seg.mineCount === 0 ? "#cbd5e1" : "#fda4af";
    const fontSize = display.length >= 4 ? 14 : display.length >= 3 ? 17 : 20;
    return (
      <text
        key={key}
        x={hx} y={hy}
        textAnchor="middle" dominantBaseline="central"
        fontSize={fontSize} fontWeight="700" fontFamily="monospace"
        fill={fill}
      >
        {display}
      </text>
    );
  };

  return (
    <>
      <style>{`
        @keyframes hex-board-drift {
          0%   { background-position: 0% 0%; }
          50%  { background-position: 100% 100%; }
          100% { background-position: 0% 0%; }
        }
        .hex-board-bg {
          background: linear-gradient(
            135deg,
            #1a1238 0%,
            #0e1828 35%,
            #0c1220 55%,
            #0d1c30 75%,
            #101428 100%
          );
          background-size: 250% 250%;
          animation: hex-board-drift 55s ease-in-out infinite;
        }
      `}</style>
      <div
        className="board-slot w-full"
        style={{ maxWidth: `min(99vw, ${Math.max(svgW + 24, 480)}px)` }}
      >
        <div
          ref={scrollRef}
          className="game-board board-scroll relative overflow-auto rounded-xl md:rounded-2xl border border-white/[0.08] shadow-[0_20px_60px_-15px_rgba(0,0,0,0.7)] w-full max-h-[calc(100dvh-260px)] md:max-h-[calc(100dvh-240px)]"
          style={{ touchAction: "pan-x pan-y" }}
        >
          {/* Animated gradient background — drifts top-left → bottom-right */}
          <div
            className="hex-board-bg absolute inset-0 pointer-events-none"
            style={{ borderRadius: "inherit", minWidth: isMobile ? svgW + 4 : undefined, minHeight: isMobile ? svgH + 4 : undefined }}
          />
          <div {...gestures.boardProps} className="relative p-0.5 md:p-1.5">
            <svg
              viewBox={`0 0 ${svgW} ${svgH}`}
              preserveAspectRatio="xMidYMid meet"
              className={disabled ? "pointer-events-none" : undefined}
              style={{ width: isMobile ? svgW : "100%", height: "auto", display: "block", touchAction: "pan-x pan-y", minWidth: isMobile ? svgW : undefined }}
              onContextMenu={e => e.preventDefault()}
            >
              <defs>
                <filter id="vhex-glow-red" x="-60%" y="-60%" width="220%" height="220%">
                  <feGaussianBlur stdDeviation="4" result="blur" />
                  <feMerge><feMergeNode in="blur" /><feMergeNode in="SourceGraphic" /></feMerge>
                </filter>
                <filter id="vhex-glow-amber" x="-60%" y="-60%" width="220%" height="220%">
                  <feGaussianBlur stdDeviation="3" result="blur" />
                  <feMerge><feMergeNode in="blur" /><feMergeNode in="SourceGraphic" /></feMerge>
                </filter>
              </defs>

              {/* Column hints (flat-top) */}
              {colSegments && colSegments.map((segs, col) =>
                segs.map((seg, sIdx) => {
                  let hx: number, hy: number;
                  if (seg.startIdx === 0) {
                    [hx] = hexPos(orient, col, 0, HEX_SIZE, ox, oy);
                    hy = MARGIN + LABEL_H / 2;
                  } else {
                    [hx, hy] = hexPos(orient, col, seg.startIdx - 1, HEX_SIZE, ox, oy);
                  }
                  return hintText(`ch${col}-${sIdx}`, seg, hx, hy);
                })
              )}

              {/* Row hints (pointy-top) */}
              {rowSegments && rowSegments.map((segs, row) =>
                segs.map((seg, sIdx) => {
                  let hx: number, hy: number;
                  if (seg.startIdx === 0) {
                    [, hy] = hexPos(orient, 0, row, HEX_SIZE, ox, oy);
                    hx = MARGIN + ROW_LW / 2;
                  } else {
                    [hx, hy] = hexPos(orient, seg.startIdx - 1, row, HEX_SIZE, ox, oy);
                  }
                  return hintText(`rh${row}-${sIdx}`, seg, hx, hy);
                })
              )}

              {/* Cells */}
              {Array.from({ length: layoutCols }, (_, col) =>
                Array.from({ length: layoutRows }, (_, row) => {
                  const cell: HexCellView | undefined = grid[col]?.[row];
                  if (!cell || !cell.active) return null;
                  const [cx, cy] = hexPos(orient, col, row, HEX_SIZE, ox, oy);
                  const pts = hexPolygon(orient, cx, cy, HEX_SIZE - 3);
                  const key = `${col},${row}`;
                  const isHinted = hintKey === key;
                  // Synchronized start: lockOut = dimmed/inert, lockTargetReady = "Prêt ✓". The start cell stays yellow.
                  const isLockTarget = lockToCell != null && lockToCell.col === col && lockToCell.row === row;
                  const lockOut = lockToCell != null && !isLockTarget;
                  const lockTargetReady = isLockTarget && lockReady;
                  const isStart = startKey === key;
                  const isBlast = isExploding && cell.revealed && !!cell.isMine;
                  const isWon = gameState === "won";
                  const numToDisplay = (cell.isDistant ? cell.distantMines : cell.adjacentMines) ?? 0;

                  let fill: string, stroke: string, sw = 1.5;

                  if (cell.revealed && cell.isMine) {
                    fill = isBlast ? "rgba(251,113,133,0.55)" : "rgba(127,29,29,0.45)";
                    stroke = isBlast ? "#f43f5e" : "#ef4444";
                    sw = isBlast ? 2.5 : 1.5;
                  } else if (cell.revealed) {
                    fill = tintedFill(numToDisplay);
                    stroke = isWon
                      ? "rgba(52,211,153,0.28)"
                      : numToDisplay > 0
                        ? tintedStroke(numToDisplay)
                        : "rgba(71,85,105,0.45)";
                  } else if (cell.flagged) {
                    fill = "rgba(251,113,133,0.18)";
                    stroke = "rgba(251,113,133,0.55)";
                  } else {
                    // Closed cell: matches the Démineur Grid palette
                    fill = "var(--tile)";
                    stroke = "var(--tile-line)";
                  }
                  if (isStart) {
                    fill = "rgba(251,191,36,0.22)";
                    stroke = "#fcd34d";
                    sw = 3;
                  }
                  if (isHinted) {
                    stroke = "#fcd34d";
                    sw = 3;
                  }
                  return (
                    <g
                      key={key}
                      opacity={lockOut ? 0.45 : undefined}
                      filter={
                        isBlast ? "url(#vhex-glow-red)"
                          : isHinted || isStart ? "url(#vhex-glow-amber)" : undefined
                      }
                    >
                      <polygon
                        data-cell={key}
                        points={pts}
                        fill={fill}
                        stroke={stroke}
                        strokeWidth={sw}
                        style={{
                          cursor: lockOut ? "not-allowed" : cell.revealed || lockTargetReady ? "default" : "pointer",
                          transition: "fill 0.12s, stroke 0.12s",
                        }}
                        className={!cell.revealed && !cell.flagged && !cell.questioned && !lockOut && !lockTargetReady ? "hover:brightness-[1.5] data-pressed:brightness-[0.7]" : ""}
                        onClick={() => {
                          if (lockOut || lockTargetReady) return;
                          reveal(col, row);
                        }}
                        onContextMenu={e => {
                          e.preventDefault();
                          if (lockToCell != null) return;
                          flag(col, row);
                        }}
                      />

                      {/* Start cell (Full style): glowing dot, pulsing until clicked */}
                      {isStart && !lockTargetReady && (!cell.revealed || (numToDisplay === 0 && !cell.isGiven)) && (
                        <circle
                          cx={cx} cy={cy}
                          r={5}
                          fill="#fcd34d"
                          className={cell.revealed ? undefined : "animate-pulse"}
                          style={{ pointerEvents: "none" }}
                        />
                      )}

                      {/* Synchronized start: "ready" check on the locked cell */}
                      {lockTargetReady && (
                        <text
                          x={cx} y={cy}
                          textAnchor="middle" dominantBaseline="central"
                          fontSize={22} fontWeight="800"
                          fill="#fde68a"
                          style={{ pointerEvents: "none", userSelect: "none" }}
                        >
                          ✓
                        </text>
                      )}

                      {/* Distant indicator: dashed ring around the cell */}
                      {cell.revealed && !cell.isMine && cell.isDistant && (
                        <circle
                          cx={cx} cy={cy}
                          r={HEX_SIZE * 0.62}
                          fill="none"
                          stroke="rgba(196,181,253,0.55)"
                          strokeWidth={1.4}
                          strokeDasharray="3 3"
                          style={{ pointerEvents: "none" }}
                        />
                      )}

                      {/* Adjacency / distant hint number */}
                      {cell.revealed && !cell.isMine && numToDisplay > 0 && (() => {
                        let label: string;
                        if (cell.isDistant) {
                          label = `(${numToDisplay})`;
                        } else if (numToDisplay <= 1 || !showConsecutive) {
                          label = String(numToDisplay);
                        } else {
                          label = (cell.adjacentConsecutive ?? true)
                            ? `{${numToDisplay}}`
                            : `-${numToDisplay}-`;
                        }
                        const fontSize = label.length >= 4 ? 14 : label.length >= 3 ? 17 : 21;
                        const color = cell.isDistant
                          ? "#c4b5fd"
                          : NUM_COLORS[Math.min(numToDisplay, 6)];
                        return (
                          <text
                            x={cx} y={cy}
                            textAnchor="middle" dominantBaseline="central"
                            fontSize={fontSize} fontWeight="700" fontFamily="monospace"
                            fill={color}
                            style={{ pointerEvents: "none", userSelect: "none" }}
                          >
                            {label}
                          </text>
                        );
                      })()}

                      {/* Pre-revealed cell with 0 adjacent mines: white so it reads clearly */}
                      {cell.revealed && !cell.isMine && numToDisplay === 0 && cell.isGiven && (
                        <text
                          x={cx} y={cy}
                          textAnchor="middle" dominantBaseline="central"
                          fontSize={17} fontWeight="700" fontFamily="monospace"
                          fill="rgba(226,232,240,0.92)"
                          style={{ pointerEvents: "none", userSelect: "none" }}
                        >
                          {cell.isDistant ? "(0)" : "0"}
                        </text>
                      )}

                      {/* Flag */}
                      {!cell.revealed && cell.flagged && (
                        <text
                          x={cx + 3} y={cy}
                          textAnchor="middle" dominantBaseline="central"
                          fontSize={18}
                          style={{ pointerEvents: "none", userSelect: "none" }}
                        >
                          🚩
                        </text>
                      )}

                      {/* Question mark */}
                      {!cell.revealed && cell.questioned && (
                        <text
                          x={cx} y={cy}
                          textAnchor="middle" dominantBaseline="central"
                          fontSize={22} fontWeight="800" fontFamily="monospace"
                          fill="#c4b5fd"
                          style={{ pointerEvents: "none", userSelect: "none" }}
                        >
                          ?
                        </text>
                      )}
                    </g>
                  );
                })
              )}
            </svg>
          </div>
        </div>
      </div>
      {gestures.menu && <CellMarkMenu {...gestures.menu} />}
    </>
  );
}

// === End-of-match modal ===
interface MatchEndModalProps {
  matchEnd: VersusMatchEnd;
  rematchWantedByMe: boolean;
  rematchWantedByOpponent: boolean;
  onRematch: () => void;
  onViewBoard: () => void;
  onLeave: () => void;
}

function MatchEndModal({
  matchEnd, rematchWantedByMe, rematchWantedByOpponent, onRematch, onViewBoard, onLeave,
}: MatchEndModalProps) {
  const win = matchEnd.myResult === "win";
  const draw = matchEnd.myResult === "draw";
  const Icon = win ? Trophy : draw ? Scale : Skull;
  const tint = win ? "glass-tint-mint" : draw ? "glass-tint-amber" : "glass-tint-coral";
  const glow = draw
    ? "0 0 60px -10px rgba(251,191,36,0.45), 0 0 38px -12px rgba(56,189,248,0.55)"
    : win ? "0 0 60px -10px rgba(52,211,153,0.5)" : "0 0 60px -10px rgba(251,113,133,0.5)";
  const { myBoards, opponentBoards, myProgressPct, opponentProgressPct, durationMs } = matchEnd.stats;
  const sameBoardCount = myBoards === opponentBoards;

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="result-overlay fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-md p-4"
    >
      <motion.div
        role="dialog"
        aria-labelledby="VersusGame-title-0"
        initial={{ scale: 0.9, y: 20, opacity: 0 }}
        animate={{ scale: 1, y: 0, opacity: 1 }}
        exit={{ scale: 0.9, y: 20, opacity: 0 }}
        transition={{ type: "spring", stiffness: 300, damping: 26 }}
        className={`glass-strong ${tint} p-5 md:p-8 rounded-3xl max-w-md w-full text-center`}
        style={{ boxShadow: `0 30px 80px -20px rgba(0,0,0,0.7), ${glow}` }}
      >
        <div
          className={`mx-auto mb-3 w-16 h-16 md:w-20 md:h-20 rounded-full flex items-center justify-center border ${
            win ? "bg-emerald-400/15 border-emerald-300/30"
              : draw ? "bg-amber-400/15 border-cyan-300/30" : "bg-rose-400/15 border-rose-300/30"
          }`}
        >
          <Icon className={`w-8 h-8 md:w-10 md:h-10 ${win ? "text-mint-accent" : draw ? "text-cyan-300" : "text-coral-accent"}`} />
        </div>
        <h2 id="VersusGame-title-0"
          className={`text-3xl md:text-5xl font-black mb-2 ${
            win
              ? "text-mint-accent drop-shadow-[0_0_15px_rgba(52,211,153,0.5)]"
              : draw ? "text-amber-300 drop-shadow-[0_0_15px_rgba(251,191,36,0.5)]"
                : "text-coral-accent drop-shadow-[0_0_15px_rgba(251,113,133,0.5)]"
          }`}
        >
          {win ? "VICTOIRE" : draw ? "ÉGALITÉ" : "DÉFAITE"}
        </h2>
        <p className="text-slate-300 mb-4 md:mb-6 text-sm md:text-base">{reasonLabel(matchEnd.reason)}</p>

        <div className="grid grid-cols-3 gap-2 mb-5 md:mb-6">
          <div className="glass rounded-2xl p-2.5 md:p-3">
            <div className="text-[10px] text-slate-500 uppercase tracking-[0.14em] font-bold mb-1">Vos plateaux</div>
            <div className="text-xl md:text-2xl font-black font-mono tabular-nums text-white">{myBoards}</div>
            {sameBoardCount && myProgressPct !== undefined && (
              <div className="text-xs font-mono tabular-nums text-cyan-300">{Math.round(myProgressPct)}%</div>
            )}
          </div>
          <div className="glass rounded-2xl p-2.5 md:p-3">
            <div className="text-[10px] text-slate-500 uppercase tracking-[0.14em] font-bold mb-1">Adversaire</div>
            <div className="text-xl md:text-2xl font-black font-mono tabular-nums text-white">{opponentBoards}</div>
            {sameBoardCount && opponentProgressPct !== undefined && (
              <div className="text-xs font-mono tabular-nums text-rose-300">{Math.round(opponentProgressPct)}%</div>
            )}
          </div>
          <div className="glass rounded-2xl p-2.5 md:p-3">
            <div className="text-[10px] text-slate-500 uppercase tracking-[0.14em] font-bold mb-1">Durée</div>
            <div className="text-xl md:text-2xl font-black font-mono tabular-nums text-white">{formatDuration(durationMs)}</div>
          </div>
        </div>

        <div className="flex flex-col gap-2.5 md:gap-3">
          {rematchWantedByOpponent && !rematchWantedByMe && (
            <div className="mx-auto glass-tint-amber px-3 py-1 rounded-full text-xs md:text-sm font-bold text-amber-200 animate-pulse">
              L&apos;adversaire veut une revanche !
            </div>
          )}
          {rematchWantedByMe ? (
            <button
              disabled
              className="w-full py-3.5 md:py-4 glass text-slate-300 font-bold text-base md:text-lg rounded-2xl flex items-center justify-center gap-2 cursor-wait"
            >
              <Loader2 className="w-5 h-5 animate-spin" />
              En attente de l&apos;adversaire…
            </button>
          ) : rematchWantedByOpponent ? (
            <button
              onClick={onRematch}
              className="w-full py-3.5 md:py-4 bg-gradient-to-r from-emerald-300 to-teal-300 text-slate-950 font-black text-lg md:text-xl rounded-2xl shadow-[0_0_32px_-4px_rgba(52,211,153,0.8)] animate-pulse hover:brightness-110 active:scale-[0.98] transition-all"
            >
              ACCEPTER LA REVANCHE
            </button>
          ) : (
            <button
              onClick={onRematch}
              className="w-full py-3.5 md:py-4 bg-gradient-to-r from-rose-400 to-pink-400 text-slate-950 font-black text-lg md:text-xl rounded-2xl shadow-[0_10px_40px_-10px_rgba(251,113,133,0.6)] hover:brightness-110 active:scale-[0.98] transition-all"
            >
              REVANCHE
            </button>
          )}
          <button
            onClick={onViewBoard}
            className="w-full py-3.5 md:py-4 glass glass-sheen text-white font-bold text-base md:text-lg rounded-2xl hover:bg-white/10 transition-colors"
          >
            VOIR MON PLATEAU
          </button>
          <button
            onClick={onLeave}
            className="w-full py-3.5 md:py-4 glass-soft text-slate-200 font-black text-base md:text-lg rounded-2xl hover:bg-white/10 transition-colors"
          >
            MENU
          </button>
        </div>
      </motion.div>
    </motion.div>
  );
}

// === Flash synchronized start: the board stays hidden until both players press READY ===
function FlashReadyCard({ roomId, myReady, opponentReady }: {
  roomId: string;
  myReady: boolean;
  opponentReady: boolean;
}) {
  const urgent = !myReady && opponentReady;
  const waiting = myReady && !opponentReady;
  const tint = urgent ? "glass-tint-amber" : waiting ? "glass-tint-mint" : "glass-tint-coral";
  const glow = urgent
    ? "0 0 60px -10px rgba(251,191,36,0.55)"
    : waiting ? "0 0 60px -10px rgba(52,211,153,0.5)" : "0 0 60px -10px rgba(251,113,133,0.45)";
  const message = urgent
    ? "⚡ L'adversaire est prêt ! Cliquez sur PRÊT pour révéler le plateau !"
    : waiting
      ? "En attente de l'adversaire…"
      : "Les deux joueurs doivent être prêts avant que le plateau ne soit révélé.";
  const messageClass = urgent
    ? "text-amber-200 font-bold animate-pulse"
    : waiting ? "text-emerald-200 font-semibold" : "text-slate-300";

  return (
    <motion.div
      initial={{ scale: 0.9, y: 20, opacity: 0 }}
      animate={{ scale: 1, y: 0, opacity: 1 }}
      transition={{ type: "spring", stiffness: 300, damping: 26 }}
      className={`glass-strong ${tint} rounded-3xl max-w-md w-full p-6 md:p-8 text-center mt-4 md:mt-8`}
      style={{ boxShadow: `0 30px 80px -20px rgba(0,0,0,0.7), ${glow}` }}
    >
      <div
        className={`mx-auto mb-3 w-16 h-16 md:w-20 md:h-20 rounded-full flex items-center justify-center border ${
          urgent ? "bg-amber-400/15 border-amber-300/40"
            : waiting ? "bg-emerald-400/15 border-emerald-300/30" : "bg-rose-400/15 border-rose-300/30"
        }`}
      >
        <Zap className={`w-8 h-8 md:w-10 md:h-10 ${urgent ? "text-amber-300" : waiting ? "text-mint-accent" : "text-coral-accent"}`} />
      </div>
      <h2 className="text-xl md:text-3xl font-black mb-3 text-coral-accent drop-shadow-[0_0_15px_rgba(251,113,133,0.5)]">
        Départ synchronisé · Flash
      </h2>
      <p role="status" className={`mb-5 md:mb-6 text-sm md:text-base ${messageClass}`}>{message}</p>
      {myReady ? (
        <button
          disabled
          className="w-full py-3.5 md:py-4 glass glass-tint-mint border border-emerald-300/40 text-emerald-200 font-black text-lg md:text-xl rounded-2xl flex items-center justify-center gap-2 cursor-wait"
        >
          <Loader2 className="w-5 h-5 animate-spin" />
          PRÊT ✓
        </button>
      ) : (
        <button
          onClick={() => socket.emit("versus:start_ready", { roomId })}
          className={`w-full py-3.5 md:py-4 bg-gradient-to-r from-emerald-300 to-teal-300 text-slate-950 font-black text-lg md:text-xl rounded-2xl shadow-[0_0_32px_-4px_rgba(52,211,153,0.8)] hover:brightness-110 active:scale-[0.98] transition-all ${
            opponentReady ? "animate-pulse" : ""
          }`}
        >
          PRÊT
        </button>
      )}
    </motion.div>
  );
}

function OvertimeBanner({ overtime, iAmFallen, opponent, myProgressPct }: {
  overtime: VersusOvertime;
  iAmFallen: boolean;
  opponent: OpponentSummary;
  myProgressPct: number;
}) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, []);

  const secondsLeft = Math.ceil(Math.max(0, overtime.endsAt - now) / 1000);
  const clock = `${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, "0")}`;
  const targetBoard = overtime.targetBoardsCleared + 1;
  const oppBoardNumber = Math.max(1, opponent.boardIndex + 1);
  const opponentProgress = Math.min(100, Math.max(0, Math.round(opponent.progressPct)));
  // Progression figée de l'éliminé (réservée à lui par le serveur) ; départage : plateaux d'abord, puis %.
  const fallenProgress = Math.min(100, Math.max(0, Math.round(overtime.targetProgressPct ?? myProgressPct)));
  const standing = opponent.boardsCleared - overtime.targetBoardsCleared || opponentProgress - fallenProgress;

  return (
    <div className="mb-2 w-full max-w-xl rounded-2xl glass-strong glass-tint-amber border border-amber-300/30 px-3 py-2 text-center text-xs md:text-sm text-amber-100 shadow-[0_0_22px_-8px_rgba(251,113,133,0.55)]">
      {iAmFallen ? (
        <>
          <p>
            <strong>Éliminé · Sursis <span className="tabular-nums">{clock}</span></strong>
            {" — "}{standing > 0 ? "L'adversaire vous dépasse" : standing < 0 ? "Vous restez devant" : "Égalité"}
          </p>
          <p className="mt-0.5 font-bold tabular-nums">
            <span className="text-cyan-300">Moi #{targetBoard} · {fallenProgress}{"\u00a0"}%</span>
            {" · "}
            <span className="text-rose-300">Adversaire #{oppBoardNumber} · {opponentProgress}{"\u00a0"}%</span>
          </p>
          <div
            role="progressbar"
            aria-label={`Progression de ${opponent.pseudo} sur le plateau ${oppBoardNumber}`}
            aria-valuenow={opponentProgress}
            className="mx-auto mt-1.5 h-1 w-full max-w-48 overflow-hidden rounded-full bg-white/10"
          >
            <div
              className="h-full rounded-full bg-linear-to-r from-amber-300 to-rose-400 transition-[width] duration-300"
              style={{ width: `${opponentProgress}%` }}
            />
          </div>
        </>
      ) : (
        <p>
          <strong>SURSIS · <span className="tabular-nums">{clock}</span></strong>
          {" — "}{overtime.targetBoardsCleared === 0
            ? "Terminez le plateau #1 pour gagner !"
            : `Dépassez le plateau #${targetBoard} pour gagner !`}
        </p>
      )}
    </div>
  );
}

// === Main screen ===
export default function VersusGame({
  match, boardIndex, boardState, boardsCleared, overtime, transitionGrid, isTransitioning,
  opponent, isExploding, lastHint, matchEnd,
  rematchWantedByMe, rematchWantedByOpponent, onForfeit, onRematch, onLeave,
  activeAccount, notificationProps, pendingCount = 0,
}: VersusGameProps) {
  const [isScanning, setIsScanning] = useState(false);
  const [mobileFlagMode, setMobileFlagMode] = useState(false);
  const [socialOpen, setSocialOpen] = useState(false);
  const [confirmForfeit, setConfirmForfeit] = useState(false);
  const [dismissedEndKey, setDismissedEndKey] = useState<string | null>(null);
  const [expiredHint, setExpiredHint] = useState<LastHint | null>(null);
  const [boardInnerH, setBoardInnerH] = useState(0);

  const showMinimap = useSessionStore((s) => s.showMinimap);
  const toggleMinimap = useSessionStore((s) => s.toggleMinimap);

  const boardRef = useRef<HTMLDivElement>(null);
  const hexBoardRef = useRef<HTMLDivElement>(null);
  const canInteractRef = useRef(false);

  const isMobile = useSyncExternalStore(subscribeResize, getIsMobile, getIsMobileServer);

  // Forfeit needs a second click within a short window.
  useEffect(() => {
    if (!confirmForfeit) return;
    const t = setTimeout(() => setConfirmForfeit(false), FORFEIT_CONFIRM_MS);
    return () => clearTimeout(t);
  }, [confirmForfeit]);

  // Hint highlight: each new lastHint object is shown, then marked expired by a timer.
  useEffect(() => {
    if (!lastHint) return;
    const t = setTimeout(() => setExpiredHint(lastHint), HINT_HIGHLIGHT_MS);
    return () => clearTimeout(t);
  }, [lastHint]);

  const { gameType, style, format } = match.config;
  const isMs = gameType === "minesweeper";
  const msState = boardState as VersusMinesweeperState;
  const msGrid = Array.isArray(msState?.grid) ? msState.grid : [];
  const msRows = msGrid.length;
  const msCols = isMs ? msGrid[0]?.length || 0 : 0;
  const hexState = boardState as VersusHexState;
  const hexView = isMs ? null : resolveHexView(hexState);
  const hexSettings = hexState.settings ?? match.config.hexSettings;

  // === Synchronized start (first board only) ===
  const startSync = boardState.startSync ?? null;
  const cellSyncActive = boardIndex === 0 && startSync?.mode === "cell" && !startSync.done && !matchEnd;
  const flashReadyActive = boardIndex === 0 && startSync?.mode === "ready_button" && !startSync.done && !matchEnd;
  const startSyncBlocking = cellSyncActive || flashReadyActive;

  // The board is unmounted while the Flash ready card is shown: re-attach the observer once it appears.
  useEffect(() => {
    const board = boardRef.current;
    if (!board || !isMs || !msRows || !msCols) return;
    const measure = () => {
      const gap = isMobile ? 2 : 4;
      const pad = isMobile ? 12 : 40;
      const innerW = board.clientWidth - pad;
      // Same tracks as Grid.tsx: fixed 30px on mobile, minmax(28px, 1fr) above.
      const cellW = isMobile ? 30 : Math.max(28, (innerW - (msCols - 1) * gap) / msCols);
      setBoardInnerH(msRows * cellW + (msRows - 1) * gap);
    };

    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(board);
    return () => ro.disconnect();
  }, [isMs, isMobile, msRows, msCols, flashReadyActive]);

  // End modal visibility is derived: a new matchEnd has a new key, so it shows again
  // after a previous one was dismissed.
  const endKey = matchEnd
    ? `${matchEnd.roomId}|${matchEnd.winnerKey ?? ""}|${matchEnd.reason}|${matchEnd.stats.durationMs}`
    : null;
  const showEndModal = matchEnd !== null && endKey !== dismissedEndKey;

  const hintActive = lastHint !== null && expiredHint !== lastHint;
  const hintKey = hintActive && lastHint.col !== undefined && lastHint.row !== undefined
    ? `${lastHint.col},${lastHint.row}`
    : null;
  const hintNone = hintActive && !!lastHint.none;

  // === Board metrics ===
  const totalRounds = match.totalRounds ?? match.config.rounds ?? null;
  const boardNumber = Math.max(1, boardIndex + 1);
  const boardLabel = format === "rounds" && totalRounds
    ? `Manche ${Math.min(boardNumber, totalRounds)} / ${totalRounds}`
    : `Plateau #${boardNumber}`;

  let minesLeft = 0;
  let hp = 0;
  let maxHp = 0;
  const infiniteHearts = !isMs && (hexSettings?.mistakesAllowed ?? 0) < 0;
  let hasBoard = false;
  if (isMs) {
    const flags = msGrid.reduce((acc, row) => acc + row.reduce((a, c) => a + (c.flag === 1 ? 1 : 0), 0), 0);
    minesLeft = msState.mines - flags;
    hp = msState.hp;
    maxHp = Math.max(hp, msState.maxHp ?? match.config.minesweeperConfig?.hp ?? hp);
    hasBoard = msRows > 0;
  } else if (hexView) {
    const flags = hexView.grid.reduce(
      (acc, column) => acc + column.reduce((a, c) => a + (c?.active && c.flagged && !c.revealed ? 1 : 0), 0), 0,
    );
    minesLeft = hexView.totalMines - flags;
    maxHp = hexState.maxHp ?? (hexSettings ? hexSettings.mistakesAllowed + 1 : 0);
    hp = hexState.hp ?? Math.max(0, maxHp - hexView.mistakes);
    maxHp = Math.max(maxHp, hp);
    hasBoard = hexView.grid.length > 0;
  }

  const myAccountKey = activeAccount ? `${activeAccount.pseudo}#${activeAccount.tag}` : null;
  const iAmFallen = !!overtime && !!myAccountKey && overtime.fallenKey === myAccountKey;
  const myAlive = !iAmFallen && (isMs
    ? (msState.alive ?? (hp > 0))
    : (hexState.alive ?? (infiniteHearts || hp > 0)));
  const rawProgress = isMs ? msState.progressPct : hexState.progressPct;
  let myProgressPct = 0;
  if (typeof rawProgress === "number" && Number.isFinite(rawProgress)) {
    myProgressPct = Math.min(100, Math.max(0, Math.round(rawProgress)));
  } else if (isMs) {
    const totalCells = msRows * msCols;
    const totalSafe = Math.max(0, totalCells - (Number.isFinite(msState.mines) ? msState.mines : 0));
    const openedSafe = msGrid.reduce((acc, row) => acc + row.reduce((a, c) => a + (c && c.isOpen && !c.isMine ? 1 : 0), 0), 0);
    myProgressPct = totalSafe > 0 ? Math.min(100, Math.max(0, Math.round((100 * openedSafe) / totalSafe))) : 0;
  } else if (hexView) {
    let activeCount = 0;
    let openedSafe = 0;
    for (const col of hexView.grid) for (const c of col) {
      if (c?.active) {
        activeCount++;
        if (c.revealed && !c.isMine) openedSafe++;
      }
    }
    const totalSafe = Math.max(0, activeCount - (Number.isFinite(hexView.totalMines) ? hexView.totalMines : 0));
    myProgressPct = totalSafe > 0 ? Math.min(100, Math.max(0, Math.round((100 * openedSafe) / totalSafe))) : 0;
  }
  const canInteract = !matchEnd && !isTransitioning && myAlive;

  // Grid's deferred tap callbacks may run after the board has been locked.
  useLayoutEffect(() => {
    canInteractRef.current = canInteract;
    return () => { canInteractRef.current = false; };
  }, [canInteract]);

  // The server only sends a start cell for the first board of a Full match; it stays marked.
  const msStartMarker = boardIndex === 0 && isMs ? msState.startCell ?? null : null;
  const hexStartMarker = boardIndex === 0 && !isMs ? hexState.startCell ?? null : null;

  // === Start-cell hints (Full style) ===
  const msStartCell = boardIndex === 0 && isMs && style === "full" && canInteract && msState.startCell
    && !msGrid.some(r => r.some(c => c.isOpen))
    ? msState.startCell
    : null;
  const hexStartCell = boardIndex === 0 && !isMs && style === "full" && canInteract && hexView && hexState.startCell
    && !hexView.grid.some(col => col.some(c => c?.revealed))
    ? hexState.startCell
    : null;

  // === Tools ===
  const scansAvailable = isMs ? msState.scansAvailable ?? 0 : 0;
  const scanEnabled = scansAvailable > 0 && canInteract && !startSyncBlocking;
  const scanActive = isScanning && scanEnabled;
  const hintsLeft = hexView?.hintsLeft ?? 0;
  const hintDisabled = !canInteract || startSyncBlocking || hintsLeft <= 0 || hexView?.gameState !== "playing";

  const minimapVisible = !matchEnd && showMinimap && hasBoard && !flashReadyActive;

  const handleForfeit = () => {
    if (confirmForfeit) {
      setConfirmForfeit(false);
      onForfeit();
    } else {
      setConfirmForfeit(true);
    }
  };

  const useHint = () => {
    if (hintDisabled) return;
    socket.emit("versus:hex_hint", { roomId: match.roomId });
  };

  // === HUD fragments (shared by desktop and compact mobile layouts) ===
  const backBtn = (
    <button
      type="button"
      onClick={onLeave}
      title="Retour au menu principal"
      aria-label="Retour au menu principal"
      className="glass glass-sheen shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-black tracking-widest text-slate-200 hover:text-white transition-colors"
    >
      <ArrowLeft size={14} />
      <span className="hidden sm:inline">Menu</span>
    </button>
  );
  const styleBadge = (
    <span className="glass px-2 py-0.5 rounded-md text-[10px] md:text-[11px] font-black tracking-widest text-coral-accent">
      {style === "full" ? "FULL" : "FLASH"}
    </span>
  );
  const gameBadge = (
    <span className="glass px-2 py-0.5 rounded-md text-[10px] md:text-[11px] font-black tracking-widest text-slate-200">
      {isMs ? "DÉMINEUR" : "HEXCELLS"}
    </span>
  );
  const minesEl = (
    <span className="flex items-center gap-1.5 glass-tint-coral px-2 md:px-2.5 py-1 rounded-lg" title="Mines restantes">
      <Bomb className="w-3.5 h-3.5 text-rose-400" />
      <span className="text-rose-300 font-bold font-mono tabular-nums text-xs md:text-sm">{minesLeft}</span>
    </span>
  );
  const toolBtn = isMs ? (
    <button
      onClick={() => { if (scanEnabled) setIsScanning(s => !s); }}
      disabled={!scanEnabled}
      aria-pressed={scanActive}
      title="Scanner une case : révèle si elle est minée"
      className={`flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-xs font-bold transition-all glass-sheen ${
        scanActive
          ? "glass-tint-amber text-amber-200 ring-1 ring-rose-300/50 shadow-[0_0_18px_-3px_rgba(252,211,77,0.65)]"
          : scanEnabled
            ? "glass text-slate-200 hover:text-white"
            : "glass text-slate-600 cursor-not-allowed"
      }`}
    >
      <Radar className="w-3.5 h-3.5" />
      Scanner · {scansAvailable}
    </button>
  ) : (
    <button
      onClick={useHint}
      disabled={hintDisabled}
      title="Révèle ou marque une cellule logiquement déductible"
      className={`flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-xs font-bold transition-all glass-sheen ${
        hintDisabled
          ? "glass text-slate-600 cursor-not-allowed"
          : "glass-tint-amber text-amber-200 hover:brightness-110 shadow-[0_0_16px_-5px_rgba(252,211,77,0.5)]"
      }`}
    >
      <Lightbulb className="w-3.5 h-3.5" />
      Aide · {hintsLeft}
    </button>
  );
  const heartsEl = (
    <span className="flex items-center gap-1 glass px-2 md:px-2.5 py-1 rounded-lg" title="Mes cœurs">
      <Hearts hp={hp} maxHp={maxHp} infinite={infiniteHearts} />
    </span>
  );
  const endBtn = matchEnd ? (
    <button
      onClick={() => setDismissedEndKey(null)}
      className="relative flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-xs font-bold glass-sheen glass-tint-mint text-mint-accent hover:brightness-110 transition-all"
    >
      <Trophy className="w-3.5 h-3.5" />
      Voir résultats
      {rematchWantedByOpponent && !rematchWantedByMe && (
        <span className="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-amber-300 shadow-[0_0_8px_rgba(252,211,77,0.9)] animate-pulse" />
      )}
    </button>
  ) : (
    <button
      onClick={handleForfeit}
      title="Abandonner la partie"
      className={`flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-xs font-bold transition-all glass-sheen ${
        confirmForfeit
          ? "glass-tint-coral text-rose-200 ring-1 ring-rose-300/60 shadow-[0_0_18px_-3px_rgba(251,113,133,0.65)]"
          : "glass text-slate-300 hover:text-white"
      }`}
    >
      {confirmForfeit ? <Skull className="w-3.5 h-3.5" /> : <FlagIcon className="w-3.5 h-3.5" />}
      {confirmForfeit ? "Confirmer ?" : <span className="hidden sm:inline">Abandonner</span>}
    </button>
  );

  // Minesweeper board width: 40px cells + 4px gap + 40px glass padding (same as the solo screen).
  const msBoardMaxW = msCols ? msCols * 40 + (msCols - 1) * 4 + 40 : 340;

  // Banner above the board during the synchronized start of a Full match.
  let cellSyncBanner: { text: string; className: string } | null = null;
  if (cellSyncActive) {
    if (!startSync.myReady && !startSync.opponentReady) {
      cellSyncBanner = {
        text: "Cliquez sur la case jaune pour démarrer la course (en attente des deux joueurs)",
        className: "glass-tint-amber border border-amber-300/40 text-amber-100 font-semibold",
      };
    } else if (!startSync.myReady) {
      cellSyncBanner = {
        text: "⚡ L'adversaire est prêt ! Cliquez sur la case jaune pour lancer !",
        className: "glass-tint-amber border border-amber-300/70 text-amber-100 font-bold shadow-[0_0_24px_-4px_rgba(251,191,36,0.75)] animate-pulse",
      };
    } else if (!startSync.opponentReady) {
      cellSyncBanner = {
        text: "✓ Prêt ! En attente que l'adversaire clique sur la case jaune…",
        className: "glass-tint-mint border border-emerald-300/45 text-emerald-100 font-semibold",
      };
    }
  }

  return (
    <GameContainer isExploding={isExploding} theme="coral">
      <div className="game-stage flex flex-col items-center w-full p-2 md:p-4">
        {/* Opponent bar + personal HUD — sticky, float above the board */}
        <div className="w-full max-w-6xl mb-3 md:mb-5 sticky top-0 z-30 flex flex-col gap-1.5 md:gap-2">
          <OpponentBar
            opponent={opponent}
            format={match.config.format}
            totalRounds={match.totalRounds}
            myBoardIndex={boardIndex}
            myBoardsCleared={boardsCleared}
            myProgressPct={myProgressPct}
            myAlive={myAlive}
            myPseudo={activeAccount?.pseudo}
            overtime={overtime}
            myAccountKey={myAccountKey}
          />

          {/* Desktop HUD — capsule style */}
          <div className="hidden md:flex hud-capsule hud-border-shimmer glass-tint-coral rounded-2xl px-4 py-3 items-center justify-between gap-3 relative overflow-hidden">
            <div className="flex items-center gap-2.5">
              {backBtn}
              <span className="text-sm font-black tracking-widest text-coral-accent whitespace-nowrap">{boardLabel}</span>
              {styleBadge}
              {gameBadge}
            </div>
            <div className="flex items-center gap-2 text-sm font-mono">
              {minesEl}
              {toolBtn}
              {heartsEl}
              {endBtn}
            </div>
          </div>

          {/* Mobile HUD — compact bar */}
          <div className="duel-hud flex md:hidden flex-col gap-1.5 hud-capsule glass-tint-coral rounded-2xl px-2.5 py-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                {backBtn}
                <span className="text-xs font-black tracking-widest text-coral-accent whitespace-nowrap">{boardLabel}</span>
              </div>
              <div className="flex items-center gap-1.5">
                {styleBadge}
                {gameBadge}
              </div>
            </div>
            <div className="flex items-center justify-between gap-1.5 flex-wrap">
              <div className="flex items-center gap-1.5">
                {minesEl}
                {heartsEl}
              </div>
              <div className="flex items-center gap-1.5">
                {toolBtn}
                {endBtn}
              </div>
            </div>
          </div>
        </div>

        {/* Synchronized start (Full): both players must click the yellow cell */}
        {cellSyncBanner && (
          <div
            role="status"
            className={`mb-2 w-full max-w-xl rounded-2xl glass-strong px-3 py-2 text-center text-xs md:text-sm ${cellSyncBanner.className}`}
          >
            {cellSyncBanner.text}
          </div>
        )}

        {/* Start hint banner */}
        {!cellSyncActive && (msStartCell || hexStartCell) && (
          <div className="mb-2 glass-tint-amber px-3 py-1 rounded-full text-[11px] md:text-xs font-semibold text-amber-200 animate-pulse text-center">
            {msStartCell
              ? "Cliquez sur la case lumineuse pour commencer"
              : "Cliquez sur l'hexagone lumineux pour commencer"}
          </div>
        )}

        {/* Hex hint: nothing deducible */}
        {hintNone && (
          <motion.div
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            className="mb-2 text-[11px] md:text-xs text-amber-300 font-mono"
          >
            Aucune déduction logique trouvée
          </motion.div>
        )}

        {overtime && !matchEnd && (
          <OvertimeBanner overtime={overtime} iAmFallen={iAmFallen} opponent={opponent} myProgressPct={myProgressPct} />
        )}

        {/* Board (hidden behind the READY card during the Flash synchronized start) */}
        {flashReadyActive ? (
          <FlashReadyCard roomId={match.roomId} myReady={startSync.myReady} opponentReady={startSync.opponentReady} />
        ) : isMs ? (
          <div className="board-slot w-full">
            <div
              ref={boardRef}
              className="board-scroll glass-strong p-1.5 md:p-5 rounded-xl md:rounded-2xl overflow-auto max-h-[calc(100dvh-220px)]"
              style={{ width: `min(${msBoardMaxW}px, 100%)`, touchAction: "pan-x pan-y" }}
            >
              <div
                className="relative"
                // Clip only vertically: the full width stays scrollable, scrollLeft is kept during the slide.
                style={isTransitioning ? { overflowY: "clip", height: boardInnerH || undefined } : undefined}
              >
                <motion.div
                  className={`w-full ${canInteract ? "" : "pointer-events-none"}`}
                  initial={false}
                  animate={isTransitioning && transitionGrid ? {
                    y: `-${((transitionGrid.length - msGrid.length) / transitionGrid.length) * 100}%`,
                  } : { y: 0 }}
                  transition={isTransitioning ? { duration: 2.0, ease: "easeInOut" } : { duration: 0 }}
                >
                  <Grid
                    grid={isTransitioning && transitionGrid ? transitionGrid : msGrid}
                    roomId={match.roomId}
                    isScanning={scanActive}
                    onScan={() => setIsScanning(false)}
                    myRole={match.myRole}
                    mobileFlagMode={mobileFlagMode}
                    disabled={!canInteract}
                    resetKey={boardIndex}
                    disableCursors={true}
                    highlightCell={msStartMarker}
                    lockToCell={cellSyncActive ? (msState.startCell ?? null) : null}
                    lockReady={cellSyncActive ? startSync.myReady : false}
                    optimistic
                    marksLocked={startBlocksMarks(startSync)}
                    onCellClick={(x, y) => canInteractRef.current
                      ? emitWithAck(socket, "versus:ms_click", { roomId: match.roomId, x, y }, REVEAL_ACK_MS) : REFUSED}
                    onCellFlag={(x, y, mark) => canInteractRef.current
                      ? emitWithAck(socket, "versus:ms_flag", { roomId: match.roomId, x, y, mark }, MARK_ACK_MS) : REFUSED}
                    onCellScan={(x, y) => canInteractRef.current
                      ? emitWithAck(socket, "versus:ms_scan", { roomId: match.roomId, x, y }, REVEAL_ACK_MS) : REFUSED}
                  />
                </motion.div>
              </div>
            </div>
          </div>
        ) : hexView ? (
          <VersusHexBoard
            view={hexView}
            settings={hexSettings}
            roomId={match.roomId}
            disabled={!canInteract}
            mobileFlagMode={mobileFlagMode}
            isMobile={isMobile}
            isExploding={isExploding}
            hintKey={hintKey}
            startCell={hexStartMarker}
            scrollRef={hexBoardRef}
            lockToCell={cellSyncActive ? (hexState.startCell ?? null) : null}
            lockReady={cellSyncActive ? startSync.myReady : false}
            marksLocked={startBlocksMarks(startSync)}
            resetKey={boardIndex}
          />
        ) : (
          <div className="glass px-4 py-3 rounded-2xl text-sm text-slate-400">Chargement du plateau…</div>
        )}

        {/* Global minimap — auto-hides when the board fits the screen */}
        {minimapVisible && (isMs
          ? <MiniMap grid={msGrid} scrollRef={boardRef} cellPitchPx={32} startCell={msStartMarker} />
          : hexView && <HexMiniMap grid={hexView.grid} scrollRef={hexBoardRef} orient={hexView.orient} theme="coral" startCell={hexStartMarker} />
        )}

        {/* End-of-match modal */}
        <AnimatePresence>
          {matchEnd && showEndModal && (
            <MatchEndModal
              key={endKey}
              matchEnd={matchEnd}
              rematchWantedByMe={rematchWantedByMe}
              rematchWantedByOpponent={rematchWantedByOpponent}
              onRematch={onRematch}
              onViewBoard={() => setDismissedEndKey(endKey)}
              onLeave={onLeave}
            />
          )}
        </AnimatePresence>

        {/* ── Mobile-only controls: minimap toggle + flag/click toggle ── */}
        {!matchEnd && (
          <div
            className="game-actions md:hidden fixed z-[35] flex items-center gap-2"
            style={{
              right: "max(1rem, env(safe-area-inset-right))",
              bottom: "max(1rem, env(safe-area-inset-bottom))",
            }}
          >
            <button
              onClick={toggleMinimap}
              aria-pressed={showMinimap}
              title={showMinimap ? "Masquer la minimap" : "Afficher la minimap"}
              className={`w-12 h-12 rounded-xl glass-strong flex items-center justify-center active:scale-95 transition-all border ${
                showMinimap
                  ? "border-slate-400/30 shadow-[0_0_14px_-4px_rgba(148,163,184,0.35)]"
                  : "border-slate-500/20 shadow-[0_0_14px_-4px_rgba(100,116,139,0.25)]"
              }`}
            >
              {showMinimap
                ? <EyeOff className="w-5 h-5 text-slate-300" />
                : <Eye className="w-5 h-5 text-slate-400" />}
            </button>
            <button
              onClick={() => setMobileFlagMode(m => !m)}
              aria-pressed={mobileFlagMode}
              title={mobileFlagMode ? "Tap = drapeau" : "Tap = révéler · double tap = drapeau · appui long = menu"}
              className={`w-14 h-14 rounded-2xl glass-strong flex items-center justify-center active:scale-95 transition-all border ${
                mobileFlagMode
                  ? "border-rose-300/40 shadow-[0_0_20px_-4px_rgba(251,113,133,0.55)]"
                  : "border-cyan-300/30 shadow-[0_0_20px_-6px_rgba(56,189,248,0.45)]"
              }`}
            >
              {mobileFlagMode
                ? <FlagIcon className="w-6 h-6 text-rose-300 fill-rose-300/40" />
                : <MousePointer2 className="w-6 h-6 text-cyan-accent" />}
            </button>
          </div>
        )}

        {/* Social + notifications (in-game) */}
        {activeAccount && (
          <>
            <button
              onClick={() => setSocialOpen(true)}
              className={`fixed left-4 bottom-4 social-trigger z-30 w-12 h-12 rounded-xl md:rounded-2xl glass-strong flex items-center justify-center hover:bg-white/[0.08] active:scale-95 transition-all shadow-[0_8px_28px_-8px_rgba(0,0,0,0.6)] border border-white/10`}
              title="Social"
            >
              <Users className="w-5 h-5 text-cyan-accent" />
              {pendingCount > 0 && (
                <span className="absolute -top-1 -right-1 min-w-[20px] h-5 px-1 rounded-full bg-gradient-to-br from-rose-400 to-rose-500 text-[11px] font-black text-slate-950 flex items-center justify-center border-2 border-slate-950 shadow-[0_0_10px_rgba(251,113,133,0.5)] animate-pulse">
                  {pendingCount}
                </span>
              )}
            </button>
            <SocialDrawer
              isOpen={socialOpen}
              onClose={() => setSocialOpen(false)}
              variant="drawer"
              activePseudo={activeAccount.pseudo}
              activeTag={activeAccount.tag}
              currentRoomId={match.roomId}
            />
            {notificationProps && <NotificationStack inGame={true} {...notificationProps} />}
          </>
        )}
        <ConnectionBadge />
      </div>
    </GameContainer>
  );
}
