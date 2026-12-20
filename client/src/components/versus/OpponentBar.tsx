"use client";
import { useEffect, useState } from 'react';
import { Heart } from 'lucide-react';
import type { OpponentSummary, VersusFormat, VersusOvertime } from '@/utils/types';

export interface OpponentBarProps {
    opponent: OpponentSummary;
    format: VersusFormat;
    totalRounds?: number | null;
    myBoardIndex: number;
    myBoardsCleared: number;
    myProgressPct: number;
    myAlive: boolean;
    myPseudo?: string;
    overtime?: VersusOvertime | null;
    myAccountKey?: string | null;
}

const MAX_HEART_ICONS = 6;
const MAX_SEGMENTS = 20;
const OVERTIME_TICK_MS = 250;
const INFINITE_TRACK_TICKS = 9;

const clampPct = (pct: number): number =>
    Number.isFinite(pct) ? Math.max(0, Math.min(100, pct)) : 0;

const formatClock = (ms: number): string => {
    const total = Math.max(0, Math.ceil(ms / 1000));
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
};

function Hearts({ hp, maxHp }: { hp: number | null | undefined; maxHp: number | null | undefined }) {
    if (maxHp == null || maxHp < 0) {
        return (
            <div className="flex items-center gap-1 text-rose-300 font-bold text-sm shrink-0" title="Vies illimitées">
                <Heart className="w-3.5 h-3.5 fill-rose-400 text-rose-400" />
                <span>∞</span>
            </div>
        );
    }
    const safeHp = hp ?? 0;
    if (maxHp > MAX_HEART_ICONS) {
        return (
            <div className="flex items-center gap-1 text-rose-200 font-bold text-sm tabular-nums shrink-0" title={`${safeHp} / ${maxHp} PV`}>
                <span>{Math.max(0, safeHp)} / {maxHp}</span>
                <Heart className="w-3.5 h-3.5 fill-rose-400 text-rose-400" />
            </div>
        );
    }
    return (
        <div className="flex items-center gap-0.5 shrink-0" title={`${safeHp} / ${maxHp} PV`}>
            {Array.from({ length: Math.max(1, maxHp) }, (_, i) => {
                const full = i < safeHp;
                return (
                    <Heart
                        key={i}
                        className={`size-3 sm:size-3.5 md:size-4 transition-colors ${
                            full
                                ? 'fill-rose-400 text-rose-400 drop-shadow-[0_0_6px_rgba(251,113,133,0.6)]'
                                : 'fill-slate-700 text-slate-700'
                        }`}
                    />
                );
            })}
        </div>
    );
}

function DiffBadge({ diff }: { diff: number }) {
    const tone =
        diff > 0
            ? 'bg-cyan-400/15 text-cyan-200 border-cyan-300/40 shadow-[0_0_8px_rgba(56,189,248,0.35)]'
            : diff < 0
              ? 'bg-rose-400/15 text-rose-200 border-rose-300/40 shadow-[0_0_8px_rgba(251,113,133,0.35)]'
              : 'bg-slate-500/15 text-slate-300 border-slate-400/30';
    const label = diff > 0 ? `+${diff}` : diff < 0 ? `${diff}` : '=';
    return (
        <span
            className={`px-1.5 py-0.5 rounded-md text-[11px] font-black border tabular-nums shrink-0 ${tone}`}
            title="Écart de manches terminées (moi − adversaire)"
        >
            {label}
        </span>
    );
}

function RoundLane({ done, current, progress, player }: {
    done: boolean;
    current: boolean;
    progress: number;
    player: 'me' | 'opponent';
}) {
    if (!done && !current) return null;

    const mine = player === 'me';
    const fill = mine
        ? (done ? 'bg-cyan-400/75' : 'bg-linear-to-r from-cyan-400 to-emerald-400')
        : (done ? 'bg-rose-400/75' : 'bg-linear-to-r from-rose-400 to-pink-400');
    const marker = mine
        ? 'bg-cyan-100 shadow-[0_0_8px_rgba(56,189,248,0.8)]'
        : 'bg-rose-100 shadow-[0_0_8px_rgba(251,113,133,0.8)]';

    return (
        <div className="relative flex-1 min-h-0">
            <div
                className={`absolute inset-y-0 left-0 motion-safe:transition-[width] motion-safe:duration-300 ${fill}`}
                style={{ width: `${done ? 100 : progress}%` }}
            />
            {current && (
                <span
                    className={`absolute top-1/2 size-1 max-w-full -translate-y-1/2 rounded-full motion-safe:animate-pulse motion-safe:transition-[left] motion-safe:duration-300 ${marker}`}
                    style={{ left: `clamp(0px, ${progress}% - 2px, 100% - 4px)` }}
                />
            )}
        </div>
    );
}

