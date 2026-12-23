"use client";

import { useState, useEffect, useCallback, useMemo, useRef, type CSSProperties } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  ChevronLeft, RotateCcw, Clock, Bomb, Lightbulb, Heart, Sparkles,
  Eye, EyeOff, MousePointer2, Flag as FlagIcon, ArrowLeft,
  Copy, Check, Trophy, Users,
} from "lucide-react";
import { toast } from "sonner";
import { socket } from "@/utils/socket";
import { requireOnline } from "@/utils/online";
import type { HexChannel } from "@/engine/hexSyncClient";
import { roomPresence } from "@/utils/roomPresence";
import { themeFor, THEME_META } from "@/utils/theme";
import GameContainer from "@/components/GameContainer";
import HexMiniMap from "@/components/HexMiniMap";
import SocialDrawer from "@/components/SocialDrawer";
import ConnectionBadge from "@/components/ConnectionBadge";
import NotificationStack, { type NotificationStackProps } from "@/components/NotificationStack";
import { useSessionStore } from "@/store/session";
import { hexMark, normalizeHexView, resolveHexLineSegments } from "@/utils/hexView";
import { applyHexDelta, checkRev, revOf, shouldApplyInit, type HexDelta } from "@/utils/deltas";
import { cellKey, hexCanReveal, hexCellState, hexMarkTarget, overlayHexGrid } from "@/utils/cellRules";
import { emitWithAck, MARK_ACK_MS, REVEAL_ACK_MS } from "@/utils/ackEmit";
import { useCellFlow } from "@/utils/useCellFlow";
import { closedCellGesture, parseCellKey, type CellGesture, type CellMark } from "@/utils/gestures";
import { useCellGestures } from "@/utils/useCellGestures";
import CellMarkMenu from "@/components/CellMarkMenu";
import type {
  Account, HexBoardView, HexCellView, HexInitData, HexLevelCompleteData,
  HexOrientation, HexSettings, PlayMode,
} from "@/utils/types";

export interface HexGameProps {
  roomId: string;
  initData: HexInitData;
  onBack: () => void;
  activeAccount: Account | null;
  notificationProps?: Omit<NotificationStackProps, "inGame">;
  pendingCount?: number;
  /** La socket, ou le canal d'une partie tenue en local (engine/hexSyncClient.ts). */
  channel?: HexChannel;
}

type PartnerCursor = { x: number; y: number; role?: string };

const SQRT3 = Math.sqrt(3);
const NUM_COLORS = ["", "#7dd3fc", "#6ee7b7", "#fda4af", "#c4b5fd", "#fcd34d", "#67e8f9"];
const HEX_SIZE = 40;
const LABEL_H = 42;
const ROW_LW = 40;
const MARGIN = 12;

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

