"use client";
import { AnimatePresence, motion } from 'framer-motion';
import { useMemo, useState } from 'react';
import { Activity, Zap, Settings } from 'lucide-react';
import RangeSlider from '@/components/ui/RangeSlider';
import SetupPanel from '@/components/setup/SetupPanel';
import { themeFor } from '@/utils/theme';
import type { InfiniteOptions, PlayMode } from '@/utils/types';

export interface MinesweeperConfig {
    mode: PlayMode;
    difficulty: string;
    hp: number;
    gridStep: number;
    bombRate: number;
    scanners: number;
    allowLying: boolean;
    lyingChance: number;
    infiniteOptions: InfiniteOptions;
}

export const DEFAULT_MINESWEEPER_CONFIG: MinesweeperConfig = {
    mode: 'classic',
    difficulty: 'medium',
    hp: 3,
    gridStep: 0,
    bombRate: 4.5,
    scanners: 1,
    allowLying: false,
    lyingChance: 12,
    infiniteOptions: {
        restoreTool: true,
        restoreHeart: false,
        heartEvery: 3,
    },
};

export const MS_SETUP_KEY = 'deminor_ms_setup';

// Custom grid dimensions derived from the slider values
export function customDimensions({ gridStep, bombRate }: Pick<MinesweeperConfig, 'gridStep' | 'bombRate'>) {
    const base = 8;
    const rows = base + Math.floor(gridStep / 2) * 3;
    const cols = base + Math.ceil(gridStep / 2) * 3;
    return { rows, cols, mines: Math.floor((rows * cols) / bombRate) };
}

// Socket payload shared by create_room / restart_game (custom fields only when difficulty is custom)
export function roomParams(c: MinesweeperConfig) {
    const custom = c.difficulty === 'custom';
    const { rows, cols, mines } = customDimensions(c);
    return {
        difficulty: c.difficulty,
        hp: c.hp,
        rows: custom ? rows : undefined,
        cols: custom ? cols : undefined,
        mines: custom ? mines : undefined,
        scansAvailable: custom ? c.scanners : undefined,
        allowLying: custom ? c.allowLying : undefined,
        lyingChance: custom ? c.lyingChance : undefined,
    };
}

const DIFFICULTIES: { key: string; label: string }[] = [
    { key: 'easy', label: 'Facile' },
    { key: 'medium', label: 'Moyen' },
    { key: 'hard', label: 'Difficile' },
    { key: 'hardcore', label: 'Extrême' },
    { key: 'custom', label: 'Perso' },
];

const HEART_STEPS: InfiniteOptions['heartEvery'][] = [3, 4, 5];

interface MinesweeperSetupProps {
    initialConfig: MinesweeperConfig;
    onCancel: () => void;
    onStartGame: (config: MinesweeperConfig) => void;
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

export default function MinesweeperSetup({ initialConfig, onCancel, onStartGame, onModeChange }: MinesweeperSetupProps) {
    const [config, setConfig] = useState<MinesweeperConfig>(initialConfig);
    const patch = (p: Partial<MinesweeperConfig>) => setConfig(c => ({ ...c, ...p }));
    const patchInfinite = (p: Partial<InfiniteOptions>) =>
        setConfig(c => ({ ...c, infiniteOptions: { ...c.infiniteOptions, ...p } }));

    const infinite = config.mode === 'infinite';
    const theme = themeFor('minesweeper', config.mode, 'coop');
    const { rows, cols, mines } = useMemo(() => customDimensions(config), [config]);

    const changeMode = (mode: PlayMode) => {
        if (mode === config.mode) return;
        patch({ mode });
        onModeChange?.(mode);
        try {
            localStorage.setItem(MS_SETUP_KEY, JSON.stringify({ mode }));
        } catch { /* storage unavailable */ }
    };

    const modeBtn = (mode: PlayMode, label: string, Icon: typeof Activity) => {
        const active = config.mode === mode;
        const violet = mode === 'infinite';
        return (
            <button
                key={mode}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => changeMode(mode)}
                className={`flex-1 flex items-center justify-center gap-2 py-2.5 rounded-xl font-bold text-sm transition-all border ${
                    active
                        ? violet
                            ? 'glass-tint-violet text-white border-violet-300/60 shadow-[0_0_22px_-4px_rgba(167,139,250,0.6)]'
                            : 'glass-tint-cyan text-white border-cyan-300/60 shadow-[0_0_22px_-4px_rgba(56,189,248,0.6)]'
                        : 'bg-white/[0.04] text-slate-300 border-white/10 hover:bg-white/[0.08] hover:border-white/20'
                }`}
            >
                <Icon className={`w-4 h-4 ${active ? (violet ? 'text-violet-accent drop-shadow-[0_0_8px_rgba(167,139,250,0.6)]' : 'text-cyan-accent drop-shadow-[0_0_8px_rgba(56,189,248,0.6)]') : ''}`} />
                {label}
            </button>
        );
    };