function RoundSegment({
    index,
    title,
    myDone,
    oppDone,
    myCurrent,
    oppCurrent,
    myPct,
    oppPct,
}: {
    index: number;
    title?: string;
    myDone: boolean;
    oppDone: boolean;
    myCurrent: boolean;
    oppCurrent: boolean;
    myPct: number;
    oppPct: number;
}) {
    let ring = '';
    if (myCurrent && oppCurrent) ring = 'ring-1 ring-white/50 shadow-[0_0_8px_rgba(255,255,255,0.35)]';
    else if (myCurrent) ring = 'ring-1 ring-cyan-300 shadow-[0_0_8px_rgba(56,189,248,0.8)]';
    else if (oppCurrent) ring = 'ring-1 ring-rose-300 shadow-[0_0_8px_rgba(251,113,133,0.8)]';

    return (
        <div
            title={title ?? `Manche ${index}`}
            className={`flex h-3.5 flex-1 min-w-0 flex-col gap-px overflow-hidden rounded-[3px] bg-white/10 transition-shadow ${ring}`}
        >
            <RoundLane done={myDone} current={myCurrent} progress={myPct} player="me" />
            <RoundLane done={oppDone} current={oppCurrent} progress={oppPct} player="opponent" />
        </div>
    );
}

function RelativeTrack({
    myIndex,
    oppIndex,
    myAlive,
    oppAlive,
}: {
    myIndex: number;
    oppIndex: number;
    myAlive: boolean;
    oppAlive: boolean;
}) {
    const firstBoard = Math.max(1, Math.min(myIndex, oppIndex));
    const lastBoard = Math.max(1, Math.max(myIndex, oppIndex));
    const gap = lastBoard - firstBoard;
    const intervals = INFINITE_TRACK_TICKS - 1;
    const step = Math.max(1, Math.ceil((gap + 4) / intervals));
    const span = intervals * step;
    const start = Math.max(1, firstBoard - Math.floor((span - gap) / 2));
    const position = (index: number) => `${((Math.max(start, index) - start) / span) * 100}%`;
    const sameBoard = myIndex === oppIndex;
    const markerClass = 'absolute size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full motion-safe:transition-[left,top] motion-safe:duration-300';

    return (
        <div className="relative mx-1 h-4 flex-1 min-w-14" aria-hidden="true">
            <div className="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-white/15" />
            {Array.from({ length: INFINITE_TRACK_TICKS }, (_, tick) => {
                const board = start + tick * step;
                return (
                    <span
                        key={board}
                        title={`Plateau #${board}`}
                        className="absolute top-1/2 w-px h-1.5 -translate-x-1/2 -translate-y-1/2 bg-white/20"
                        style={{ left: position(board) }}
                    />
                );
            })}
            <span
                title={`Moi #${myIndex}`}
                className={`${markerClass} bg-cyan-400 ${sameBoard ? 'top-1' : 'top-1/2'} ${myAlive ? 'shadow-[0_0_8px_rgba(56,189,248,0.8)]' : 'opacity-60'}`}
                style={{ left: position(myIndex) }}
            />
            <span
                title={`Adversaire #${oppIndex}`}
                className={`${markerClass} bg-rose-400 ${sameBoard ? 'top-3' : 'top-1/2'} ${oppAlive ? 'shadow-[0_0_8px_rgba(251,113,133,0.8)]' : 'opacity-60'}`}
                style={{ left: position(oppIndex) }}
            />
        </div>
    );
}

function OvertimeClock({ overtime, myAccountKey }: {
    overtime: VersusOvertime;
    myAccountKey?: string | null;
}) {
    const [now, setNow] = useState(() => Date.now());

    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), OVERTIME_TICK_MS);
        return () => clearInterval(timer);
    }, []);

    return (
        <span
            role="timer"
            className="shrink-0 whitespace-nowrap rounded-md border border-amber-300/50 bg-amber-400/15 px-1.5 py-0.5 text-[11px] font-black text-amber-200 tabular-nums shadow-[0_0_10px_rgba(251,191,36,0.45)]"
            title={overtime.survivorKey === myAccountKey ? 'Prolongation : rattrape ton adversaire' : 'Prolongation en cours'}
        >
            ⏱ {formatClock(overtime.endsAt - now)}
        </span>
    );
}

