/* eslint-disable react-hooks/set-state-in-effect */
"use client";
import { motion } from 'framer-motion';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Activity, Play, User, Users, Hexagon, Swords } from 'lucide-react';
import MinesweeperSetup, { MinesweeperConfig } from '@/components/minesweeper/MinesweeperSetup';
import HexcellsSetup, { HexcellsConfig } from '@/components/hexcells/HexcellsSetup';
import VersusWizard from '@/components/versus/VersusWizard';
import SocialDrawer from '@/components/SocialDrawer';
import NotificationStack, { NotificationStackProps } from '@/components/NotificationStack';
import AccountPicker, { AccountPickerProps } from '@/components/home/AccountPicker';
import { socket } from '@/utils/socket';
import { isInfiniteMode, themeFor } from '@/utils/theme';
import { Account, AccountInfo, PlayMode, VersusConfig } from '@/utils/types';

const ACCOUNTS_KEY = 'minesweeper_accounts';
export const ACTIVE_ACCOUNT_KEY = 'minesweeper_active_account';

const accountKey = (a: Account) => `${a.pseudo}#${a.tag}`;

function readAccountsFromStorage(): Account[] {
    if (typeof window === 'undefined') return [];
    try {
        const raw = localStorage.getItem(ACCOUNTS_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed.filter(a => a && typeof a.pseudo === 'string' && typeof a.tag === 'string');
    } catch {
        return [];
    }
}

function writeAccountsToStorage(accounts: Account[]) {
    if (typeof window === 'undefined') return;
    localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(accounts));
}

// Multi-pseudo accounts (persistent in localStorage) + server presence.
// `homeProps` is spread into <HomeScreen/>; resume/switch side effects stay in the page.
export function useAccounts() {
    const [accounts, setAccounts] = useState<Account[]>([]);
    const [accountsInfo, setAccountsInfo] = useState<AccountInfo[]>([]);
    const [activeAccount, setActiveAccount] = useState<Account | null>(null);
    const [newPseudoInput, setNewPseudoInput] = useState('');
    const [isCreatingAccount, setIsCreatingAccount] = useState(false);
    const [accountsHydrated, setAccountsHydrated] = useState(false);

    useEffect(() => {
        function onAccountsInfo(infos: AccountInfo[]) {
            setAccountsInfo(infos || []);
        }

        function onAccountCreated({ pseudo, tag }: { pseudo: string; tag: string }) {
            const newAcc: Account = { pseudo, tag };
            setAccounts(prev => {
                const exists = prev.some(a => accountKey(a) === accountKey(newAcc));
                const next = exists ? prev : [...prev, newAcc];
                writeAccountsToStorage(next);
                return next;
            });
            setAccountsInfo(prev => [...prev.filter(i => accountKey(i) !== accountKey(newAcc)), {
                ...newAcc,
                currentRoomId: null,
                gameMode: null,
                gameDifficulty: null,
                gameLevel: null,
            }]);
            setActiveAccount(newAcc);
            localStorage.setItem(ACTIVE_ACCOUNT_KEY, JSON.stringify(newAcc));
            setNewPseudoInput('');
            setIsCreatingAccount(false);
            toast.success(`Compte ${pseudo}#${tag} créé`);
        }

        function onAccountError({ reason }: { reason: string }) {
            setIsCreatingAccount(false);
            toast.error(reason || 'Erreur compte');
        }

        socket.on('accounts_info', onAccountsInfo);
        socket.on('account_created', onAccountCreated);
        socket.on('account_error', onAccountError);
        return () => {
            socket.off('accounts_info', onAccountsInfo);
            socket.off('account_created', onAccountCreated);
            socket.off('account_error', onAccountError);
        };
    }, []);

    // Register account with the server for presence + invite delivery
    useEffect(() => {
        if (!activeAccount) return;
        const send = () => socket.emit('register_account', activeAccount);
        if (socket.connected) send();
        socket.on('connect', send);
        return () => {
            socket.off('connect', send);
            socket.emit('unregister_account');
        };
    }, [activeAccount]);

    // Hydrate accounts from localStorage on mount
    useEffect(() => {
        setAccounts(readAccountsFromStorage());
        setAccountsHydrated(true);
    }, []);

    // Once hydrated (and socket is up), fetch live game info for those accounts
    useEffect(() => {
        if (!accountsHydrated) return;
        if (accounts.length === 0) {
            setAccountsInfo([]);
            return;
        }
        const send = () => socket.emit('fetch_accounts_info', accounts);
        if (socket.connected) send();
        else socket.once('connect', send);
    }, [accountsHydrated, accounts]);

    const activate = (acc: Account) => {
        setActiveAccount(acc);
        localStorage.setItem(ACTIVE_ACCOUNT_KEY, JSON.stringify(acc));
    };

    const createAccount = () => {
        const trimmed = newPseudoInput.trim();
        if (trimmed.length === 0 || isCreatingAccount) return;
        setIsCreatingAccount(true);
        const send = () => socket.emit('create_account', { pseudo: trimmed });
        if (socket.connected) send();
        else socket.once('connect', send);
    };

    const selectAccount = (acc: Account) => {
        activate(acc);
        // Refresh info for this single account so the resume prompt is up to date
        socket.emit('fetch_accounts_info', [acc]);
    };

    const removeAccount = (acc: Account) => {
        const next = accounts.filter(a => accountKey(a) !== accountKey(acc));
        setAccounts(next);
        writeAccountsToStorage(next);
        setAccountsInfo(prev => prev.filter(i => accountKey(i) !== accountKey(acc)));
        if (activeAccount && accountKey(activeAccount) === accountKey(acc)) {
            setActiveAccount(null);
            localStorage.removeItem(ACTIVE_ACCOUNT_KEY);
        }
    };

    const switchAccount = () => {
        setActiveAccount(null);
        localStorage.removeItem(ACTIVE_ACCOUNT_KEY);
    };

    return {
        activeAccount,
        activate,
        switchAccount,
        homeProps: {
            accounts,
            accountsInfo,
            activeAccount,
            newPseudoInput,
            isCreatingAccount,
            onNewPseudoChange: setNewPseudoInput,
            onCreateAccount: createAccount,
            onSelectAccount: selectAccount,
            onRemoveAccount: removeAccount,
        },
    };
}

