"use client";
import { AnimatePresence, motion } from 'framer-motion';
import { useMemo, useState } from 'react';
import { Hexagon, Zap, Settings } from 'lucide-react';
import RangeSlider from '@/components/ui/RangeSlider';
import SetupPanel from '@/components/setup/SetupPanel';
import { themeFor } from '@/utils/theme';
import type {
    HexOrientChoice,
    HexPreset,
    HexSettings,
    HexSymmetry,
    InfiniteOptions,
    PlayMode,
} from '@/utils/types';

export interface HexcellsConfig {
    mode: PlayMode;
    preset: HexPreset;
    settings: HexSettings;
    infiniteOptions: InfiniteOptions;
}

export const DEFAULT_HEX_SETTINGS: HexSettings = {
    cols: 15,
    rows: 12,
    mineDensity: 0.22,
    holeDensity: 0.20,
    orientation: 'random',
    symmetry: 'none',
    showLineHints: true,
    showConsecutive: true,
    mistakesAllowed: 3,
    hintsCount: 3,
    noGuess: true,
    distantIndices: true,
    givenRatio: 0.08,
    distantRatio: 0.35,
};

export const HEX_PRESETS: Record<'easy' | 'medium' | 'hard', Partial<HexSettings>> = {
    easy: { cols: 11, rows: 9, mineDensity: 0.18, mistakesAllowed: 5, hintsCount: 5 },
    medium: { cols: 15, rows: 12, mineDensity: 0.22, mistakesAllowed: 3, hintsCount: 3 },
    hard: { cols: 19, rows: 16, mineDensity: 0.27, mistakesAllowed: 1, hintsCount: 2 },
};

export const DEFAULT_HEXCELLS_CONFIG: HexcellsConfig = {
    mode: 'classic',
    preset: 'medium',
    settings: DEFAULT_HEX_SETTINGS,
    infiniteOptions: {
        restoreTool: true,
        restoreHeart: false,
        heartEvery: 3,
    },
};

export const HEX_SETUP_KEY = 'deminor_hex_setup';

const PRESETS: { key: HexPreset; label: string }[] = [
    { key: 'easy', label: 'Facile' },
    { key: 'medium', label: 'Moyen' },
    { key: 'hard', label: 'Difficile' },
    { key: 'custom', label: 'Personnalisé' },
];

const ORIENTATIONS: { key: HexOrientChoice; label: string }[] = [
    { key: 'pointy', label: 'Pointu' },
    { key: 'flat', label: 'Plat' },
    { key: 'random', label: 'Aléat.' },
];

const SYMMETRIES: { key: HexSymmetry; label: string }[] = [
    { key: 'none', label: 'Aucune' },
    { key: 'horizontal', label: 'Horiz.' },
    { key: 'radial', label: 'Radiale' },
];

const MISTAKES: number[] = [0, 1, 3, 5, -1];
const HEART_STEPS: InfiniteOptions['heartEvery'][] = [3, 4, 5];

interface HexcellsSetupProps {
    initialConfig: HexcellsConfig;
    onCancel: () => void;
    onStartGame: (config: HexcellsConfig) => void;
    onModeChange?: (mode: PlayMode) => void;
}

function Toggle({ on, onClick, label }: { on: boolean; onClick: () => void; label: string }) {
    return (
        <button
            type="button"
            role="switch"
            aria-checked={on}
            aria-label={label}
            onClick={onClick}
            className={`relative w-12 h-7 rounded-full transition-all border shrink-0 ${on ? 'border-white/20' : 'bg-white/10 border-white/15'}`}
            style={on ? {
                background: 'linear-gradient(90deg, var(--accent), var(--accent-soft))',
                boxShadow: '0 0 12px color-mix(in srgb, var(--accent) 50%, transparent)',
            } : undefined}
        >
            <div className={`absolute top-1 left-1 w-5 h-5 rounded-full bg-white transition-transform shadow-md ${on ? 'translate-x-5' : 'translate-x-0'}`} />
        </button>
    );
}

const pct = (v: number) => `${Math.round(v * 100)}%`;

