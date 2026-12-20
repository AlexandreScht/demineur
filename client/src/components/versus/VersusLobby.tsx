"use client";
import { motion } from 'framer-motion';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import {
    Activity,
    ArrowLeft,
    Check,
    ChevronRight,
    Copy,
    Crown,
    Hexagon,
    Layers,
    Loader2,
    LogOut,
    Sparkles,
    Swords,
    Trophy,
    UserPlus,
    Zap,
} from 'lucide-react';
import GameContainer from '@/components/GameContainer';
import SocialDrawer from '@/components/SocialDrawer';
import NotificationStack, { type NotificationStackProps } from '@/components/NotificationStack';
import PlayerProfileModal from '@/components/versus/PlayerProfileModal';
import { socket } from '@/utils/socket';
import type { Account, VersusConfig, VersusLobbyState, VersusPlayer } from '@/utils/types';

export interface VersusLobbyProps {
    lobby: VersusLobbyState;
    activeAccount: Account | null;
    onStart: () => void;
    onLeave: () => void;
    notificationProps?: Omit<NotificationStackProps, 'inGame'>;
    pendingCount?: number;
}

const DIFFICULTY_LABELS: Record<string, string> = {
    easy: 'Easy',
    medium: 'Medium',
    hard: 'Hard',
    hardcore: 'Extrême',
    custom: 'Custom',
};

function ConfigBadge({ icon, children }: { icon: ReactNode; children: ReactNode }) {
    return (
        <span className="glass px-3 py-1.5 rounded-xl text-xs font-bold text-slate-100 flex items-center gap-1.5 [&>svg]:w-3.5 [&>svg]:h-3.5 [&>svg]:text-coral-accent">
            {icon}
            {children}
        </span>
    );
}

function difficultyLabel(config: VersusConfig): string | null {
    if (config.gameType === 'hexcells') {
        const h = config.hexSettings;
        return h ? `${h.cols}×${h.rows}` : null;
    }
    const m = config.minesweeperConfig;
    if (!m) return null;
    if (m.difficulty === 'custom' && m.rows && m.cols) return `Custom ${m.rows}×${m.cols}`;
    return DIFFICULTY_LABELS[m.difficulty] ?? m.difficulty;
}

interface PlayerCardProps {
    title: string;
    icon: ReactNode;
    player: VersusPlayer | undefined;
    fallbackLabel?: string;
    isMe: boolean;
    /** Opens the player's profile; only given for the other player's card */
    onSelect?: () => void;
}

function PlayerCard({ title, icon, player, fallbackLabel, isMe, onSelect }: PlayerCardProps) {
    const cardClass = 'room-code glass-strong glass-tint-coral rounded-2xl p-4 flex items-center gap-3 min-w-0';
    const content = (
        <>
            <div className="p-2.5 rounded-xl bg-rose-400/15 border border-rose-300/30 text-coral-accent shrink-0 [&>svg]:w-5 [&>svg]:h-5">
                {icon}
            </div>
            <div className="min-w-0 flex-1">
                <div className="text-[11px] text-slate-400 uppercase tracking-wider font-semibold">{title}</div>
                <div className="flex items-center gap-2 min-w-0">
                    <span
                        className={`w-2 h-2 rounded-full shrink-0 ${player?.connected ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]' : 'bg-slate-500'}`}
                        aria-label={player?.connected ? 'Connecté' : 'Déconnecté'}
                    />
                    <span className="text-base font-bold text-white truncate">
                        {player ? (
                            <>
                                {player.pseudo}
                                <span className="font-mono text-slate-400 text-xs font-normal">#{player.tag}</span>
                            </>
                        ) : (
                            fallbackLabel
                        )}
                    </span>
                    {isMe && (
                        <span className="px-1.5 py-0.5 rounded-md text-[10px] font-bold border bg-rose-400/15 text-rose-200 border-rose-300/30 shrink-0">
                            Vous
                        </span>
                    )}
                </div>
            </div>
            {onSelect && <ChevronRight className="w-4 h-4 text-slate-500 shrink-0" />}
        </>
    );

    if (!onSelect || !player) return <div className={cardClass}>{content}</div>;
    return (
        <button
            type="button"
            onClick={onSelect}
            aria-label={`Voir le profil de ${player.pseudo}`}
            className={`${cardClass} w-full text-left cursor-pointer transition-all hover:bg-white/10 active:scale-[0.98]`}
        >
            {content}
        </button>
    );
}