    return (
        <SetupPanel
            theme={theme}
            icon={infinite ? <Zap /> : <Activity />}
            title="Configurer la partie"
            subtitle="Démineur"
            onCancel={onCancel}
        >
            {/* Mode */}
            <div role="radiogroup" aria-label="Mode de jeu" className="flex gap-2 p-1 rounded-2xl bg-white/[0.03] border border-white/10">
                {modeBtn('classic', 'Classique', Activity)}
                {modeBtn('infinite', 'Infini', Zap)}
            </div>

            {/* Difficulty */}
            <div className="space-y-3">
                <label className="text-slate-300/70 text-xs font-semibold uppercase tracking-[0.15em]">Difficulté</label>
                <div className="grid grid-cols-3 sm:grid-cols-5 gap-2">
                    {DIFFICULTIES.map(({ key, label }) => {
                        const active = config.difficulty === key;
                        return (
                            <button
                                key={key}
                                aria-pressed={active}
                                onClick={() => patch({ difficulty: key })}
                                className={`py-2.5 rounded-xl font-bold transition-all text-xs sm:text-sm border ${
                                    active
                                        ? infinite
                                            ? 'bg-violet-400/25 text-white border-violet-300/60 shadow-[0_0_18px_rgba(167,139,250,0.4)]'
                                            : 'bg-cyan-400/25 text-white border-cyan-300/60 shadow-[0_0_18px_rgba(56,189,248,0.35)]'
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
            {config.difficulty === 'custom' && (
                <motion.div
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: 'auto' }}
                    className="space-y-5 glass-soft p-5 rounded-2xl"
                >
                    <div className={`flex items-center gap-2 mb-1 ${infinite ? 'text-violet-accent' : 'text-cyan-accent'}`}>
                        <Settings className="w-4 h-4" />
                        <span className="font-bold text-sm uppercase tracking-wider">Configuration personnalisée</span>
                    </div>

                    <RangeSlider
                        label="Taille de la grille"
                        min={0}
                        max={18}
                        value={config.gridStep}
                        onChange={(v) => patch({ gridStep: v })}
                        formatValue={() => `${rows} x ${cols}`}
                    />

                    <RangeSlider
                        label="Densité (1 mine pour X cases)"
                        min={3.0}
                        max={6.0}
                        step={0.2}
                        value={config.bombRate}
                        onChange={(v) => patch({ bombRate: v })}
                        formatValue={(v) => v.toFixed(1)}
                    />
                    <div className="text-right text-xs text-slate-400 -mt-3">
                        Total de mines : <span className="text-white font-bold">{mines}</span>
                    </div>

                    <RangeSlider
                        label="Scanners disponibles"
                        min={0}
                        max={10}
                        value={config.scanners}
                        onChange={(v) => patch({ scanners: v })}
                        formatValue={(v) => v.toString()}
                    />

                    <div className="flex items-center justify-between py-1 gap-3">
                        <label className="text-slate-300/80 text-xs font-semibold uppercase tracking-[0.15em] max-w-[70%]">
                            Doubles chiffres sur une même case
                        </label>
                        <Toggle on={config.allowLying} onClick={() => patch({ allowLying: !config.allowLying })} label="Doubles chiffres" />
                    </div>

                    {config.allowLying && (
                        <RangeSlider
                            label="Chance de double chiffre (%)"
                            min={10}
                            max={25}
                            step={1}
                            value={config.lyingChance}
                            onChange={(v) => patch({ lyingChance: v })}
                            formatValue={(v) => `${Math.round(v)}%`}
                        />
                    )}
                </motion.div>
            )}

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
                        <div className="glass-soft glass-tint-violet p-4 md:p-5 rounded-2xl space-y-4">
                            <div className="flex items-center gap-2 text-violet-accent">
                                <Zap className="w-4 h-4" />
                                <span className="font-bold text-sm uppercase tracking-wider">Options Infini</span>
                            </div>

                            <div className="flex items-center justify-between gap-3">
                                <div className="min-w-0">
                                    <div className="text-sm font-bold text-white">Restauration scanner</div>
                                    <div className="text-xs text-slate-400">+1 scanner par plateau terminé, plafonné au max initial</div>
                                </div>
                                <Toggle
                                    on={config.infiniteOptions.restoreTool}
                                    onClick={() => patchInfinite({ restoreTool: !config.infiniteOptions.restoreTool })}
                                    label="Restauration scanner"
                                />
                            </div>

                            <div className="flex items-center justify-between gap-3">
                                <div className="min-w-0">
                                    <div className="text-sm font-bold text-white">Restauration cœur</div>
                                    <div className="text-xs text-slate-400">+1 cœur tous les N plateaux terminés, plafonné aux PV initiaux</div>
                                </div>
                                <Toggle
                                    on={config.infiniteOptions.restoreHeart}
                                    onClick={() => patchInfinite({ restoreHeart: !config.infiniteOptions.restoreHeart })}
                                    label="Restauration cœur"
                                />
                            </div>

                            {config.infiniteOptions.restoreHeart && (
                                <div className="grid grid-cols-3 gap-2">
                                    {HEART_STEPS.map((n) => {
                                        const active = config.infiniteOptions.heartEvery === n;
                                        return (
                                            <button
                                                key={n}
                                                type="button"
                                                aria-pressed={active}
                                                onClick={() => patchInfinite({ heartEvery: n })}
                                                className={`py-2 rounded-xl font-bold text-xs border transition-all ${
                                                    active
                                                        ? 'bg-violet-400/25 text-white border-violet-300/60 shadow-[0_0_14px_rgba(167,139,250,0.4)]'
                                                        : 'bg-white/[0.04] text-slate-300 border-white/10 hover:bg-white/[0.08]'
                                                }`}
                                            >
                                                tous les {n} plateaux
                                            </button>
                                        );
                                    })}
                                </div>
                            )}
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>

            {/* HP */}
            <div className="space-y-3">
                <RangeSlider
                    label="Points de vie (PV)"
                    min={1}
                    max={10}
                    value={config.hp}
                    onChange={(val) => patch({ hp: Math.round(val) })}
                    formatValue={(v) => `${Math.round(v)} ♥`}
                />
            </div>

            <button
                onClick={() => onStartGame(config)}
                className={`w-full py-4 mt-2 rounded-2xl font-bold text-xl transition-all transform hover:scale-[1.02] active:scale-[0.98] glass-sheen ${
                    infinite
                        ? 'bg-linear-to-r from-violet-300 to-fuchsia-400 text-slate-950 shadow-[0_10px_40px_-10px_rgba(167,139,250,0.6)]'
                        : 'bg-linear-to-r from-cyan-300 to-sky-400 text-slate-950 shadow-[0_10px_40px_-10px_rgba(56,189,248,0.6)]'
                }`}
            >
                LANCER LA PARTIE
            </button>
        </SetupPanel>
    );
}