export default function HexcellsSetup({ initialConfig, onCancel, onStartGame, onModeChange }: HexcellsSetupProps) {
    const [config, setConfig] = useState<HexcellsConfig>(initialConfig);
    const patchInfinite = (p: Partial<InfiniteOptions>) =>
        setConfig(c => ({ ...c, infiniteOptions: { ...c.infiniteOptions, ...p } }));
    // Any manual setting change switches to the custom preset
    const patchSettings = (p: Partial<HexSettings>) =>
        setConfig(c => ({ ...c, preset: 'custom', settings: { ...c.settings, ...p } }));

    const infinite = config.mode === 'infinite';
    const theme = themeFor('hexcells', config.mode, 'coop');
    const s = config.settings;

    const mines = useMemo(() => {
        const active = s.cols * s.rows * (1 - s.holeDensity);
        return Math.max(1, Math.round(active * s.mineDensity));
    }, [s.cols, s.rows, s.holeDensity, s.mineDensity]);

    const changeMode = (mode: PlayMode) => {
        if (mode === config.mode) return;
        setConfig(c => ({ ...c, mode }));
        onModeChange?.(mode);
        try {
            localStorage.setItem(HEX_SETUP_KEY, JSON.stringify({ mode }));
        } catch { /* storage unavailable */ }
    };

    const choosePreset = (p: HexPreset) => {
        if (p === 'custom') {
            setConfig(c => ({ ...c, preset: 'custom' }));
            return;
        }
        setConfig(c => ({ ...c, preset: p, settings: { ...c.settings, ...HEX_PRESETS[p] } }));
    };

    const modeBtn = (mode: PlayMode, label: string, Icon: typeof Hexagon) => {
        const active = config.mode === mode;
        const amber = mode === 'infinite';
        return (
            <button
                key={mode}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => changeMode(mode)}
                className={`flex-1 flex items-center justify-center gap-2 py-2.5 rounded-xl font-bold text-sm transition-all border ${
                    active
                        ? amber
                            ? 'glass-tint-amber text-white border-amber-300/60 shadow-[0_0_22px_-4px_rgba(251,191,36,0.6)]'
                            : 'glass-tint-mint text-white border-emerald-300/60 shadow-[0_0_22px_-4px_rgba(52,211,153,0.6)]'
                        : 'bg-white/[0.04] text-slate-300 border-white/10 hover:bg-white/[0.08] hover:border-white/20'
                }`}
            >
                <Icon className={`w-4 h-4 ${active ? (amber ? 'text-amber-accent drop-shadow-[0_0_8px_rgba(251,191,36,0.6)]' : 'text-mint-accent drop-shadow-[0_0_8px_rgba(52,211,153,0.6)]') : ''}`} />
                {label}
            </button>
        );
    };

    const optBtn = (active: boolean, onClick: () => void, label: string, key: string | number) => (
        <button
            key={key}
            type="button"
            aria-pressed={active}
            onClick={onClick}
            className={`py-2 rounded-xl font-bold text-xs border transition-all ${
                active
                    ? infinite
                        ? 'bg-amber-400/25 text-white border-amber-300/60 shadow-[0_0_14px_rgba(251,191,36,0.4)]'
                        : 'bg-emerald-400/25 text-white border-emerald-300/60 shadow-[0_0_14px_rgba(52,211,153,0.4)]'
                    : 'bg-white/[0.04] text-slate-300 border-white/10 hover:bg-white/[0.08]'
            }`}
        >
            {label}
        </button>
    );

    const toggleRow = (label: string, on: boolean, onClick: () => void) => (
        <div className="flex items-center justify-between py-1 gap-3">
            <span className="text-slate-300/80 text-xs font-semibold uppercase tracking-[0.15em] max-w-[70%]">{label}</span>
            <Toggle on={on} onClick={onClick} label={label} />
        </div>
    );

    const groupLabel = (text: string) => (
        <label className="text-slate-300/70 text-xs font-semibold uppercase tracking-[0.15em]">{text}</label>
    );

    return (
        <SetupPanel
            theme={theme}
            icon={infinite ? <Zap /> : <Hexagon />}
            title="Configurer la partie"
            subtitle="Hexcells"
            onCancel={onCancel}
        >
            {/* Mode */}
            <div role="radiogroup" aria-label="Mode de jeu" className="flex gap-2 p-1 rounded-2xl bg-white/[0.03] border border-white/10">
                {modeBtn('classic', 'Classique', Hexagon)}
                {modeBtn('infinite', 'Infini', Zap)}
            </div>

            {/* Presets */}
            <div className="space-y-3">
                {groupLabel('Difficulté')}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {PRESETS.map(({ key, label }) => {
                        const active = config.preset === key;
                        return (
                            <button
                                key={key}
                                type="button"
                                aria-pressed={active}
                                onClick={() => choosePreset(key)}
                                className={`py-2.5 rounded-xl font-bold transition-all text-xs sm:text-sm border ${
                                    active
                                        ? infinite
                                            ? 'bg-amber-400/25 text-white border-amber-300/60 shadow-[0_0_18px_rgba(251,191,36,0.35)]'
                                            : 'bg-emerald-400/25 text-white border-emerald-300/60 shadow-[0_0_18px_rgba(52,211,153,0.35)]'
                                        : 'bg-white/[0.04] text-slate-300 border-white/10 hover:bg-white/[0.08] hover:border-white/20'
                                }`}
                            >
                                {label}
                            </button>
                        );
                    })}
                </div>
            </div>

            {/* Custom settings */}
            <AnimatePresence initial={false}>
                {config.preset === 'custom' && (
                    <motion.div
                        key="custom-settings"
                        initial={{ opacity: 0, height: 0 }}
                        animate={{ opacity: 1, height: 'auto' }}
                        exit={{ opacity: 0, height: 0 }}
                        className="overflow-hidden"
                    >
                        <div className="space-y-5 glass-soft p-5 rounded-2xl">
                            <div className={`flex items-center gap-2 mb-1 ${infinite ? 'text-amber-accent' : 'text-mint-accent'}`}>
                                <Settings className="w-4 h-4" />
                                <span className="font-bold text-sm uppercase tracking-wider">Personnalisation</span>
                            </div>

                            <RangeSlider label="Colonnes" min={6} max={24} step={1} value={s.cols}
                                onChange={(v) => patchSettings({ cols: Math.round(v) })}
                                formatValue={(v) => Math.round(v).toString()} />
                            <RangeSlider label="Lignes" min={6} max={20} step={1} value={s.rows}
                                onChange={(v) => patchSettings({ rows: Math.round(v) })}
                                formatValue={(v) => Math.round(v).toString()} />
                            <RangeSlider label="Densité de mines" min={0.10} max={0.32} step={0.01} value={s.mineDensity}
                                onChange={(v) => patchSettings({ mineDensity: v })} formatValue={pct} />
                            <RangeSlider label="Densité de trous" min={0} max={0.40} step={0.01} value={s.holeDensity}
                                onChange={(v) => patchSettings({ holeDensity: v })} formatValue={pct} />

                            <div className="space-y-2">
                                {groupLabel('Orientation')}
                                <div className="grid grid-cols-3 gap-2">
                                    {ORIENTATIONS.map(o => optBtn(s.orientation === o.key, () => patchSettings({ orientation: o.key }), o.label, o.key))}
                                </div>
                            </div>

                            <div className="space-y-2">
                                {groupLabel('Symétrie')}
                                <div className="grid grid-cols-3 gap-2">
                                    {SYMMETRIES.map(o => optBtn(s.symmetry === o.key, () => patchSettings({ symmetry: o.key }), o.label, o.key))}
                                </div>
                            </div>

                            <div className="space-y-2">
                                {groupLabel('Erreurs autorisées')}
                                <div className="grid grid-cols-5 gap-2">
                                    {MISTAKES.map(n => optBtn(s.mistakesAllowed === n, () => patchSettings({ mistakesAllowed: n }), n === -1 ? '∞' : String(n), n))}
                                </div>
                            </div>

                            <RangeSlider label="Coups d'aide" min={0} max={9} step={1} value={s.hintsCount}
                                onChange={(v) => patchSettings({ hintsCount: Math.round(v) })}
                                formatValue={(v) => Math.round(v).toString()} />

                            {toggleRow('Indices ligne/col.', s.showLineHints, () => patchSettings({ showLineHints: !s.showLineHints }))}
                            {toggleRow('Marqueurs {n} / -n-', s.showConsecutive, () => patchSettings({ showConsecutive: !s.showConsecutive }))}
                            {toggleRow('No-guess', s.noGuess, () => patchSettings({ noGuess: !s.noGuess }))}
                            {toggleRow('Indices distants', s.distantIndices, () => patchSettings({ distantIndices: !s.distantIndices }))}

                            {s.distantIndices && (
                                <>
                                    <RangeSlider label="Cellules pré-révélées" min={0} max={0.20} step={0.01} value={s.givenRatio}
                                        onChange={(v) => patchSettings({ givenRatio: v })} formatValue={pct} />
                                    <RangeSlider label="Part en rayon-2" min={0} max={1} step={0.05} value={s.distantRatio}
                                        onChange={(v) => patchSettings({ distantRatio: v })} formatValue={pct} />
                                </>
                            )}

                            <div className="text-right text-xs text-slate-400">
                                Estimation : <span className="text-white font-bold">{mines}</span> mines · {s.cols}×{s.rows}
                            </div>
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>

            {/* Infinite options */}
            <AnimatePresence initial={false}>
                {infinite && (
                    <motion.div
                        key="infinite-options"
                        initial={{ opacity: 0, height: 0 }}
                        animate={{ opacity: 1, height: 'auto' }}
                        exit={{ opacity: 0, height: 0 }}
                        className="overflow-hidden"
                    >
                        <div className="glass-soft glass-tint-amber p-4 md:p-5 rounded-2xl space-y-4">
                            <div className="flex items-center gap-2 text-amber-accent">
                                <Zap className="w-4 h-4" />
                                <span className="font-bold text-sm uppercase tracking-wider">Options Infini</span>
                            </div>

                            <div className="flex items-center justify-between gap-3">
                                <div className="min-w-0">
                                    <div className="text-sm font-bold text-white">Restauration aide</div>
                                    <div className="text-xs text-slate-400">+1 aide par plateau terminé, plafonné au max initial</div>
                                </div>
                                <Toggle
                                    on={config.infiniteOptions.restoreTool}
                                    onClick={() => patchInfinite({ restoreTool: !config.infiniteOptions.restoreTool })}
                                    label="Restauration aide"
                                />
                            </div>

                            <div className="flex items-center justify-between gap-3">
                                <div className="min-w-0">
                                    <div className="text-sm font-bold text-white">Restauration cœur</div>
                                    <div className="text-xs text-slate-400">+1 cœur tous les N plateaux terminés, plafonné au max initial</div>
                                </div>
                                <Toggle
                                    on={config.infiniteOptions.restoreHeart}
                                    onClick={() => patchInfinite({ restoreHeart: !config.infiniteOptions.restoreHeart })}
                                    label="Restauration cœur"
                                />
                            </div>

                            {config.infiniteOptions.restoreHeart && (
                                <div className="grid grid-cols-3 gap-2">
                                    {HEART_STEPS.map(n => optBtn(
                                        config.infiniteOptions.heartEvery === n,
                                        () => patchInfinite({ heartEvery: n }),
                                        `tous les ${n} plateaux`,
                                        n,
                                    ))}
                                </div>
                            )}
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>

            <button
                onClick={() => onStartGame(config)}
                className={`w-full py-4 mt-2 rounded-2xl font-bold text-xl transition-all transform hover:scale-[1.02] active:scale-[0.98] glass-sheen ${
                    infinite
                        ? 'bg-linear-to-r from-amber-300 to-yellow-400 text-slate-950 shadow-[0_10px_40px_-10px_rgba(251,191,36,0.6)]'
                        : 'bg-linear-to-r from-emerald-300 to-teal-400 text-slate-950 shadow-[0_10px_40px_-10px_rgba(52,211,153,0.6)]'
                }`}
            >
                LANCER LA PARTIE
            </button>
        </SetupPanel>
    );
}