export default function VersusLobby({
    lobby,
    activeAccount,
    onStart,
    onLeave,
    notificationProps,
    pendingCount = 0,
}: VersusLobbyProps) {
    const [socialOpen, setSocialOpen] = useState(false);
    const [copied, setCopied] = useState(false);
    const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const [profileKey, setProfileKey] = useState<string | null>(null);
    // Accounts we sent a friend request to from this lobby
    const [requested, setRequested] = useState<Set<string>>(new Set());

    useEffect(() => () => {
        if (copyTimer.current) clearTimeout(copyTimer.current);
    }, []);

    useEffect(() => {
        const onDeclined = ({ byPseudo, byTag }: { byPseudo: string; byTag: string }) => {
            setRequested(prev => {
                const next = new Set(prev);
                next.delete(`${byPseudo}#${byTag}`);
                return next;
            });
        };
        socket.on('friend_request_declined', onDeclined);
        return () => { socket.off('friend_request_declined', onDeclined); };
    }, []);

    const markRequested = useCallback((accountKey: string) => {
        setRequested(prev => (prev.has(accountKey) ? prev : new Set(prev).add(accountKey)));
    }, []);
    const closeProfile = useCallback(() => setProfileKey(null), []);

    const { config, players } = lobby;
    const myKey = activeAccount ? `${activeAccount.pseudo}#${activeAccount.tag}` : null;
    // Guests are keyed by their socket id server-side; only used to tell which card is mine
    const selfKey = myKey ?? (socket.id ? `anon:${socket.id}` : null);
    const isHost = myKey !== null && myKey === lobby.hostKey;
    const host = players.find(p => p.accountKey === lobby.hostKey) ?? players.find(p => p.role === 'P1');
    const guest = players.find(p => p !== host);
    const ready = players.length >= 2;
    const profilePlayer = players.find(p => p.accountKey === profileKey && p.accountKey !== selfKey) ?? null;
    // Only the other player's card opens a profile
    const selectOther = (p: VersusPlayer | undefined) =>
        p && p.accountKey !== selfKey ? () => setProfileKey(p.accountKey) : undefined;

    const copyCode = async () => {
        try {
            await navigator.clipboard.writeText(lobby.roomId);
        } catch {
            toast.error('Copie impossible');
            return;
        }
        toast.success('Code du salon copié');
        setCopied(true);
        if (copyTimer.current) clearTimeout(copyTimer.current);
        copyTimer.current = setTimeout(() => setCopied(false), 2000);
    };

    const difficulty = difficultyLabel(config);
    const hp = config.gameType === 'minesweeper' ? config.minesweeperConfig?.hp : undefined;

    return (
        <GameContainer isExploding={false} theme="coral">
            <motion.div
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                className="versus-lobby w-full max-w-2xl flex flex-col gap-4 md:gap-5 px-2 md:px-0"
            >
                {/* Header */}
                <div className="flex items-center justify-between gap-3">
                    <button
                        type="button"
                        onClick={onLeave}
                        className="glass px-3 py-2 rounded-xl text-sm font-bold text-slate-200 hover:text-white hover:bg-white/10 flex items-center gap-1.5 transition-all active:scale-95"
                    >
                        <ArrowLeft className="w-4 h-4" />
                        Retour
                    </button>
                    <div className="glass glass-tint-coral px-3 py-2 rounded-xl flex items-center gap-2 text-coral-accent">
                        <Swords className="w-4 h-4" />
                        <span className="text-xs font-black uppercase tracking-[0.2em]">SALON VERSUS</span>
                    </div>
                </div>

                {/* Room code */}
                <div
                    className="room-code glass-strong glass-tint-coral rounded-2xl md:rounded-3xl p-5 md:p-6 flex flex-col items-center gap-3 text-center shadow-[0_20px_60px_-15px_rgba(0,0,0,0.6),0_0_40px_-14px_rgba(251,113,133,0.35)]"
                >
                    <div className="text-slate-300/70 text-xs font-semibold uppercase tracking-[0.15em]">Code du salon</div>
                    <div className="text-3xl md:text-4xl font-mono font-black tracking-[0.25em] text-white drop-shadow-[0_0_14px_rgba(251,113,133,0.55)] break-all select-all">
                        {lobby.roomId}
                    </div>
                    <button
                        type="button"
                        onClick={copyCode}
                        className="glass px-4 py-2 rounded-xl text-sm font-bold text-slate-100 hover:bg-white/10 flex items-center gap-2 transition-all active:scale-95"
                    >
                        {copied ? <Check className="w-4 h-4 text-emerald-300" /> : <Copy className="w-4 h-4 text-coral-accent" />}
                        {copied ? 'Copié' : 'Copier'}
                    </button>
                </div>

                {/* Config recap */}
                <div className="flex flex-wrap items-center justify-center gap-2">
                    <ConfigBadge icon={config.gameType === 'hexcells' ? <Hexagon /> : <Activity />}>
                        {config.gameType === 'hexcells' ? 'Hexcells' : 'Démineur'}
                    </ConfigBadge>
                    <ConfigBadge icon={config.format === 'rounds' ? <Trophy /> : <Zap />}>
                        {config.format === 'rounds'
                            ? config.rounds != null ? `Manches (${config.rounds})` : 'Manches'
                            : 'Infini'}
                    </ConfigBadge>
                    <ConfigBadge icon={config.style === 'flash' ? <Sparkles /> : <Layers />}>
                        {config.style === 'flash' ? 'Flash' : 'Full'}
                    </ConfigBadge>
                    {difficulty && (
                        <ConfigBadge icon={<Swords />}>
                            {difficulty}
                        </ConfigBadge>
                    )}
                    {hp != null && <ConfigBadge icon={<Activity />}>{hp} ♥</ConfigBadge>}
                </div>

                {/* Players */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <PlayerCard
                        title="Hôte"
                        icon={<Crown />}
                        player={host}
                        fallbackLabel={lobby.hostKey}
                        isMe={host !== undefined && host.accountKey === selfKey}
                        onSelect={selectOther(host)}
                    />
                    {guest ? (
                        <PlayerCard
                            title="Adversaire"
                            icon={<Swords />}
                            player={guest}
                            isMe={guest.accountKey === selfKey}
                            onSelect={selectOther(guest)}
                        />
                    ) : (
                        <div className="rounded-2xl p-4 flex items-center gap-3 border-2 border-dashed border-white/15 bg-white/[0.02] animate-pulse min-w-0">
                            <div className="p-2.5 rounded-xl bg-white/[0.04] border border-white/10 text-slate-500 shrink-0">
                                <Swords className="w-5 h-5" />
                            </div>
                            <div className="min-w-0">
                                <div className="text-[11px] text-slate-500 uppercase tracking-wider font-semibold">Adversaire</div>
                                <div className="text-sm font-semibold text-slate-400">En attente d&apos;un adversaire…</div>
                            </div>
                        </div>
                    )}
                </div>

                {/* Actions */}
                <div className="flex flex-col gap-3">
                    {ready ? (
                        isHost ? (
                            <button
                                type="button"
                                onClick={onStart}
                                className="w-full py-4 rounded-2xl font-bold text-xl transition-all transform hover:scale-[1.02] active:scale-[0.98] glass-sheen bg-linear-to-r from-rose-400 to-pink-400 text-slate-950 shadow-[0_10px_40px_-10px_rgba(251,113,133,0.6)]"
                            >
                                LANCER LE DUEL
                            </button>
                        ) : (
                            <div className="glass rounded-2xl py-4 px-4 flex items-center justify-center gap-3 text-slate-200 font-semibold text-sm">
                                <Loader2 className="w-5 h-5 animate-spin text-coral-accent" />
                                En attente du lancement par l&apos;hôte…
                            </div>
                        )
                    ) : (
                        <p className="text-center text-xs text-slate-400">
                            Partagez le code ou invitez un ami pour lancer le duel
                        </p>
                    )}

                    <div className="flex gap-3">
                        {activeAccount && (
                            <button
                                type="button"
                                onClick={() => setSocialOpen(true)}
                                className="relative flex-1 glass px-4 py-3 rounded-2xl text-sm font-bold text-slate-100 hover:bg-white/10 flex items-center justify-center gap-2 transition-all active:scale-95"
                            >
                                <UserPlus className="w-4 h-4 text-coral-accent" />
                                Inviter un ami
                                {pendingCount > 0 && (
                                    <span className="absolute -top-1.5 -right-1.5 min-w-[20px] h-5 px-1 rounded-full bg-linear-to-br from-rose-400 to-rose-500 text-[11px] font-black text-slate-950 flex items-center justify-center border-2 border-slate-950 shadow-[0_0_10px_rgba(251,113,133,0.5)] animate-pulse">
                                        {pendingCount}
                                    </span>
                                )}
                            </button>
                        )}
                        <button
                            type="button"
                            onClick={onLeave}
                            className="flex-1 glass px-4 py-3 rounded-2xl text-sm font-bold text-slate-300 hover:text-white hover:bg-white/10 flex items-center justify-center gap-2 transition-all active:scale-95"
                        >
                            <LogOut className="w-4 h-4" />
                            Quitter
                        </button>
                    </div>
                </div>
            </motion.div>

            {activeAccount && (
                <SocialDrawer
                    isOpen={socialOpen}
                    onClose={() => setSocialOpen(false)}
                    variant="drawer"
                    activePseudo={activeAccount.pseudo}
                    activeTag={activeAccount.tag}
                    currentRoomId={lobby.roomId}
                />
            )}
            <PlayerProfileModal
                player={profilePlayer}
                activeAccount={activeAccount}
                alreadyRequested={profilePlayer ? requested.has(profilePlayer.accountKey) : false}
                onRequested={markRequested}
                onClose={closeProfile}
            />
            {notificationProps && <NotificationStack inGame={true} {...notificationProps} />}
        </GameContainer>
    );
}