// === Visual: tinted dark fill from a hex number color ===
function tintedFill(n: number): string {
  // Revealed-empty: clearly lighter than the near-black board base (#0c1220) so empty cells read as distinct
  if (n <= 0) return "rgba(30,42,62,0.90)";
  const hex = NUM_COLORS[Math.min(n, 6)];
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  // Mix 16% of the number color into the dark base.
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

function explodedKey(raw: unknown): string {
  if (typeof raw === "string") return raw;
  if (raw && typeof raw === "object") {
    const o = raw as { col?: number; row?: number };
    if (typeof o.col === "number" && typeof o.row === "number") return `${o.col},${o.row}`;
  }
  return "__any__";
}

const fmt = (s: number) =>
  `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;

interface RoomScoped { roomId?: string }
interface HexUpdateData extends RoomScoped {
  rev?: number;
  view?: HexBoardView;
  exploded?: unknown;
  mistakes?: number;
  hintsLeft?: number;
  gameState?: HexBoardView["gameState"];
}
interface HexHintResultData extends RoomScoped {
  col?: number; row?: number; action?: string; hintsLeft?: number; none?: boolean;
}
interface HexEndData extends RoomScoped { view?: HexBoardView; mistakes?: number; rev?: number }
interface HexCursorData extends RoomScoped { id: string; x?: number; y?: number; role?: string }

export default function HexGame({
  roomId, initData, onBack, activeAccount, notificationProps, pendingCount = 0, channel = socket,
}: HexGameProps) {
  const [mode, setMode] = useState<PlayMode>(initData.mode);
  const [settings, setSettings] = useState<HexSettings>(initData.settings);
  const [view, setView] = useState<HexBoardView>(() => normalizeHexView(initData.view));
  const [myRole, setMyRole] = useState<"P1" | "P2">(initData.role ?? "P1");
  const [level, setLevel] = useState<number>(initData.level ?? initData.view?.level ?? 1);
  const [score, setScore] = useState<number>(initData.score ?? initData.view?.score ?? 0);
  const [exploded, setExploded] = useState<string | null>(null);
  const [isExploding, setIsExploding] = useState(false);
  const [shakeKey, setShakeKey] = useState(0);
  const [hintHighlight, setHintHighlight] = useState<string | null>(null);
  const [partnerCursors, setPartnerCursors] = useState<Record<string, PartnerCursor>>({});
  const [showEndModal, setShowEndModal] = useState(true);
  const [copied, setCopied] = useState(false);
  const [socialOpen, setSocialOpen] = useState(false);
  const [mobileFlagMode, setMobileFlagMode] = useState(false);
  const [boardEpoch, setBoardEpoch] = useState(0); // bumped on each new board (drops touch gestures)
  const [time, setTime] = useState(0);

  const showMinimap = useSessionStore((s) => s.showMinimap);
  const toggleMinimap = useSessionStore((s) => s.toggleMinimap);

  const highlightTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const explodingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const explodedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastCursorEmit = useRef(0);
  const firstInit = useRef(true);
  // Deltas : révision de la dernière vue complète / du dernier delta appliqué, et date de la dernière demande de resynchronisation.
  const revRef = useRef<number | null>(revOf(initData));
  const appliedInitRef = useRef<HexInitData>(initData);
  const resyncAtRef = useRef(0);
  const boardRef = useRef<HTMLDivElement>(null);

  const isInfinite = mode === "infinite";
  const gameTheme = themeFor("hexcells", isInfinite ? "infinite" : "classic", "coop");
  const themeMeta = THEME_META[gameTheme];

  const orient: HexOrientation = view.orient;
  const serverGrid = view.grid;
  const gameState = view.gameState;
  const mistakes = view.mistakes ?? 0;
  const hintsLeft = view.hintsLeft ?? 0;

  // Actions in flight (utils/cellFlow.ts): a revealed cell looks pressed until the server answers, a mark shows at
  // once and is rolled back if the server refuses it. The server's view stays the truth.
  const { flow, marks } = useCellFlow({
    cellState: key => hexCellState(serverGrid, key),
    root: boardRef,
    view: serverGrid,
    resetKey: `${roomId}|${boardEpoch}`,
    canSend: () => channel.connected,
  });
  const grid = useMemo(() => overlayHexGrid(serverGrid, marks), [serverGrid, marks]);

  // Apply a fresh init payload (prop change or hex:init_game event).
  const applyInit = useCallback((d: HexInitData) => {
    if (!shouldApplyInit(appliedInitRef.current, revRef.current, d)) return;
    appliedInitRef.current = d;
    revRef.current = revOf(d);
    resyncAtRef.current = 0;
    setBoardEpoch(n => n + 1);
    setView(prev => d.view ? normalizeHexView(d.view) : prev);
    setSettings(d.settings);
    setMode(d.mode);
    setLevel(d.level ?? d.view?.level ?? 1);
    setScore(d.score ?? d.view?.score ?? 0);
    setMyRole(d.role ?? "P1");
    setExploded(null);
    setHintHighlight(null);
    setShowEndModal(true);
    setTime(0);
  }, []);

  useEffect(() => {
    if (firstInit.current) { firstInit.current = false; return; }
    applyInit(initData);
  }, [initData, applyInit]);

  const flashExplosion = useCallback((key: string | null, duration = 500) => {
    setIsExploding(true);
    setShakeKey(k => k + 1);
    if (explodingTimer.current) clearTimeout(explodingTimer.current);
    explodingTimer.current = setTimeout(() => setIsExploding(false), duration);
    if (key) {
      setExploded(key);
      if (explodedTimer.current) clearTimeout(explodedTimer.current);
      explodedTimer.current = setTimeout(() => setExploded(null), 600);
    }
  }, []);

  const flashHint = useCallback((key: string) => {
    setHintHighlight(key);
    if (highlightTimer.current) clearTimeout(highlightTimer.current);
    highlightTimer.current = setTimeout(() => setHintHighlight(null), 1400);
  }, []);

  // Socket events
  useEffect(() => {
    const mine = (d?: RoomScoped) => !d?.roomId || d.roomId === roomId;

    const onInit = (d: HexInitData) => { if (mine(d)) applyInit(d); };

    // Trou de révision : on redemande la vue complète (au plus une demande par 2 s).
    const requestResync = () => {
      const now = Date.now();
      if (now - resyncAtRef.current < 2000) return;
      resyncAtRef.current = now;
      channel.emit("hex:resync", { roomId });
    };

    const onDelta = (d: HexDelta) => {
      if (!mine(d)) return;
      const check = checkRev(revRef.current, d.rev);
      if (check === "stale") return;
      if (check === "gap") { requestResync(); return; }
      revRef.current = d.rev;
      setView(prev => {
        const next = applyHexDelta(prev, d);
        if (next) return next;
        // Idempotent (limité à une demande par 2 s) : l'updater peut être rejoué.
        setTimeout(requestResync, 0);
        return prev;
      });
      if (d.exploded) flashExplosion(explodedKey(true));
    };

    const onUpdate = (d: HexUpdateData) => {
      if (!mine(d)) return;
      revRef.current = revOf(d);
      resyncAtRef.current = 0;
      setView(prev => {
        const next: HexBoardView = { ...(d.view ? normalizeHexView(d.view) : prev) };
        if (d.mistakes !== undefined) next.mistakes = d.mistakes;
        if (d.hintsLeft !== undefined) next.hintsLeft = d.hintsLeft;
        if (d.gameState !== undefined) next.gameState = d.gameState;
        return next;
      });
      if (d.exploded) flashExplosion(explodedKey(d.exploded));
    };

    const onHintResult = (d: HexHintResultData) => {
      if (!mine(d)) return;
      if (d.hintsLeft !== undefined) {
        const left = d.hintsLeft;
        setView(prev => ({ ...prev, hintsLeft: left }));
      }
      if (d.none) flashHint("__none__");
      else if (d.col !== undefined && d.row !== undefined) flashHint(`${d.col},${d.row}`);
    };

    const onLevelComplete = (d: HexLevelCompleteData) => {
      if (!mine(d)) return;
      revRef.current = revOf(d);
      setBoardEpoch(n => n + 1);
      setLevel(d.level);
      setScore(d.score);
      setView(prev => d.view ? normalizeHexView(d.view) : prev);
      setExploded(null);
      setHintHighlight(null);
      const gains: string[] = [`Niveau ${d.level} atteint`];
      if (d.rewards?.heart) gains.push("+1 ♥");
      if (d.rewards?.hint) gains.push("+1 aide");
      toast.success(gains.join(" · "));
    };

    const onGameOver = (d: HexEndData) => {
      if (!mine(d)) return;
      revRef.current = revOf(d);
      setView(prev => ({
        ...(d.view ? normalizeHexView(d.view) : prev),
        gameState: "lost",
        ...(d.mistakes !== undefined ? { mistakes: d.mistakes } : {}),
      }));
      setShowEndModal(true);
      flashExplosion(null);
    };

    const onGameWin = (d: HexEndData) => {
      if (!mine(d)) return;
      revRef.current = revOf(d);
      setView(prev => ({
        ...(d.view ? normalizeHexView(d.view) : prev),
        gameState: "won",
        ...(d.mistakes !== undefined ? { mistakes: d.mistakes } : {}),
      }));
      setShowEndModal(true);
    };

    const onPartnerCursor = (d: HexCursorData) => {
      if (!mine(d)) return;
      const { x, y } = d;
      if (typeof x !== "number" || typeof y !== "number") return;
      setPartnerCursors(prev => ({ ...prev, [d.id]: { x, y, role: d.role } }));
    };

    const onPartnerLeave = (d: { id: string } & RoomScoped) => {
      if (!mine(d)) return;
      setPartnerCursors(prev => {
        if (!(d.id in prev)) return prev;
        const next = { ...prev };
        delete next[d.id];
        return next;
      });
    };

    channel.on("hex:init_game", onInit);
    channel.on("hex:update", onUpdate);
    channel.on("hex:delta", onDelta);
    channel.on("hex:hint_result", onHintResult);
    channel.on("hex:level_complete", onLevelComplete);
    channel.on("hex:game_over", onGameOver);
    channel.on("hex:game_win", onGameWin);
    channel.on("hex:partner_cursor", onPartnerCursor);
    channel.on("hex:partner_leave", onPartnerLeave);
    return () => {
      channel.off("hex:init_game", onInit);
      channel.off("hex:update", onUpdate);
      channel.off("hex:delta", onDelta);
      channel.off("hex:hint_result", onHintResult);
      channel.off("hex:level_complete", onLevelComplete);
      channel.off("hex:game_over", onGameOver);
      channel.off("hex:game_win", onGameWin);
      channel.off("hex:partner_cursor", onPartnerCursor);
      channel.off("hex:partner_leave", onPartnerLeave);
    };
  }, [channel, roomId, applyInit, flashExplosion, flashHint]);

  // Clear timers on unmount
  useEffect(() => () => {
    for (const t of [highlightTimer, explodingTimer, explodedTimer, copiedTimer]) {
      if (t.current) clearTimeout(t.current);
    }
  }, []);

  // Local chrono: ticks while the game is running.
  useEffect(() => {
    if (gameState !== "playing") return;
    const id = setInterval(() => setTime(t => t + 1), 1000);
    return () => clearInterval(id);
  }, [gameState]);

  // === Actions ===
  // Nothing is sent for a cell the server would ignore (open, flagged or "?", finished game) or that is still
  // waiting for its answer. A reveal is never anticipated: the cell only looks pressed.
  const reveal = useCallback((col: number, row: number) => {
    if (!hexCanReveal(grid[col]?.[row], gameState)) return;
    flow.press(cellKey(col, row), () => emitWithAck(channel, "hex:reveal", { roomId, col, row }, REVEAL_ACK_MS));
  }, [channel, grid, gameState, roomId, flow]);

  // The cycle (none, flag, "?") runs on the displayed mark and leaves explicit; an automatic flag cannot be taken off.
  const flag = useCallback((col: number, row: number, mark?: CellMark) => {
    const target = hexMarkTarget(grid[col]?.[row], gameState, mark);
    if (target === null) return;
    flow.mark(cellKey(col, row), target, () => emitWithAck(channel, "hex:flag", { roomId, col, row, mark: target }, MARK_ACK_MS));
  }, [channel, grid, gameState, roomId, flow]);

  const useHint = useCallback(() => {
    if (gameState !== "playing" || hintsLeft <= 0 || !requireOnline(channel)) return;
    channel.emit("hex:hint", { roomId });
  }, [channel, gameState, hintsLeft, roomId]);

  const handleMouseMove = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    // Seul dans la salle : personne ne peut recevoir le curseur (le serveur annonce room_presence).
    if (!roomPresence.hasPeers(roomId)) return;
    const now = Date.now();
    if (now - lastCursorEmit.current < 35) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const x = ((e.clientX - rect.left) / rect.width) * 100;
    const y = ((e.clientY - rect.top) / rect.height) * 100;
    channel.emit("hex:cursor_move", { roomId, x, y, role: myRole });
    lastCursorEmit.current = now;
  }, [channel, roomId, myRole]);

  const leaveBoard = useCallback(() => {
    if (!roomPresence.hasPeers(roomId)) return;
    channel.emit("hex:cursor_leave", { roomId });
  }, [channel, roomId]);

  const restart = useCallback(() => {
    if (!requireOnline(channel)) return;
    channel.emit("hex:restart", { roomId });
  }, [channel, roomId]);

  const handleBack = useCallback(() => {
    channel.emit("hex:leave_room", { roomId });
    onBack();
  }, [channel, roomId, onBack]);

  const copyRoom = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(roomId);
      setCopied(true);
      toast.success("Code de salle copié");
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
      copiedTimer.current = setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error("Copie impossible");
    }
  }, [roomId]);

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

  const minesPlaced = view.minesPlaced;
  const lineSegments = settings.showLineHints ? resolveHexLineSegments(view) : null;
  const colSegments = orient === "flat" ? lineSegments : null;
  const rowSegments = orient === "pointy" ? lineSegments : null;

  const flagsCount = grid.reduce(
    (acc, column) => acc + (Array.isArray(column)
      ? column.reduce((a, c) => a + (c && c.active && c.flagged && !c.revealed ? 1 : 0), 0)
      : 0), 0,
  );
  const totalMines = Number.isFinite(view.totalMines) ? view.totalMines : 0;
  const minesLeft = totalMines - flagsCount;

  const infiniteMistakes = settings.mistakesAllowed < 0;
  const livesRemaining = infiniteMistakes ? -1 : Math.max(0, settings.mistakesAllowed - mistakes + 1);
  const finished = gameState === "won" || gameState === "lost";

  // Touch and pen gestures (the mouse keeps the click / contextmenu handlers of the cells).
  const gestureFor = (key: string): CellGesture | null => {
    const [col, row] = parseCellKey(key);
    const cell = grid[col]?.[row];
    if (!cell || !cell.active) return null;
    const leftClick = () => reveal(col, row);
    if (cell.revealed) return { tap: leftClick };
    const rightClick = () => flag(col, row);
    // Nothing can be marked before the first reveal: a tap acts at once.
    if (gameState === "idle") return { tap: mobileFlagMode ? rightClick : leftClick };
    return closedCellGesture({
      leftClick, rightClick, flagMode: mobileFlagMode,
      mark: { current: hexMark(cell), set: mark => flag(col, row, mark) },
    });
  };
  const gestures = useCellGestures({ cell: gestureFor, disabled: finished, resetKey: boardEpoch });

  const heartsEl = infiniteMistakes ? (
    <span className="flex items-center gap-1 text-rose-300 font-black text-sm">
      <Heart className="w-3.5 h-3.5 text-rose-400 fill-rose-400/40" />∞
    </span>
  ) : (
    <>
      {Array.from({ length: settings.mistakesAllowed + 1 }, (_, i) => (
        <Heart
          key={i}
          className={`w-3.5 h-3.5 ${i < livesRemaining ? "text-rose-400 fill-rose-400/40" : "text-slate-700"}`}
        />
      ))}
    </>
  );

  // Partie locale pas encore connue du serveur : aucun code à partager.
  const roomCodeBtn = roomId && (
    <button
      onClick={copyRoom}
      title="Copier le code de la salle"
      className="flex items-center gap-1.5 glass px-2.5 py-1 rounded-lg text-xs font-mono font-bold text-slate-300 hover:text-white transition-colors"
    >
      <span className="tracking-widest">{roomId}</span>
      {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5 text-slate-400" />}
    </button>
  );

  return (
    <GameContainer isExploding={isExploding} theme={gameTheme}>
      <div className="game-stage flex flex-col items-center w-full p-2 overflow-clip">
        {/* HUD — sticky, floats above the board */}
        <div className="hud-stack w-full max-w-6xl mb-2 sticky top-0 z-30">
          {/* Desktop HUD — capsule style */}
          <div className={`hidden md:flex hud-capsule hud-border-shimmer ${themeMeta.tintClass} rounded-2xl px-4 py-3 items-center justify-between relative overflow-hidden`}>
            <button
              onClick={handleBack}
              className="flex items-center gap-1.5 text-slate-400 hover:text-white transition-colors text-sm font-semibold"
            >
              <ChevronLeft className="w-4 h-4" />
              Menu
            </button>
            <div className="flex flex-col items-center">
              <span className="text-[11px] text-slate-500 uppercase tracking-[0.18em] font-bold leading-none mb-0.5">Mode</span>
              <span className="flex items-center gap-2">
                <span className={`text-sm font-black tracking-widest ${themeMeta.textClass}`}>
                  {isInfinite ? "HEXCELLS · INFINI" : "HEXCELLS"}
                </span>
                {isInfinite && (
                  <span className="flex items-center gap-1 glass-tint-amber px-2 py-0.5 rounded-md text-[11px] font-bold text-amber-200">
                    <Trophy className="w-3 h-3 text-amber-300" />
                    Niv. {level}
                  </span>
                )}
              </span>
            </div>
            <div className="flex items-center gap-2 text-sm font-mono">
              {roomCodeBtn}
              <span className="flex items-center gap-1.5 glass-tint-coral px-2.5 py-1 rounded-lg">
                <Bomb className="w-3.5 h-3.5 text-rose-400" />
                <span className="text-rose-300 font-bold">{minesLeft}</span>
              </span>
              <span className="flex items-center gap-1.5 glass-tint-cyan px-2.5 py-1 rounded-lg">
                <Clock className="w-3.5 h-3.5 text-cyan-400" />
                <span className="text-cyan-300 font-bold">{fmt(time)}</span>
              </span>
              <span className="flex items-center gap-1 glass px-2.5 py-1 rounded-lg">{heartsEl}</span>
            </div>
          </div>

          {/* Mobile HUD — compact bar */}
          <div className="hex-hud flex md:hidden flex-wrap justify-between items-center gap-1 py-1">
            <div className="flex items-stretch bg-slate-900/55 backdrop-blur-md rounded-2xl border border-slate-600/40 h-11 shadow-md shadow-black/40 overflow-hidden min-w-0">
              <button
                onClick={handleBack}
                aria-label="Retour au menu"
                className="flex items-center justify-center gap-1 px-2.5 text-slate-400 hover:text-slate-100 hover:bg-slate-800 border-r border-slate-700/50 transition-colors"
              >
                <ArrowLeft className="w-4 h-4" />
              </button>
              <div className="flex items-center gap-1.5 px-2.5 border-r border-slate-700/50">
                <Bomb className="w-3.5 h-3.5 text-rose-400" />
                <span className="font-mono font-bold text-xs tabular-nums text-white">{minesLeft}</span>
              </div>
              <div className="flex items-center gap-1.5 px-2.5">
                <Clock className="w-3.5 h-3.5 text-cyan-400" />
                <span className="font-mono font-bold text-xs tabular-nums text-cyan-300">{fmt(time)}</span>
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {isInfinite && (
                <span className="flex items-center gap-1 bg-slate-900/55 backdrop-blur-md rounded-2xl border border-slate-600/40 h-11 px-2 shadow-md shadow-black/40 text-[11px] font-bold text-amber-200">
                  <Trophy className="w-3.5 h-3.5 text-amber-300" />
                  {level}
                </span>
              )}
              {roomId && (
                <button
                  onClick={copyRoom}
                  title="Copier le code de la salle"
                  className="flex items-center gap-1 bg-slate-900/55 backdrop-blur-md rounded-2xl border border-slate-600/40 h-11 px-2.5 shadow-md shadow-black/40 text-[11px] font-mono font-bold text-slate-300"
                >
                  {roomId}
                  {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5 text-slate-400" />}
                </button>
              )}
              <div className="flex items-center gap-1 bg-slate-900/55 backdrop-blur-md rounded-2xl border border-slate-600/40 h-11 px-2.5 shadow-md shadow-black/40">
                {/* Au-delà de 3 cœurs : compteur, pour que le HUD tienne sur une ligne. */}
                {!infiniteMistakes && settings.mistakesAllowed > 2 ? (
                  <span className="flex items-center gap-1 text-rose-300 font-mono font-bold text-xs tabular-nums">
                    <Heart className="w-3.5 h-3.5 text-rose-400 fill-rose-400/40" />{livesRemaining}
                  </span>
                ) : heartsEl}
              </div>
            </div>
          </div>
        </div>

        {/* In-game tools row */}
        <div className="flex items-center gap-2 md:gap-3 mb-2 flex-wrap justify-center">
          {/* Mobile : titre du mode dans la rangée d'outils */}
          <span className={`md:hidden text-xs font-black tracking-widest ${themeMeta.textClass}`}>
            {isInfinite ? "INFINI" : "HEXCELLS"}
          </span>
          {(settings.hintsCount > 0 || hintsLeft > 0) && (
            <button
              onClick={useHint}
              disabled={hintsLeft <= 0 || gameState !== "playing"}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold transition-all glass-sheen ${
                hintsLeft <= 0 || gameState !== "playing"
                  ? "glass text-slate-600 cursor-not-allowed"
                  : "glass-tint-amber text-amber-200 hover:brightness-110 shadow-[0_0_16px_-5px_rgba(252,211,77,0.5)]"
              }`}
              title="Révèle ou marque une cellule logiquement déductible"
            >
              <Lightbulb className="w-3.5 h-3.5" />
              Aide · {hintsLeft}
            </button>
          )}
          {/* New game — in the tools row so it never sits under the minimap or the bottom controls */}
          <button
            onClick={restart}
            className="glass glass-sheen px-3 py-1.5 rounded-xl flex items-center gap-1.5 text-slate-300 hover:text-white text-xs font-bold transition-all"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Nouvelle partie
          </button>
          {isInfinite && (
            <span className="hidden md:flex items-center gap-1.5 glass px-3 py-1.5 rounded-xl text-xs font-mono text-slate-300">
              Score <span className="font-bold text-amber-200">{score}</span>
            </span>
          )}
          {hintHighlight === "__none__" && (
            <motion.span
              initial={{ opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              className="text-[11px] text-amber-300 font-mono"
            >
              Aucune déduction logique trouvée — explorez davantage.
            </motion.span>
          )}
        </div>

        {/* Legend — above the board */}
        <div
          className="hex-legend hidden md:flex flex-wrap items-center justify-center gap-x-6 gap-y-2 mb-2 text-sm text-slate-400 w-full"
          style={{ maxWidth: `min(95vw, ${Math.max(svgW + 24, 480)}px)` }}
        >
          <span className="flex items-center gap-2">
            <span className="inline-block w-3 h-3 rounded-sm bg-rose-400/70 shrink-0" />
            <span>{orient === "pointy" ? "Mines par ligne" : "Mines par colonne"}</span>
          </span>
          {settings.showConsecutive && (
            <>
              <span className="flex items-center gap-1.5">
                <span className="font-mono font-bold text-slate-200">{"{n}"}</span>
                <span>mines consécutives</span>
              </span>
              <span className="flex items-center gap-1.5">
                <span className="font-mono font-bold text-slate-200">-n-</span>
                <span>mines séparées</span>
              </span>
            </>
          )}
          {settings.distantIndices && (
            <span className="flex items-center gap-2">
              <span className="inline-block w-4 h-4 rounded-full border-2 border-violet-300/70 border-dashed shrink-0" />
              <span className="font-mono font-bold text-violet-300">(n)</span>
              <span>mines dans un rayon de 2</span>
            </span>
          )}
          <span className="flex items-center gap-2 text-slate-500">
            <span>Clic gauche / tap · révéler</span>
            <span className="text-slate-700">·</span>
            <span>Clic droit / double tap · drapeau puis ?</span>
            <span className="text-slate-700">·</span>
            <span>Appui long · menu</span>
          </span>
        </div>

        {/* Hex grid — container width scales with SVG natural width up to ~95vw */}
        <style>{`
          .hex-board-bg {
            background: linear-gradient(
              135deg,
              #1a1238 0%,
              #0e1828 35%,
              #0c1220 55%,
              #0d1c30 75%,
              #101428 100%
            );
          }
          @keyframes hex-board-shake {
            0%   { transform: translateX(0); }
            12%  { transform: translateX(-7px) rotate(-0.6deg); }
            25%  { transform: translateX(6px)  rotate(0.5deg); }
            37%  { transform: translateX(-5px) rotate(-0.4deg); }
            50%  { transform: translateX(4px)  rotate(0.3deg); }
            62%  { transform: translateX(-3px); }
            75%  { transform: translateX(2px); }
            87%  { transform: translateX(-1px); }
            100% { transform: translateX(0); }
          }
          .hex-board-shake {
            animation: hex-board-shake 0.5s ease-in-out;
          }
        `}</style>
        <motion.div
          key={shakeKey}
          className={`board-slot hex-slot float-slot ${shakeKey > 0 ? "hex-board-shake" : ""}`}
          style={{ maxWidth: `min(99vw, ${Math.max(svgW + 24, 480)}px)`, width: "100%" }}
        >
          {/* Gradient background (.hex-board-bg, statique), painted on the frame: it stays put while the board scrolls. */}
          <div
            ref={boardRef}
            className="game-board board-scroll hex-board-bg relative overflow-auto rounded-xl md:rounded-2xl border border-white/[0.08] shadow-[0_20px_60px_-15px_rgba(0,0,0,0.7)] w-full max-h-[calc(100dvh-200px)] md:max-h-[calc(100dvh-180px)]"
            style={{ touchAction: "pan-x pan-y" }}
          >
            <div {...gestures.boardProps} className="relative w-max mx-auto p-0.5 md:p-1.5" onMouseMove={handleMouseMove} onMouseLeave={leaveBoard}>
              <svg
                viewBox={`0 0 ${svgW} ${svgH}`}
                preserveAspectRatio="xMidYMid meet"
                className="hex-svg"
                style={{ "--svg-w": svgW, "--svg-h": svgH, height: "auto", display: "block", touchAction: "pan-x pan-y" } as CSSProperties}
                onContextMenu={e => e.preventDefault()}
              >
                <defs>
                  <filter id="hex-glow-red" x="-60%" y="-60%" width="220%" height="220%">
                    <feGaussianBlur stdDeviation="4" result="blur" />
                    <feMerge><feMergeNode in="blur" /><feMergeNode in="SourceGraphic" /></feMerge>
                  </filter>
                  <filter id="hex-glow-amber" x="-60%" y="-60%" width="220%" height="220%">
                    <feGaussianBlur stdDeviation="3" result="blur" />
                    <feMerge><feMergeNode in="blur" /><feMergeNode in="SourceGraphic" /></feMerge>
                  </filter>
                </defs>

                {/* Column hints (flat-top) */}
                {colSegments && colSegments.map((segs, col) =>
                  segs.map((seg, sIdx) => {
                    const display = minesPlaced ? formatLineHint(seg.mineCount, seg.consecutive, settings.showConsecutive) : "·";
                    const fill = !minesPlaced
                      ? "#334155"
                      : seg.mineCount === 0 ? "#cbd5e1" : "#fda4af";
                    const fontSize = display.length >= 4 ? 14 : display.length >= 3 ? 17 : 20;
                    let hx: number, hy: number;
                    if (seg.startIdx === 0) {
                      [hx] = hexPos(orient, col, 0, HEX_SIZE, ox, oy);
                      hy = MARGIN + LABEL_H / 2;
                    } else {
                      [hx, hy] = hexPos(orient, col, seg.startIdx - 1, HEX_SIZE, ox, oy);
                    }
                    return (
                      <text
                        key={`ch${col}-${sIdx}`}
                        x={hx} y={hy}
                        textAnchor="middle" dominantBaseline="central"
                        fontSize={fontSize} fontWeight="700" fontFamily="monospace"
                        fill={fill}
                      >
                        {display}
                      </text>
                    );
                  })
                )}

                {/* Row hints (pointy-top) */}
                {rowSegments && rowSegments.map((segs, row) =>
                  segs.map((seg, sIdx) => {
                    const display = minesPlaced ? formatLineHint(seg.mineCount, seg.consecutive, settings.showConsecutive) : "·";
                    const fill = !minesPlaced
                      ? "#334155"
                      : seg.mineCount === 0 ? "#cbd5e1" : "#fda4af";
                    const fontSize = display.length >= 4 ? 14 : display.length >= 3 ? 17 : 20;
                    let hx: number, hy: number;
                    if (seg.startIdx === 0) {
                      [, hy] = hexPos(orient, 0, row, HEX_SIZE, ox, oy);
                      hx = MARGIN + ROW_LW / 2;
                    } else {
                      [hx, hy] = hexPos(orient, seg.startIdx - 1, row, HEX_SIZE, ox, oy);
                    }
                    return (
                      <text
                        key={`rh${row}-${sIdx}`}
                        x={hx} y={hy}
                        textAnchor="middle" dominantBaseline="central"
                        fontSize={fontSize} fontWeight="700" fontFamily="monospace"
                        fill={fill}
                      >
                        {display}
                      </text>
                    );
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
                    const isExploded = exploded === key;
                    const isHinted = hintHighlight === key;
                    const isWon = gameState === "won";
                    const numToDisplay = (cell.isDistant ? cell.distantMines : cell.adjacentMines) ?? 0;

                    let fill: string, stroke: string, sw = 1.5;

                    if (cell.revealed && cell.isMine) {
                      fill = isExploded ? "rgba(251,113,133,0.55)" : "rgba(127,29,29,0.45)";
                      stroke = isExploded ? "#f43f5e" : "#ef4444";
                      sw = isExploded ? 2.5 : 1.5;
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
                    if (isHinted) {
                      stroke = "#fcd34d";
                      sw = 3;
                    }

                    return (
                      <g
                        key={key}
                        filter={isExploded ? "url(#hex-glow-red)" : isHinted ? "url(#hex-glow-amber)" : undefined}
                      >
                        <polygon
                          data-cell={key}
                          points={pts}
                          fill={fill}
                          stroke={stroke}
                          strokeWidth={sw}
                          style={{
                            cursor: cell.revealed ? "default" : "pointer",
                            transition: "fill 0.12s, stroke 0.12s",
                          }}
                          className={!cell.revealed && !cell.flagged && !cell.questioned ? "hover:brightness-[1.5] data-pressed:brightness-[0.7]" : ""}
                          onClick={() => reveal(col, row)}
                          onContextMenu={e => { e.preventDefault(); flag(col, row); }}
                        />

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
                          } else if (numToDisplay <= 1 || !settings.showConsecutive) {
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
              {Object.entries(partnerCursors).map(([id, cur]) => (
                <div
                  key={id}
                  className="absolute pointer-events-none z-50 transition-all duration-75 ease-linear hidden md:flex items-start gap-0.5"
                  style={{ left: `${cur.x}%`, top: `${cur.y}%` }}
                >
                  <MousePointer2
                    className="w-7 h-7 drop-shadow-[0_0_10px_rgba(167,139,250,0.7)] text-violet-300 fill-violet-300/30"
                    strokeWidth={1.5}
                  />
                  {cur.role && (
                    <span className="mt-4 -ml-1 px-1.5 py-0.5 rounded-md bg-violet-950/85 border border-violet-300/50 text-[11px] font-mono font-bold text-violet-200 leading-none shadow-[0_0_8px_rgba(167,139,250,0.5)]">
                      {cur.role}
                    </span>
                  )}
                </div>
              ))}
            </div> {/* /relative p-1 */}
          </div>
        </motion.div>

        {/* Hex minimap — auto-hides when board fits */}
        {grid && !finished && showMinimap && (
          <HexMiniMap grid={grid} scrollRef={boardRef} orient={orient} theme={gameTheme} />
        )}

        {gestures.menu && <CellMarkMenu {...gestures.menu} />}

        {/* Compact result pill — shown when modal is dismissed */}
        <AnimatePresence>
          {finished && !showEndModal && (
            <motion.div
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 6 }}
              className="mt-3 flex items-center gap-3 glass px-4 py-2 rounded-2xl text-sm"
            >
              <span>{gameState === "won" ? "🏆" : "💥"}</span>
              <span className={gameState === "won" ? "text-cyan-accent font-semibold" : "text-coral-accent font-semibold"}>
                {gameState === "won" ? "Puzzle résolu !" : "Mine touchée !"}
              </span>
              <button
                onClick={() => setShowEndModal(true)}
                className="ml-auto text-slate-400 hover:text-slate-200 text-xs underline transition-colors"
              >
                Résultats
              </button>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Win / Loss modal */}
        <AnimatePresence>
          {finished && showEndModal && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="result-overlay fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-6"
            >
              <motion.div
                role="dialog"
                aria-labelledby="HexGame-title-0"
                initial={{ scale: 0.85, opacity: 0, y: 16 }}
                animate={{ scale: 1, opacity: 1, y: 0 }}
                exit={{ scale: 0.85, opacity: 0, y: 16 }}
                transition={{ type: "spring", stiffness: 300, damping: 26 }}
                className="glass-strong rounded-3xl p-8 text-center w-full max-w-sm"
              >
                <div className="text-6xl mb-4">{gameState === "won" ? "🏆" : "💥"}</div>
                <h2 id="HexGame-title-0" className={`text-2xl font-black mb-1.5 ${gameState === "won" ? "text-cyan-accent" : "text-coral-accent"}`}>
                  {gameState === "won" ? "Puzzle résolu !" : "Mine touchée !"}
                </h2>
                <p className="text-slate-400 text-sm mb-1.5">
                  {gameState === "won"
                    ? `Terminé en ${fmt(time)} · ${totalMines} mine${totalMines > 1 ? "s" : ""}`
                    : "Vous avez révélé une mine de trop. Réessayez !"}
                </p>
                {isInfinite && (
                  <p className="text-amber-200 text-xs font-bold mb-1.5 flex items-center justify-center gap-1">
                    <Trophy className="w-3.5 h-3.5" /> Niveau {level} · Score {score}
                  </p>
                )}
                {gameState === "won" && mistakes === 0 && (
                  <p className="text-emerald-400 text-xs font-bold mb-4 flex items-center justify-center gap-1">
                    <Sparkles className="w-3.5 h-3.5" /> Sans faute · Run parfaite
                  </p>
                )}
                {gameState === "won" && mistakes > 0 && (
                  <p className="text-slate-500 text-xs mb-4">{mistakes} faute{mistakes > 1 ? "s" : ""}</p>
                )}
                {gameState === "lost" && <div className="mb-4" />}
                <button
                  onClick={restart}
                  className="w-full py-3 rounded-2xl font-bold glass-sheen border border-white/10 text-white hover:bg-white/10 transition-all flex items-center gap-2 justify-center"
                >
                  <RotateCcw className="w-4 h-4" />
                  Rejouer
                </button>
                <button
                  onClick={() => setShowEndModal(false)}
                  className="w-full mt-2 py-2 rounded-xl text-slate-400 hover:text-slate-200 text-sm transition-colors"
                >
                  Voir le plateau
                </button>
                <button
                  onClick={handleBack}
                  className="w-full py-2 rounded-xl text-slate-500 hover:text-slate-300 text-sm transition-colors"
                >
                  Retour au menu
                </button>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* ── Mobile-only controls: minimap toggle + flag/click toggle ── */}
        {!finished && (
          <div
            className="game-actions hidden max-md:flex pointer-coarse:flex fixed z-[35] items-center gap-2"
            style={{
              right: "max(1rem, env(safe-area-inset-right))",
              bottom: "max(1rem, env(safe-area-inset-bottom))",
            }}
          >
            {/* Minimap show/hide */}
            <button
              onClick={() => toggleMinimap()}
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
            {/* Flag / Reveal toggle */}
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
              // SocialDrawer's Props may not declare currentRoomId yet; spread avoids an excess-prop error.
              {...{ currentRoomId: roomId }}
            />
            {notificationProps && <NotificationStack inGame={true} {...notificationProps} />}
          </>
        )}
        <ConnectionBadge />
      </div>
    </GameContainer>
  );
}