export interface HomeScreenProps extends Omit<NotificationStackProps, 'inGame'>, AccountPickerProps {
    activeAccount: Account | null;
    setupOpen: boolean;
    initialConfig: MinesweeperConfig;
    onOpenSetup: (open: boolean) => void;
    onSwitchAccount: () => void;
    onStartGame: (config: MinesweeperConfig) => void;
    onJoinRoom: (code: string) => void;
    hexSetupOpen: boolean;
    initialHexConfig: HexcellsConfig;
    onOpenHexSetup: (open: boolean) => void;
    onStartHexGame: (config: HexcellsConfig) => void;
    versusSetupOpen: boolean;
    onOpenVersusSetup: (open: boolean) => void;
    onCreateVersusRoom: (config: VersusConfig) => void;
}

export default function HomeScreen({
    accounts,
    accountsInfo,
    activeAccount,
    newPseudoInput,
    isCreatingAccount,
    onNewPseudoChange,
    onCreateAccount,
    onSelectAccount,
    onResumeGame,
    onRemoveAccount,
    onSwitchAccount,
    setupOpen,
    initialConfig,
    onOpenSetup,
    onStartGame,
    onJoinRoom,
    hexSetupOpen,
    initialHexConfig,
    onOpenHexSetup,
    onStartHexGame,
    versusSetupOpen,
    onOpenVersusSetup,
    onCreateVersusRoom,
    incomingRequests,
    incomingFriendRequests,
    incomingInvites,
    onAcceptFriend,
    onDeclineFriend,
    onAcceptJoin,
    onDeclineJoin,
    onAcceptInvite,
    onDeclineInvite,
}: HomeScreenProps) {
    const [previewMode, setPreviewMode] = useState<PlayMode>(initialConfig.mode);
    useEffect(() => { if (setupOpen) setPreviewMode(initialConfig.mode); }, [setupOpen, initialConfig.mode]);
    const [previewHexMode, setPreviewHexMode] = useState<PlayMode>(initialHexConfig.mode);
    useEffect(() => { if (hexSetupOpen) setPreviewHexMode(initialHexConfig.mode); }, [hexSetupOpen, initialHexConfig.mode]);
    const [joinCode, setJoinCode] = useState('');
    // Mobile social drawer on home page
    const [homeSocialOpen, setHomeSocialOpen] = useState(false);

    const activeAccountInfo = activeAccount
        ? accountsInfo.find(i => accountKey(i) === accountKey(activeAccount))
        : undefined;
    const blobTheme = versusSetupOpen
        ? 'bg-rose-500/25'
        : setupOpen && themeFor('minesweeper', previewMode) === 'violet'
        ? 'bg-violet-500/25'
        : hexSetupOpen && themeFor('hexcells', previewHexMode) === 'amber'
            ? 'bg-amber-500/25'
            : hexSetupOpen && themeFor('hexcells', previewHexMode) === 'mint'
                ? 'bg-emerald-500/25'
                : 'bg-cyan-500/20';
    const pendingCount = incomingRequests.length + incomingFriendRequests.length + (incomingInvites?.length ?? 0);
    const resumeIsHex = activeAccountInfo?.gameType === 'hexcells';
    const resumeInfinite = isInfiniteMode(activeAccountInfo?.gameMode);
    const resumeIsVersus = activeAccountInfo?.roomKind === 'versus';
    const resumeTheme = themeFor(resumeIsHex ? 'hexcells' : 'minesweeper', resumeInfinite ? 'infinite' : 'classic', activeAccountInfo?.roomKind ?? 'coop');
    const resumeStyle = {
        mint: { tint: 'glass-tint-mint', icon: 'bg-emerald-400/15 border-emerald-300/25', iconText: 'text-mint-accent', text: 'text-mint-accent', button: 'from-emerald-300 to-teal-300 shadow-[0_0_14px_rgba(52,211,153,0.4)]' },
        amber: { tint: 'glass-tint-amber', icon: 'bg-amber-400/15 border-amber-300/25', iconText: 'text-amber-accent', text: 'text-amber-accent', button: 'from-amber-300 to-yellow-300 shadow-[0_0_14px_rgba(251,191,36,0.4)]' },
        violet: { tint: 'glass-tint-violet', icon: 'bg-violet-400/15 border-violet-300/25', iconText: 'text-violet-accent', text: 'text-violet-accent', button: 'from-violet-300 to-fuchsia-300 shadow-[0_0_14px_rgba(167,139,250,0.4)]' },
        cyan: { tint: 'glass-tint-cyan', icon: 'bg-cyan-400/15 border-cyan-300/25', iconText: 'text-cyan-accent', text: 'text-cyan-accent', button: 'from-cyan-300 to-sky-300 shadow-[0_0_14px_rgba(56,189,248,0.4)]' },
        coral: { tint: 'glass-tint-coral', icon: 'bg-rose-400/15 border-rose-300/25', iconText: 'text-coral-accent', text: 'text-coral-accent', button: 'from-rose-300 to-pink-300 shadow-[0_0_14px_rgba(251,113,133,0.4)]' },
    }[resumeTheme];

    return (
      <main className="flex min-h-screen text-white relative overflow-hidden">
        {/* Floating ambient blobs */}
        <div className="pointer-events-none fixed inset-0 -z-10 overflow-hidden">
            <div className={`absolute top-[-10%] left-[-5%] w-[40rem] h-[40rem] rounded-full blur-[120px] animate-float-blob transition-colors duration-500 ${blobTheme}`} />
            <div className="absolute top-[20%] right-[-10%] w-[35rem] h-[35rem] rounded-full bg-violet-500/20 blur-[120px] animate-float-blob" style={{ animationDelay: '-4s' }} />
            <div className="absolute bottom-[-15%] left-[20%] w-[40rem] h-[40rem] rounded-full bg-emerald-500/15 blur-[120px] animate-float-blob" style={{ animationDelay: '-8s' }} />
        </div>

        {/* ── Main content (flex-1, centered) ── */}
        <div className="flex-1 flex flex-col items-center justify-center p-6 md:p-16 min-h-screen">
        <div className="z-10 flex flex-col items-center gap-8 w-full max-w-lg">
            <div className="text-center mb-2">
                <h1 className="text-5xl md:text-7xl font-black tracking-tighter text-shimmer drop-shadow-[0_4px_30px_rgba(56,189,248,0.3)]">
                    DEMINEURS
                </h1>
                <p className="text-slate-400 text-sm mt-2 tracking-widest uppercase">Co-op Minesweeper</p>
            </div>

            {!activeAccount ? (
                <AccountPicker
                    accounts={accounts}
                    accountsInfo={accountsInfo}
                    newPseudoInput={newPseudoInput}
                    isCreatingAccount={isCreatingAccount}
                    onNewPseudoChange={onNewPseudoChange}
                    onCreateAccount={onCreateAccount}
                    onSelectAccount={onSelectAccount}
                    onResumeGame={onResumeGame}
                    onRemoveAccount={onRemoveAccount}
                />
            ) : (
                /* === ACCOUNT IS SELECTED === */
                <div className="w-full flex flex-col gap-6">
                    {/* Active account badge */}
                    <div className="w-full flex items-center justify-between glass rounded-2xl px-4 py-3">
                        <div className="flex items-center gap-3 min-w-0">
                            <div className="p-2 rounded-xl bg-cyan-400/10 border border-cyan-300/20">
                                <User className="w-4 h-4 text-cyan-accent" />
                            </div>
                            <div className="min-w-0">
                                <div className="text-[10px] text-slate-400 uppercase tracking-widest">Connecté en tant que</div>
                                <div className="font-bold text-white truncate">
                                    {activeAccount.pseudo}
                                    <span className="font-mono text-slate-400 text-sm ml-0.5">#{activeAccount.tag}</span>
                                </div>
                            </div>
                        </div>
                        <button
                            onClick={onSwitchAccount}
                            className="text-xs font-bold text-slate-300 hover:text-white px-3 py-1.5 rounded-lg hover:bg-white/5 transition-colors"
                        >
                            SWITCH
                        </button>
                    </div>

                    {/* Resume prompt if a game is in progress */}
                    {!setupOpen && !hexSetupOpen && !versusSetupOpen && activeAccountInfo?.currentRoomId && (
                        <motion.div
                            initial={{ opacity: 0, y: -8 }}
                            animate={{ opacity: 1, y: 0 }}
                            className={`glass-strong ${resumeStyle.tint} rounded-2xl p-4 flex items-center gap-3`}
                        >
                            <div className={`p-2 rounded-xl border shrink-0 ${resumeStyle.icon}`}>
                                <Play className={`w-4 h-4 ${resumeStyle.iconText}`} />
                            </div>
                            <div className="flex-1 min-w-0">
                                <div className="text-sm font-bold text-white">Partie en cours</div>
                                <div className="text-xs text-slate-300/80">
                                    <span className={`${resumeStyle.text} font-bold`}>
                                        {resumeIsVersus
                                            ? (resumeIsHex ? 'VERSUS · HEXCELLS' : 'VERSUS · DÉMINEUR')
                                            : resumeIsHex
                                                ? (resumeInfinite ? 'HEXCELLS INFINI' : 'HEXCELLS CLASSIQUE')
                                                : (resumeInfinite ? 'INFINITE' : 'CLASSIC')}
                                    </span>
                                    <span className="text-slate-500 mx-1">·</span>
                                    <span className="capitalize">{activeAccountInfo.gameDifficulty}</span>
                                    {isInfiniteMode(activeAccountInfo.gameMode) && activeAccountInfo.gameLevel && (
                                        <>
                                            <span className="text-slate-500 mx-1">·</span>
                                            <span>Level {activeAccountInfo.gameLevel}</span>
                                        </>
                                    )}
                                </div>
                            </div>
                            <button
                                onClick={() => onResumeGame(activeAccount, activeAccountInfo.currentRoomId as string)}
                                className={`px-4 py-2 rounded-xl text-xs font-bold bg-gradient-to-r text-slate-950 hover:brightness-110 active:scale-95 transition-all ${resumeStyle.button}`}
                            >
                                RESUME
                            </button>
                        </motion.div>
                    )}

                    {!setupOpen && !hexSetupOpen && !versusSetupOpen ? (
                <div className="flex flex-col gap-5 w-full">
                    {/* DÉMINEUR */}
                    <button
                        onClick={() => onOpenSetup(true)}
                        className="group relative px-8 py-7 glass glass-sheen glass-tint-cyan rounded-3xl hover:shadow-[0_0_50px_-10px_rgba(56,189,248,0.5)] hover:border-cyan-300/50 transition-all flex flex-col items-center gap-2 overflow-hidden"
                    >
                        <div className="flex items-center gap-3 relative z-10">
                            <Activity className="w-7 h-7 text-cyan-accent drop-shadow-[0_0_8px_rgba(56,189,248,0.6)]" />
                            <span className="text-2xl font-bold text-white tracking-wide">DÉMINEUR</span>
                        </div>
                        <span className="text-slate-300/70 text-sm relative z-10">Classique ou Infini · Solo & Co-op.</span>
                    </button>

                    {/* HEXCELLS MODE */}
                    <button
                        onClick={() => onOpenHexSetup(true)}
                        className="group relative px-8 py-7 glass glass-sheen glass-tint-mint rounded-3xl hover:shadow-[0_0_50px_-10px_rgba(52,211,153,0.5)] hover:border-emerald-300/50 transition-all flex flex-col items-center gap-2 overflow-hidden"
                    >
                        <div className="flex items-center gap-3 relative z-10">
                            <Hexagon className="w-7 h-7 text-mint-accent drop-shadow-[0_0_8px_rgba(52,211,153,0.6)]" />
                            <span className="text-2xl font-bold text-white tracking-wide">HEXCELLS</span>
                        </div>
                        <span className="text-slate-300/70 text-sm relative z-10">Classique ou Infini · Solo & Co-op.</span>
                    </button>

                    {/* VERSUS MODE */}
                    <button
                        onClick={() => onOpenVersusSetup(true)}
                        className="group relative px-8 py-7 glass glass-sheen glass-tint-coral rounded-3xl hover:shadow-[0_0_50px_-10px_rgba(251,113,133,0.5)] hover:border-rose-300/50 transition-all flex flex-col items-center gap-2 overflow-hidden"
                    >
                        <div className="flex items-center gap-3 relative z-10">
                            <Swords className="w-7 h-7 text-coral-accent drop-shadow-[0_0_8px_rgba(251,113,133,0.6)]" />
                            <span className="text-2xl font-bold text-white tracking-wide">VERSUS</span>
                        </div>
                        <span className="text-slate-300/70 text-sm relative z-10">Duel 1v1 · Plateaux identiques · Manches ou Infini</span>
                    </button>

                    {/* JOIN ROOM */}
                    <div className="flex gap-2 w-full mt-6">
                        <input
                            type="text"
                            placeholder="Code de la salle"
                            className="flex-1 px-4 py-3 rounded-2xl text-white focus:outline-none focus:border-cyan-300/60 focus:shadow-[0_0_20px_rgba(56,189,248,0.25)] transition-all placeholder:text-slate-500 glass uppercase"
                            onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                        />
                        <button
                            onClick={() => onJoinRoom(joinCode)}
                            className="px-6 py-3 glass glass-sheen text-white rounded-2xl font-bold transition-colors hover:bg-white/10"
                        >
                            JOIN
                        </button>
                    </div>
                </div>
            ) : setupOpen ? (
                <MinesweeperSetup
                    initialConfig={initialConfig}
                    onCancel={() => onOpenSetup(false)}
                    onStartGame={onStartGame}
                    onModeChange={setPreviewMode}
                />
            ) : hexSetupOpen ? (
                <HexcellsSetup
                    initialConfig={initialHexConfig}
                    onCancel={() => onOpenHexSetup(false)}
                    onStartGame={onStartHexGame}
                    onModeChange={setPreviewHexMode}
                />
            ) : (
                <VersusWizard
                    onCancel={() => onOpenVersusSetup(false)}
                    onCreateRoom={onCreateVersusRoom}
                />
            )}
                </div>
            )}
        </div>
        </div>

        {/* ── Permanent social panel (desktop only, shown when account is active) ── */}
        {activeAccount && (
            <aside className="hidden lg:flex w-[340px] shrink-0 min-h-screen border-l border-white/10 glass-strong flex-col">
                <SocialDrawer
                    isOpen={true}
                    variant="panel"
                    activePseudo={activeAccount.pseudo}
                    activeTag={activeAccount.tag}
                />
            </aside>
        )}

        {/* ── Mobile social toggle (visible only on < lg when sidebar is hidden) ── */}
        {activeAccount && (
            <>
                <button
                    onClick={() => setHomeSocialOpen(true)}
                    className="lg:hidden fixed bottom-4 right-4 z-30 w-12 h-12 rounded-2xl glass-strong flex items-center justify-center hover:bg-white/[0.08] active:scale-95 transition-all shadow-[0_8px_28px_-8px_rgba(0,0,0,0.6)] border border-white/10"
                    title="Social"
                >
                    <Users className="w-5 h-5 text-cyan-accent" />
                    {pendingCount > 0 && (
                        <span className="absolute -top-1 -right-1 min-w-[20px] h-5 px-1 rounded-full bg-linear-to-br from-rose-400 to-rose-500 text-[11px] font-black text-slate-950 flex items-center justify-center border-2 border-slate-950 shadow-[0_0_10px_rgba(251,113,133,0.5)] animate-pulse">
                            {pendingCount}
                        </span>
                    )}
                </button>
                <SocialDrawer
                    isOpen={homeSocialOpen}
                    onClose={() => setHomeSocialOpen(false)}
                    variant="drawer"
                    activePseudo={activeAccount.pseudo}
                    activeTag={activeAccount.tag}
                />
                <NotificationStack
                    inGame={false}
                    incomingFriendRequests={incomingFriendRequests}
                    incomingRequests={incomingRequests}
                    incomingInvites={incomingInvites}
                    onAcceptFriend={onAcceptFriend}
                    onDeclineFriend={onDeclineFriend}
                    onAcceptJoin={onAcceptJoin}
                    onDeclineJoin={onDeclineJoin}
                    onAcceptInvite={onAcceptInvite}
                    onDeclineInvite={onDeclineInvite}
                />
            </>
        )}
      </main>
    );
}
