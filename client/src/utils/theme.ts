import type { GameType, PlayMode, RoomKind, ThemeKey } from './types';

export interface ThemeMeta {
    key: ThemeKey;
    label: string;
    accent: string;
    accentSoft: string;
    tintClass: string;
    textClass: string;
}

export const THEME_META: Record<ThemeKey, ThemeMeta> = {
    cyan: { key: 'cyan', label: 'Cyan', accent: '#38bdf8', accentSoft: '#7dd3fc', tintClass: 'glass-tint-cyan', textClass: 'text-cyan-accent' },
    violet: { key: 'violet', label: 'Violet', accent: '#a78bfa', accentSoft: '#c4b5fd', tintClass: 'glass-tint-violet', textClass: 'text-violet-accent' },
    mint: { key: 'mint', label: 'Menthe', accent: '#34d399', accentSoft: '#6ee7b7', tintClass: 'glass-tint-mint', textClass: 'text-mint-accent' },
    amber: { key: 'amber', label: 'Ambre', accent: '#fbbf24', accentSoft: '#fcd34d', tintClass: 'glass-tint-amber', textClass: 'text-amber-accent' },
    coral: { key: 'coral', label: 'Corail', accent: '#fb7185', accentSoft: '#fda4af', tintClass: 'glass-tint-coral', textClass: 'text-coral-accent' },
};

export function themeFor(
    gameType: GameType,
    playMode: PlayMode | 'hardcore' = 'classic',
    kind: RoomKind = 'coop',
): ThemeKey {
    if (kind === 'versus') return 'coral';
    const hard = playMode === 'infinite' || playMode === 'hardcore';
    if (gameType === 'hexcells') return hard ? 'amber' : 'mint';
    return hard ? 'violet' : 'cyan';
}

export function isInfiniteMode(mode?: string | null): boolean {
    return mode === 'infinite' || mode === 'hardcore';
}
