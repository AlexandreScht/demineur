"use client";
import { useEffect, useRef, useState, useMemo, useCallback } from 'react';
import { useOverviewReserve } from '@/utils/overviewReserve';
import type { HexCellView, HexOrientation, ThemeKey } from '@/utils/types';

interface HexMiniMapProps {
  grid?: HexCellView[][];
  scrollRef: React.RefObject<HTMLDivElement | null>;
  /** Maximum minimap edge in CSS px. */
  maxSize?: number;
  /** Orientation of hexes: pointy or flat */
  orient: HexOrientation;
  /** Theme tint for the viewport frame (default mint). */
  theme?: ThemeKey;
  /** Versus start cell, painted yellow whatever its state. */
  startCell?: { col: number; row: number } | null;
}

interface Viewport {
  sx: number;
  sy: number;
  vw: number;
  vh: number;
  bw: number;
  bh: number;
}

export default function HexMiniMap({ grid, scrollRef, maxSize = 110, orient, theme = 'mint', startCell }: HexMiniMapProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState<Viewport | null>(null);

  const safeGrid = useMemo(() => Array.isArray(grid) ? grid : [], [grid]);
  const cols = safeGrid.length;
  const rows = Array.isArray(safeGrid[0]) ? safeGrid[0].length : 0;

  // Minimap dimensions — proportional to the board, capped by maxSize.
  const { mapW, mapH } = useMemo(() => {
    if (!rows || !cols) return { mapW: 0, mapH: 0 };
    // Approximate board aspect ratio depending on orientation
    let boardAspect: number;
    if (orient === "pointy") {
      const hexW = Math.sqrt(3);
      const bw = hexW * cols + hexW / 2;
      const bh = 1.5 * (rows - 1) + 2;
      boardAspect = bw / bh;
    } else {
      const hexH = Math.sqrt(3);
      const bw = 1.5 * (cols - 1) + 2;
      const bh = hexH * rows + hexH / 2;
      boardAspect = bw / bh;
    }
    let w: number, h: number;
    if (boardAspect >= 1) { w = maxSize; h = maxSize / boardAspect; }
    else { h = maxSize; w = maxSize * boardAspect; }
    return { mapW: Math.round(w), mapH: Math.round(h) };
  }, [rows, cols, maxSize, orient]);

  // Rien à montrer tant que tout le plateau est visible : ni carte, ni place réservée.
  const hidden = !viewport || (viewport.bw <= viewport.vw + 1 && viewport.bh <= viewport.vh + 1);
  useOverviewReserve(mapH && !hidden ? mapH + 8 : 0);

  // Track scroll position.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    const update = () => {
      const bw = el.scrollWidth;
      const bh = el.scrollHeight;
      const vw = el.clientWidth;
      const vh = el.clientHeight;
      setViewport({ sx: el.scrollLeft, sy: el.scrollTop, vw, vh, bw, bh });
    };
    update();

    el.addEventListener('scroll', update, { passive: true });
    const ro = new ResizeObserver(update);
    ro.observe(el);
    // La grille peut changer de taille sans que son cadre (déjà au maximum) ne bouge.
    const content = el.querySelector('.game-board, svg');
    if (content) ro.observe(content);
    window.addEventListener('resize', update);
    return () => {
      el.removeEventListener('scroll', update);
      ro.disconnect();
      window.removeEventListener('resize', update);
    };
  }, [scrollRef, safeGrid]);

  // Paint hex cells onto the canvas.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !rows || !cols || !mapW || !mapH) return;

    const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
    canvas.width = Math.max(1, Math.round(mapW * dpr));
    canvas.height = Math.max(1, Math.round(mapH * dpr));
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, mapW, mapH);

    // Background
    ctx.fillStyle = 'rgba(255, 255, 255, 0.04)';
    ctx.fillRect(0, 0, mapW, mapH);

    const SQRT3 = Math.sqrt(3);

    // Compute hex positions in minimap coordinates
    for (let c = 0; c < cols; c++) {
      const column = safeGrid[c];
      if (!Array.isArray(column)) continue;
      for (let r = 0; r < rows; r++) {
        const cell = column[r];
        if (!cell || !cell.active) continue;

        // Map hex position to minimap coords
        let nx: number, ny: number; // normalised 0-1
        if (orient === "pointy") {
          const hexW = SQRT3;
          const totalW = hexW * cols + hexW / 2;
          const totalH = 1.5 * (rows - 1) + 2;
          const cx = hexW * c + (r % 2 === 1 ? hexW / 2 : 0) + hexW / 2;
          const cy = 1.5 * r + 1;
          nx = cx / totalW;
          ny = cy / totalH;
        } else {
          const hexH = SQRT3;
          const totalW = 1.5 * (cols - 1) + 2;
          const totalH = hexH * rows + hexH / 2;
          const cx = 1.5 * c + 1;
          const cy = hexH * r + (c % 2 === 1 ? hexH / 2 : 0) + hexH / 2;
          nx = cx / totalW;
          ny = cy / totalH;
        }

        // Determine dot size and color
        const dotR = Math.max(1.5, Math.min(mapW / cols, mapH / rows) * 0.35);
        let color: string;
        if (cell.revealed && cell.isMine) {
          color = '#fb7185';
        } else if (cell.revealed) {
          color = 'rgba(56, 189, 248, 0.6)';
        } else if (cell.flagged) {
          color = '#fda4af';
        } else if (cell.questioned) {
          color = '#c4b5fd';
        } else {
          color = 'rgba(100, 116, 139, 0.4)';
        }

        if (startCell && startCell.col === c && startCell.row === r) color = '#fcd34d';

        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(nx * mapW, ny * mapH, dotR, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }, [safeGrid, rows, cols, mapW, mapH, orient, startCell, hidden]);

  // Tap or drag on the minimap to scroll the board.
  const scrollFromPoint = useCallback((clientX: number, clientY: number) => {
    const el = scrollRef.current;
    const wrap = wrapperRef.current;
    if (!el || !wrap || !viewport) return;
    const rect = wrap.getBoundingClientRect();
    const ratioX = (clientX - rect.left) / rect.width;
    const ratioY = (clientY - rect.top) / rect.height;
    const targetX = ratioX * viewport.bw - viewport.vw / 2;
    const targetY = ratioY * viewport.bh - viewport.vh / 2;
    el.scrollTo({
      left: Math.max(0, Math.min(viewport.bw - viewport.vw, targetX)),
      top: Math.max(0, Math.min(viewport.bh - viewport.vh, targetY)),
      behavior: 'auto',
    });
  }, [scrollRef, viewport]);

  const draggingRef = useRef(false);
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    draggingRef.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    scrollFromPoint(e.clientX, e.clientY);
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    scrollFromPoint(e.clientX, e.clientY);
  };
  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    draggingRef.current = false;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const palette = theme === 'coral'
    ? { border: 'rgba(251, 113, 133, 0.95)', glow: 'rgba(251, 113, 133, 0.6)', bg: 'rgba(251, 113, 133, 0.12)' }
    : theme === 'amber'
      ? { border: 'rgba(251, 191, 36, 0.95)', glow: 'rgba(251, 191, 36, 0.6)', bg: 'rgba(251, 191, 36, 0.1)' }
      : { border: 'rgba(52, 211, 153, 0.95)', glow: 'rgba(52, 211, 153, 0.6)', bg: 'rgba(52, 211, 153, 0.1)' };
  const frameBorder = palette.border;
  const frameGlow = palette.glow;
  const frameBg = palette.bg;

  if (!rows || !cols || hidden) return null;

  // Visible viewport rectangle mapped to minimap (clamped inside the map).
  const showViewport = viewport !== null && viewport.bw > 0 && viewport.bh > 0;
  let vbX = 0, vbY = 0, vbW = 0, vbH = 0;
  if (viewport && showViewport) {
    vbW = Math.min(mapW, Math.max(6, (viewport.vw / viewport.bw) * mapW));
    vbH = Math.min(mapH, Math.max(6, (viewport.vh / viewport.bh) * mapH));
    vbX = Math.max(0, Math.min(mapW - vbW, (viewport.sx / viewport.bw) * mapW));
    vbY = Math.max(0, Math.min(mapH - vbH, (viewport.sy / viewport.bh) * mapH));
  }

  return (
    // Bottom left; on phones above the social button, which keeps the corner.
    <div className="overview fixed z-[34] select-none touch-none left-[max(0.75rem,env(safe-area-inset-left))] bottom-[calc(max(1rem,env(safe-area-inset-bottom))+3rem)] md:bottom-[max(1rem,env(safe-area-inset-bottom))]">
      <div
        ref={wrapperRef}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        className="relative rounded-xl overflow-hidden glass-strong"
        style={{
          width: mapW + 8,
          height: mapH + 8,
          padding: 4,
          cursor: 'pointer',
        }}
      >
        <canvas
          ref={canvasRef}
          style={{ width: mapW, height: mapH, display: 'block', borderRadius: 4 }}
        />
        {/* Visible viewport rectangle */}
        {showViewport && (
          <div
            className="absolute pointer-events-none rounded-[3px]"
            style={{
              left: 4 + vbX,
              top: 4 + vbY,
              width: vbW,
              height: vbH,
              border: `1.5px solid ${frameBorder}`,
              boxShadow: `0 0 8px ${frameGlow}, inset 0 0 0 1px rgba(255,255,255,0.25)`,
              background: frameBg,
            }}
          />
        )}
      </div>
    </div>
  );
}
