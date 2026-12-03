import type { CellMark } from './gestures';
import type { HexBoardView, HexCellView, HexLineSegment } from './types';

const STATES = ['idle', 'playing', 'won', 'lost'] as const;
const OPTIONAL_FIELDS = [
    'lineHints', 'minesLeft', 'livesRemaining', 'initialHints', 'level',
    'score', 'settings', 'mode', 'infiniteOptions', 'startedAt',
] as const satisfies readonly (keyof HexBoardView)[];

const num = (v: unknown, d = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);

export function normalizeHexView(raw: unknown): HexBoardView {
    const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const grid: HexCellView[][] = Array.isArray(r.grid)
        ? r.grid.map((col: unknown) => (Array.isArray(col) ? col as HexCellView[] : []))
        : [];
    const cols = typeof r.cols === 'number' && Number.isFinite(r.cols) && r.cols > 0 ? r.cols : grid.length;
    const rows = typeof r.rows === 'number' && Number.isFinite(r.rows) && r.rows > 0 ? r.rows : (grid[0]?.length ?? 0);

    const view: HexBoardView = {
        orient: r.orient === 'flat' ? 'flat' : 'pointy',
        cols,
        rows,
        grid,
        minesPlaced: Boolean(r.minesPlaced),
        gameState: STATES.find(state => state === r.gameState) ?? 'playing',
        totalMines: num(r.totalMines),
        mistakes: num(r.mistakes),
        hintsLeft: num(r.hintsLeft),
    };
    function copyOptionalField<K extends typeof OPTIONAL_FIELDS[number]>(key: K): void {
        const value = r[key];
        if (value !== undefined) view[key] = value as HexBoardView[K];
    }
    OPTIONAL_FIELDS.forEach(copyOptionalField);
    return view;
}

export const hexMark = (cell: HexCellView): CellMark => (cell.flagged ? 1 : cell.questioned ? 2 : 0);

export function hasValidHexGrid(view: HexBoardView | null | undefined): boolean {
    return !!view && Array.isArray(view.grid) && view.grid.length > 0;
}

const safeSegs = (e: unknown): HexLineSegment[] => (Array.isArray(e) ? (e as HexLineSegment[]) : []);

export function resolveHexLineSegments(view: HexBoardView): HexLineSegment[][] | null {
    const lh = view?.lineHints as unknown;
    if (!lh || typeof lh !== 'object') return null;
    const flat = view.orient === 'flat';
    if (Array.isArray(lh)) {
        const isEntry = (e: unknown): e is { axis?: string; index?: number; segments?: unknown } =>
            !!e && typeof e === 'object' && !Array.isArray(e);
        if (lh.some(isEntry)) {
            const axis = flat ? 'col' : 'row';
            const all = lh.filter(isEntry);
            const compat = all.filter((e) => e.axis === undefined || e.axis === axis);
            const entries = compat.length > 0 ? compat : all;
            const size = Math.max(flat ? num(view.cols) : num(view.rows), 0);
            const out: HexLineSegment[][] = Array.from({ length: size }, () => []);
            entries.forEach((e, i) => {
                const idx = typeof e.index === 'number' && e.index >= 0 ? Math.floor(e.index) : i;
                while (out.length <= idx) out.push([]);
                out[idx] = safeSegs(e.segments);
            });
            return out;
        }
        return lh.map(safeSegs);
    }
    const o = lh as { cols?: unknown; rows?: unknown };
    const picked = flat ? o.cols : o.rows;
    return Array.isArray(picked) ? picked.map(safeSegs) : null;
}
