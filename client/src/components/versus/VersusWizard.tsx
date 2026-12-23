"use client";
import { AnimatePresence, motion } from 'framer-motion';
import { useMemo, useState, type ReactNode } from 'react';
import {
    Activity,
    Check,
    ChevronLeft,
    ChevronRight,
    Grid3X3,
    Hexagon,
    Infinity as InfinityIcon,
    Settings,
    Sparkles,
    Swords,
    Trophy,
    Zap,
} from 'lucide-react';
import RangeSlider from '@/components/ui/RangeSlider';
import SetupPanel from '@/components/setup/SetupPanel';
import {
    DEFAULT_MINESWEEPER_CONFIG,
    customDimensions,
    roomParams,
    type MinesweeperConfig,
} from '@/components/minesweeper/MinesweeperSetup';
import { DEFAULT_HEX_SETTINGS, HEX_PRESETS } from '@/components/hexcells/HexcellsSetup';
import type {
    GameType,
    HexOrientChoice,
    HexPreset,
    HexSettings,
    HexSymmetry,
    InfiniteOptions,
    VersusConfig,
    VersusFormat,
    VersusStyle,
} from '@/utils/types';

export interface VersusWizardProps {
    onCancel: () => void;
    onCreateRoom: (config: VersusConfig) => void;
}

type Tone = 'cyan' | 'mint' | 'coral';

const TONES: Record<Tone, { active: string; icon: string }> = {
    cyan: { active: 'glass-tint-cyan border-cyan-300/60 shadow-[0_0_24px_-4px_rgba(56,189,248,0.55)]', icon: 'text-cyan-accent' },
    mint: { active: 'glass-tint-mint border-emerald-300/60 shadow-[0_0_24px_-4px_rgba(52,211,153,0.55)]', icon: 'text-mint-accent' },
    coral: { active: 'glass-tint-coral border-rose-300/60 shadow-[0_0_24px_-4px_rgba(251,113,133,0.55)]', icon: 'text-coral-accent' },
};

const STEPS: { label: string; subtitle: string }[] = [
    { label: 'Jeu', subtitle: 'Choix du jeu' },
    { label: 'Format', subtitle: 'Format du duel' },
    { label: 'Style', subtitle: 'Style de plateau' },
    { label: 'Config', subtitle: 'Configuration' },
];

const DIFFICULTIES: { key: string; label: string }[] = [
    { key: 'easy', label: 'Facile' },
    { key: 'medium', label: 'Moyen' },
    { key: 'hard', label: 'Difficile' },
    { key: 'hardcore', label: 'Extrême' },
    { key: 'custom', label: 'Perso' },
];