export default function OpponentBar({
    opponent,
    format,
    totalRounds,
    myBoardIndex,
    myBoardsCleared,
    myProgressPct,
    myAlive,
    myPseudo,
    overtime,
    myAccountKey,
}: OpponentBarProps) {
    const segments = Math.max(1, Math.min(MAX_SEGMENTS, totalRounds ?? opponent.totalRounds ?? 1));
    const diff = myBoardsCleared - opponent.boardsCleared;
    const myPct = clampPct(myProgressPct);
    const oppPct = clampPct(opponent.progressPct);
    const meLabel = myPseudo ?? 'Moi';
    const myBoardNumber = Math.max(1, myBoardIndex + 1);
    const oppBoardNumber = Math.max(1, opponent.boardIndex + 1);

    return (
        <div
            data-theme="coral"
            className="rival theme-root w-full glass-strong glass-tint-coral rounded-2xl px-2 py-1.5 sm:px-3 border border-rose-300/25 shadow-[0_10px_30px_-12px_rgba(251,113,133,0.45)] flex flex-wrap items-center gap-x-2 gap-y-1.5 sm:gap-x-3"
        >
            <div className="flex min-w-0 max-w-max flex-[1_1_4.5rem] items-center gap-1.5 sm:flex-none">
                <span
                    role="img"
                    className={`w-2 h-2 rounded-full shrink-0 ${opponent.connected ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]' : 'bg-slate-500'}`}
                    aria-label={opponent.connected ? 'Connecté' : 'Déconnecté'}
                />
                <span className="text-xs font-bold text-white truncate max-w-28 sm:max-w-36 sm:text-sm" title={`${opponent.pseudo}#${opponent.tag}`}>
                    {opponent.pseudo}
                </span>
                {!opponent.alive ? (
                    <span className="px-1.5 py-0.5 rounded-md text-[10px] font-bold border bg-rose-500/20 text-rose-200 border-rose-300/40 shrink-0 whitespace-nowrap tabular-nums">
                        {format === 'infinite' ? `💀 #${oppBoardNumber}` : 'Éliminé'}
                    </span>
                ) : !opponent.connected ? (
                    <span className="px-1.5 py-0.5 rounded-md text-[10px] font-bold border bg-slate-500/20 text-slate-300 border-slate-400/30 shrink-0">
                        Déco
                    </span>
                ) : null}
            </div>

            {format === 'rounds' ? (
                <div
                    className="flex flex-1 min-w-32 items-center gap-[3px]"
                    role="img"
                    aria-label={`${meLabel} : ${myBoardsCleared} / ${segments} manches, ${opponent.pseudo} : ${opponent.boardsCleared} / ${segments}`}
                >
                    {Array.from({ length: segments }, (_, offset) => {
                        const index = offset + 1;
                        const myDone = index <= myBoardsCleared;
                        const oppDone = index <= opponent.boardsCleared;
                        return (
                            <RoundSegment
                                key={index}
                                index={index}
                                myDone={myDone}
                                oppDone={oppDone}
                                myCurrent={myAlive && index === myBoardNumber && !myDone}
                                oppCurrent={opponent.alive && index === oppBoardNumber && !oppDone}
                                myPct={myPct}
                                oppPct={oppPct}
                            />
                        );
                    })}
                </div>
            ) : (
                <div className="flex items-center gap-1 flex-1 min-w-36">
                    <span
                        className={`text-[11px] font-bold tabular-nums whitespace-nowrap ${myAlive ? 'text-cyan-300' : 'text-slate-400'}`}
                        title={meLabel}
                    >
                        {myAlive ? `Moi #${myBoardNumber}` : `💀 #${myBoardNumber}`}
                    </span>
                    <div className="grid flex-1 min-w-14 gap-0.5">
                        <RelativeTrack
                            myIndex={myBoardNumber}
                            oppIndex={oppBoardNumber}
                            myAlive={myAlive}
                            oppAlive={opponent.alive}
                        />
                        <div className="mx-1 flex">
                            <RoundSegment
                                index={myBoardNumber}
                                title={opponent.alive
                                    ? `Plateau en cours : moi ${myPct} %, adversaire ${oppPct} %`
                                    : `Plateau en cours : moi ${myPct} %`}
                                myDone={false}
                                oppDone={false}
                                myCurrent={myAlive}
                                oppCurrent={opponent.alive}
                                myPct={myPct}
                                oppPct={oppPct}
                            />
                        </div>
                    </div>
                    <span
                        className={`text-[11px] font-bold tabular-nums whitespace-nowrap ${opponent.alive ? 'text-rose-300' : 'text-slate-400'}`}
                        title={opponent.pseudo}
                    >
                        {opponent.alive ? `Adv #${oppBoardNumber}` : `💀 #${oppBoardNumber}`}
                    </span>
                </div>
            )}

            <div className="ml-auto flex shrink-0 items-center gap-1.5 sm:gap-2">
                <DiffBadge diff={diff} />
                {format === 'infinite' && overtime && (
                    <OvertimeClock overtime={overtime} myAccountKey={myAccountKey} />
                )}
                <Hearts hp={opponent.hp} maxHp={opponent.maxHp} />
            </div>
        </div>
    );
}