const HEX_PRESET_LIST: { key: HexPreset; label: string }[] = [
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
const MIN_ROUNDS = 1;
const MAX_ROUNDS = 20;
const DEFAULT_ROUNDS = 3;

const clampRounds = (n: number) => Math.max(MIN_ROUNDS, Math.min(MAX_ROUNDS, Math.round(n)));
const pct = (v: number) => `${Math.round(v * 100)}%`;

const SLIDE = {
    enter: (d: number) => ({ opacity: 0, x: d * 24 }),
    center: { opacity: 1, x: 0 },
    exit: (d: number) => ({ opacity: 0, x: d * -24 }),
};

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

interface OptionCardProps {
    active: boolean;
    onClick: () => void;
    icon: ReactNode;
    title: string;
    description: string;
    tone: Tone;
}

function OptionCard({ active, onClick, icon, title, description, tone }: OptionCardProps) {
    const t = TONES[tone];
    return (
        <button
            type="button"
            role="radio"
            aria-checked={active}
            onClick={onClick}
            className={`text-left p-4 rounded-2xl border transition-all flex items-start gap-3 ${
                active
                    ? `${t.active} text-white`
                    : 'bg-white/[0.04] border-white/10 text-slate-300 hover:bg-white/[0.08] hover:border-white/20'
            }`}
        >
            <div
                className={`p-2.5 rounded-xl border shrink-0 [&>svg]:w-5 [&>svg]:h-5 ${
                    active ? `bg-white/10 border-white/20 ${t.icon}` : 'bg-white/[0.04] border-white/10 text-slate-400'
                }`}
            >
                {icon}
            </div>
            <div className="min-w-0 flex-1">
                <div className="font-bold text-base text-white">{title}</div>
                <div className="text-xs text-slate-400 mt-0.5 leading-snug">{description}</div>
            </div>
            {active && <Check className={`w-4 h-4 shrink-0 mt-1 ${t.icon}`} />}
        </button>
    );
}

export default function VersusWizard({ onCancel, onCreateRoom }: VersusWizardProps) {
    const [step, setStep] = useState(1);
    const [maxReached, setMaxReached] = useState(1);
    const [dir, setDir] = useState(1);

    const [gameType, setGameType] = useState<GameType>('minesweeper');
    const [format, setFormat] = useState<VersusFormat>('infinite');
    const [rounds, setRounds] = useState(DEFAULT_ROUNDS);
    const [overtimeSeconds, setOvertimeSeconds] = useState(60);
    const [style, setStyle] = useState<VersusStyle>('full');

    const [ms, setMs] = useState<MinesweeperConfig>(DEFAULT_MINESWEEPER_CONFIG);
    const [hexPreset, setHexPreset] = useState<HexPreset>('medium');
    const [hex, setHex] = useState<HexSettings>(DEFAULT_HEX_SETTINGS);
    const [infiniteOptions, setInfiniteOptions] = useState<InfiniteOptions>(DEFAULT_MINESWEEPER_CONFIG.infiniteOptions);

    const patchMs = (p: Partial<MinesweeperConfig>) => setMs(c => ({ ...c, ...p }));
    // Any manual hexcells setting change switches to the custom preset
    const patchHex = (p: Partial<HexSettings>) => {
        setHexPreset('custom');
        setHex(c => ({ ...c, ...p }));
    };
    const patchInfinite = (p: Partial<InfiniteOptions>) => setInfiniteOptions(c => ({ ...c, ...p }));

    const { rows, cols, mines } = useMemo(() => customDimensions(ms), [ms]);
    const hexMines = useMemo(() => {
        const active = hex.cols * hex.rows * (1 - hex.holeDensity);
        return Math.max(1, Math.round(active * hex.mineDensity));
    }, [hex.cols, hex.rows, hex.holeDensity, hex.mineDensity]);

    const goTo = (n: number) => {
        const target = Math.max(1, Math.min(STEPS.length, n));
        if (target === step) return;
        setDir(target > step ? 1 : -1);
        setStep(target);
        setMaxReached(m => Math.max(m, target));
    };

    const applyRounds = (n: number) => setRounds(clampRounds(n));

    const chooseHexPreset = (p: HexPreset) => {
        setHexPreset(p);
        if (p !== 'custom') setHex(c => ({ ...c, ...HEX_PRESETS[p] }));
    };

    const buildConfig = (): VersusConfig => ({
        gameType,
        format,
        style,
        ...(format === 'rounds' ? { rounds } : { infiniteOptions: { ...infiniteOptions }, overtimeSeconds }),
        ...(gameType === 'minesweeper'
            ? { minesweeperConfig: roomParams(ms) }
            : { hexSettings: { ...hex } }),
    });

    const chip = (active: boolean, onClick: () => void, label: string, key: string | number) => (
        <button
            key={key}
            type="button"
            onClick={onClick}
            className={`py-2 rounded-xl font-bold text-xs border transition-all ${
                active
                    ? 'bg-rose-400/25 text-white border-rose-300/60 shadow-[0_0_14px_rgba(251,113,133,0.4)]'
                    : 'bg-white/[0.04] text-slate-300 border-white/10 hover:bg-white/[0.08]'
            }`}
        >
            {label}
        </button>
    );

    const groupLabel = (text: string) => (
        <label className="text-slate-300/70 text-xs font-semibold uppercase tracking-[0.15em]">{text}</label>
    );

    const toggleRow = (label: string, on: boolean, onClick: () => void) => (
        <div className="flex items-center justify-between py-1 gap-3">
            <span className="text-slate-300/80 text-xs font-semibold uppercase tracking-[0.15em] max-w-[70%]">{label}</span>
            <Toggle on={on} onClick={onClick} label={label} />
        </div>
    );

    const stepGame = () => (
        <div role="radiogroup" aria-label="Jeu" className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <OptionCard
                active={gameType === 'minesweeper'}
                onClick={() => setGameType('minesweeper')}
                icon={<Activity />}
                title="Démineur"
                description="Grille classique ou custom · Scanners & Doubles chiffres"
                tone="cyan"
            />
            <OptionCard
                active={gameType === 'hexcells'}
                onClick={() => setGameType('hexcells')}
                icon={<Hexagon />}
                title="Hexcells"
                description="Grille hexagonale logique · Indices lignes & rayon-2"
                tone="mint"
            />
        </div>
    );

    const stepFormat = () => (
        <div className="space-y-4">
            <div role="radiogroup" aria-label="Format" className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <OptionCard
                    active={format === 'infinite'}
                    onClick={() => setFormat('infinite')}
                    icon={<InfinityIcon />}
                    title="Infini"
                    description="Course aux plateaux · Sursis à la 1re mort · Le plus loin gagne"
                    tone="coral"
                />
                <OptionCard
                    active={format === 'rounds'}
                    onClick={() => setFormat('rounds')}
                    icon={<Trophy />}
                    title="Manches"
                    description="1er qui termine toutes les manches sans mourir gagne · mort = défaite"
                    tone="coral"
                />
            </div>
            {format === 'rounds' && (
                <motion.div
                    initial={{ opacity: 0, y: -6 }}
                    animate={{ opacity: 1, y: 0 }}
                    className="glass-soft p-4 md:p-5 rounded-2xl w-full"
                >
                    <RangeSlider
                        label="Nombre de manches"
                        min={MIN_ROUNDS}
                        max={MAX_ROUNDS}
                        step={1}
                        value={rounds}
                        onChange={(v) => applyRounds(v)}
                        formatValue={(v) => `${Math.round(v)} manche${Math.round(v) > 1 ? 's' : ''}`}
                    />
                </motion.div>
            )}
            {format === 'infinite' && (
                <motion.div
                    initial={{ opacity: 0, y: -6 }}
                    animate={{ opacity: 1, y: 0 }}
                    className="glass-soft p-4 md:p-5 rounded-2xl w-full"
                >
                    <RangeSlider
                        label="Durée du sursis (mort subite)"
                        min={30}
                        max={180}
                        step={15}
                        value={overtimeSeconds}
                        onChange={(v) => setOvertimeSeconds(Math.round(v))}
                        formatValue={(v) => `${Math.round(v)} s`}
                    />
                    <p className="text-xs text-slate-400 mt-1">
                        Temps laissé au survivant pour dépasser le plateau du joueur éliminé.
                    </p>
                </motion.div>
            )}
        </div>
    );

    const stepStyle = () => (
        <div role="radiogroup" aria-label="Style" className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <OptionCard
                active={style === 'full'}
                onClick={() => setStyle('full')}
                icon={<Grid3X3 />}
                title="Full"
                description="Plateau vierge au départ · couture conservée en Infini"
                tone="coral"
            />
            <OptionCard
                active={style === 'flash'}
                onClick={() => setStyle('flash')}
                icon={<Sparkles />}
                title="Flash"
                description="30 % à 65 % pré-rempli en gruyère · 100 % logique sans hasard"
                tone="coral"
            />
        </div>
    );

    const minesweeperConfigBlock = () => (
        <>
            <div className="space-y-3">
                {groupLabel('Difficulté')}
                <div className="grid grid-cols-3 sm:grid-cols-5 gap-2">
                    {DIFFICULTIES.map(({ key, label }) => {
                        const active = ms.difficulty === key;
                        return (
                            <button
                                key={key}
                                type="button"
                                onClick={() => patchMs({ difficulty: key })}
                                className={`py-2.5 rounded-xl font-bold transition-all text-xs sm:text-sm border ${
                                    active
                                        ? 'bg-rose-400/25 text-white border-rose-300/60 shadow-[0_0_18px_rgba(251,113,133,0.4)]'
                                        : 'bg-white/[0.04] text-slate-300 border-white/10 hover:bg-white/[0.08] hover:border-white/20'
                                }`}
                            >
                                {label}
                            </button>
                        );
                    })}
                </div>
            </div>

            {ms.difficulty === 'custom' && (
                <motion.div
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: 'auto' }}
                    className="space-y-5 glass-soft p-5 rounded-2xl"
                >
                    <div className="flex items-center gap-2 mb-1 text-coral-accent">
                        <Settings className="w-4 h-4" />
                        <span className="font-bold text-sm uppercase tracking-wider">Configuration personnalisée</span>
                    </div>

                    <RangeSlider
                        label="Taille de la grille"
                        min={0}
                        max={18}
                        value={ms.gridStep}
                        onChange={(v) => patchMs({ gridStep: v })}
                        formatValue={() => `${rows} x ${cols}`}
                    />

                    <RangeSlider
                        label="Densité (1 mine pour X cases)"
                        min={3.0}
                        max={6.0}
                        step={0.2}
                        value={ms.bombRate}
                        onChange={(v) => patchMs({ bombRate: v })}
                        formatValue={(v) => v.toFixed(1)}
                    />
                    <div className="text-right text-xs text-slate-400 -mt-3">
                        Total Mines: <span className="text-white font-bold">{mines}</span>
                    </div>

                    <RangeSlider
                        label="Scanners disponibles"
                        min={0}
                        max={10}
                        value={ms.scanners}
                        onChange={(v) => patchMs({ scanners: v })}
                        formatValue={(v) => v.toString()}
                    />

                    {toggleRow('Doubles chiffres sur une même case', ms.allowLying, () => patchMs({ allowLying: !ms.allowLying }))}

                    {ms.allowLying && (
                        <RangeSlider
                            label="Chance de double chiffre (%)"
                            min={10}
                            max={25}
                            step={1}
                            value={ms.lyingChance}
                            onChange={(v) => patchMs({ lyingChance: v })}
                            formatValue={(v) => `${Math.round(v)}%`}
                        />
                    )}
                </motion.div>
            )}

            <RangeSlider
                label="Points de vie (PV)"
                min={1}
                max={10}
                value={ms.hp}
                onChange={(v) => patchMs({ hp: Math.round(v) })}
                formatValue={(v) => `${Math.round(v)} ♥`}
            />
        </>
    );

    const hexcellsConfigBlock = () => (
        <>
            <div className="space-y-3">
                {groupLabel('Difficulté')}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {HEX_PRESET_LIST.map(({ key, label }) => {
                        const active = hexPreset === key;
                        return (
                            <button
                                key={key}
                                type="button"
                                onClick={() => chooseHexPreset(key)}
                                className={`py-2.5 rounded-xl font-bold transition-all text-xs sm:text-sm border ${
                                    active
                                        ? 'bg-rose-400/25 text-white border-rose-300/60 shadow-[0_0_18px_rgba(251,113,133,0.4)]'
                                        : 'bg-white/[0.04] text-slate-300 border-white/10 hover:bg-white/[0.08] hover:border-white/20'
                                }`}
                            >
                                {label}
                            </button>
                        );
                    })}
                </div>
            </div>

            {hexPreset === 'custom' && (
                <motion.div
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: 'auto' }}
                    className="space-y-5 glass-soft p-5 rounded-2xl"
                >
                    <div className="flex items-center gap-2 mb-1 text-coral-accent">
                        <Settings className="w-4 h-4" />
                        <span className="font-bold text-sm uppercase tracking-wider">Personnalisation</span>
                    </div>

                    <RangeSlider label="Colonnes" min={6} max={24} step={1} value={hex.cols}
                        onChange={(v) => patchHex({ cols: Math.round(v) })}
                        formatValue={(v) => Math.round(v).toString()} />
                    <RangeSlider label="Lignes" min={6} max={20} step={1} value={hex.rows}
                        onChange={(v) => patchHex({ rows: Math.round(v) })}
                        formatValue={(v) => Math.round(v).toString()} />
                    <RangeSlider label="Densité de mines" min={0.10} max={0.32} step={0.01} value={hex.mineDensity}
                        onChange={(v) => patchHex({ mineDensity: v })} formatValue={pct} />
                    <RangeSlider label="Densité de trous" min={0} max={0.40} step={0.01} value={hex.holeDensity}
                        onChange={(v) => patchHex({ holeDensity: v })} formatValue={pct} />

                    <div className="space-y-2">
                        {groupLabel('Orientation')}
                        <div className="grid grid-cols-3 gap-2">
                            {ORIENTATIONS.map(o => chip(hex.orientation === o.key, () => patchHex({ orientation: o.key }), o.label, o.key))}
                        </div>
                    </div>

                    <div className="space-y-2">
                        {groupLabel('Symétrie')}
                        <div className="grid grid-cols-3 gap-2">
                            {SYMMETRIES.map(o => chip(hex.symmetry === o.key, () => patchHex({ symmetry: o.key }), o.label, o.key))}
                        </div>
                    </div>

                    <div className="space-y-2">
                        {groupLabel('Erreurs autorisées')}
                        <div className="grid grid-cols-5 gap-2">
                            {MISTAKES.map(n => chip(hex.mistakesAllowed === n, () => patchHex({ mistakesAllowed: n }), n === -1 ? '∞' : String(n), n))}
                        </div>
                    </div>

                    <RangeSlider label="Coups d'aide" min={0} max={9} step={1} value={hex.hintsCount}
                        onChange={(v) => patchHex({ hintsCount: Math.round(v) })}
                        formatValue={(v) => Math.round(v).toString()} />

                    {toggleRow('Indices ligne/col.', hex.showLineHints, () => patchHex({ showLineHints: !hex.showLineHints }))}
                    {toggleRow('Marqueurs {n} / -n-', hex.showConsecutive, () => patchHex({ showConsecutive: !hex.showConsecutive }))}
                    {toggleRow('No-guess', hex.noGuess, () => patchHex({ noGuess: !hex.noGuess }))}
                    {toggleRow('Indices distants', hex.distantIndices, () => patchHex({ distantIndices: !hex.distantIndices }))}

                    {hex.distantIndices && (
                        <>
                            <RangeSlider label="Cellules pré-révélées" min={0} max={0.20} step={0.01} value={hex.givenRatio}
                                onChange={(v) => patchHex({ givenRatio: v })} formatValue={pct} />
                            <RangeSlider label="Part en rayon-2" min={0} max={1} step={0.05} value={hex.distantRatio}
                                onChange={(v) => patchHex({ distantRatio: v })} formatValue={pct} />
                        </>
                    )}

                    <div className="text-right text-xs text-slate-400">
                        Estimation : <span className="text-white font-bold">{hexMines}</span> mines · {hex.cols}×{hex.rows}
                    </div>
                </motion.div>
            )}
        </>
    );

    const infiniteOptionsBlock = () => {
        const toolLabel = gameType === 'hexcells' ? 'Restauration aide' : 'Restauration scanner';
        const toolHelp = gameType === 'hexcells'
            ? '+1 aide par plateau terminé, plafonné au max initial'
            : '+1 scanner par plateau terminé, plafonné au max initial';
        return (
            <div className="glass-soft glass-tint-coral p-4 md:p-5 rounded-2xl space-y-4">
                <div className="flex items-center gap-2 text-coral-accent">
                    <Zap className="w-4 h-4" />
                    <span className="font-bold text-sm uppercase tracking-wider">Options Infini</span>
                </div>

                <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                        <div className="text-sm font-bold text-white">{toolLabel}</div>
                        <div className="text-xs text-slate-400">{toolHelp}</div>
                    </div>
                    <Toggle
                        on={infiniteOptions.restoreTool}
                        onClick={() => patchInfinite({ restoreTool: !infiniteOptions.restoreTool })}
                        label={toolLabel}
                    />
                </div>

                <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                        <div className="text-sm font-bold text-white">Restauration cœur</div>
                        <div className="text-xs text-slate-400">+1 cœur tous les N plateaux terminés, plafonné aux PV initiaux</div>
                    </div>
                    <Toggle
                        on={infiniteOptions.restoreHeart}
                        onClick={() => patchInfinite({ restoreHeart: !infiniteOptions.restoreHeart })}
                        label="Restauration cœur"
                    />
                </div>

                {infiniteOptions.restoreHeart && (
                    <div className="grid grid-cols-3 gap-2">
                        {HEART_STEPS.map(n => chip(
                            infiniteOptions.heartEvery === n,
                            () => patchInfinite({ heartEvery: n }),
                            `tous les ${n} plateaux`,
                            n,
                        ))}
                    </div>
                )}
            </div>
        );
    };

    const stepConfig = () => (
        <div className="space-y-5">
            {gameType === 'minesweeper' ? minesweeperConfigBlock() : hexcellsConfigBlock()}
            {format === 'infinite' && infiniteOptionsBlock()}
        </div>
    );

    const stepper = (
        <nav aria-label="Étapes" className="flex items-center">
            {STEPS.map((s, i) => {
                const n = i + 1;
                const active = n === step;
                const done = n < step;
                const reachable = n <= maxReached;
                return (
                    <div key={s.label} className="flex items-center flex-1 last:flex-none min-w-0">
                        <button
                            type="button"
                            aria-label={s.label}
                            disabled={!reachable}
                            aria-current={active ? 'step' : undefined}
                            onClick={() => goTo(n)}
                            className={`flex items-center gap-2 rounded-full sm:pr-3 transition-all ${
                                reachable ? 'cursor-pointer' : 'cursor-not-allowed opacity-50'
                            }`}
                        >
                            <span
                                className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-black border shrink-0 transition-all ${
                                    active
                                        ? 'bg-rose-400/30 text-white border-rose-300/70 shadow-[0_0_14px_rgba(251,113,133,0.6)]'
                                        : done
                                            ? 'bg-rose-400/15 text-rose-200 border-rose-300/40'
                                            : 'bg-white/[0.04] text-slate-400 border-white/10'
                                }`}
                            >
                                {done ? <Check className="w-3.5 h-3.5" /> : n}
                            </span>
                            <span
                                className={`text-xs font-bold uppercase tracking-wider ${active ? 'hidden sm:inline text-white' : 'hidden sm:inline text-slate-400'}`}
                            >
                                {s.label}
                            </span>
                        </button>
                        {n < STEPS.length && (
                            <div className={`h-px flex-1 min-w-3 ${done ? 'bg-rose-300/50' : 'bg-white/10'}`} />
                        )}
                    </div>
                );
            })}
        </nav>
    );

    const lastStep = step === STEPS.length;

    return (
        <SetupPanel
            theme="coral"
            icon={<Swords />}
            title="Mode Versus"
            subtitle={`Étape ${step}/${STEPS.length} · ${STEPS[step - 1].subtitle}`}
            onCancel={onCancel}
        >
            {stepper}

            <AnimatePresence mode="wait" initial={false} custom={dir}>
                <motion.div
                    key={step}
                    custom={dir}
                    variants={SLIDE}
                    initial="enter"
                    animate="center"
                    exit="exit"
                    transition={{ duration: 0.18, ease: 'easeOut' }}
                >
                    {step === 1 && stepGame()}
                    {step === 2 && stepFormat()}
                    {step === 3 && stepStyle()}
                    {step === 4 && stepConfig()}
                </motion.div>
            </AnimatePresence>

            <div className="flex flex-col min-[420px]:flex-row items-stretch gap-3 mt-2">
                {step > 1 && (
                    <button
                        type="button"
                        onClick={() => goTo(step - 1)}
                        className="justify-center px-4 sm:px-5 rounded-2xl glass text-slate-200 hover:text-white hover:bg-white/10 font-bold text-sm flex items-center gap-1.5 transition-all active:scale-95"
                    >
                        <ChevronLeft className="w-4 h-4" />
                        Précédent
                    </button>
                )}
                {lastStep ? (
                    <button
                        type="button"
                        onClick={() => onCreateRoom(buildConfig())}
                        className="flex-1 py-4 rounded-2xl font-bold text-base sm:text-xl transition-all transform hover:scale-[1.02] active:scale-[0.98] glass-sheen bg-linear-to-r from-rose-400 to-pink-400 text-slate-950 shadow-[0_10px_40px_-10px_rgba(251,113,133,0.6)]"
                    >
                        CRÉER LE SALON VERSUS
                    </button>
                ) : (
                    <button
                        type="button"
                        onClick={() => goTo(step + 1)}
                        className="flex-1 py-3.5 rounded-2xl font-bold text-base transition-all transform hover:scale-[1.02] active:scale-[0.98] glass-sheen flex items-center justify-center gap-1.5 bg-linear-to-r from-rose-400 to-pink-400 text-slate-950 shadow-[0_10px_40px_-10px_rgba(251,113,133,0.6)]"
                    >
                        Suivant
                        <ChevronRight className="w-5 h-5" />
                    </button>
                )}
            </div>
        </SetupPanel>
    );
}
