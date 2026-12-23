/* eslint-disable react-hooks/set-state-in-effect */
"use client";
import { motion } from 'framer-motion';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Bomb, Flag, ChevronRight, Play, User, Users, Hexagon, Swords } from 'lucide-react';
import MinesweeperSetup, { MinesweeperConfig } from '@/components/minesweeper/MinesweeperSetup';
import HexcellsSetup, { HexcellsConfig } from '@/components/hexcells/HexcellsSetup';
import VersusWizard from '@/components/versus/VersusWizard';
import SocialDrawer from '@/components/SocialDrawer';
import NotificationStack, { NotificationStackProps } from '@/components/NotificationStack';
import AccountPicker, { AccountPickerProps } from '@/components/home/AccountPicker';
import { socket } from '@/utils/socket';
import { isInfiniteMode, themeFor } from '@/utils/theme';
import { difficultyLabel } from '@/utils/labels';
import { setUnconfirmed } from '@/utils/online';
import {
    ACCOUNTS_KEY, ACTIVE_ACCOUNT_KEY, accountKey, confirmAccount, newAccount, readClaims, writeClaims, type Claims,
} from '@/utils/accountClaim';
import { Account, AccountInfo, PlayMode, VersusConfig } from '@/utils/types';

export { ACTIVE_ACCOUNT_KEY };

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
// Un compte est créé sur l'appareil (utils/accountClaim.ts) puis enregistré à la connexion : tant qu'il ne l'est pas
// (`pending`), il n'est ni annoncé ni envoyé au serveur. `onConfirmed` : le serveur a répondu (nom parfois changé).
export function useAccounts(onConfirmed?: (sent: Account, account: Account) => void) {
    const [accounts, setAccounts] = useState<Account[]>([]);
    const [accountsInfo, setAccountsInfo] = useState<AccountInfo[]>([]);
    const [activeAccount, setActiveAccount] = useState<Account | null>(null);
    const [newPseudoInput, setNewPseudoInput] = useState('');
    const [accountsHydrated, setAccountsHydrated] = useState(false);
    // Lu dès le premier rendu côté navigateur : un compte en attente n'est jamais annoncé, même un instant.
    const [claims, setClaims] = useState<Claims>(() => {
        try { return readClaims(localStorage); } catch { return {}; } // rendu serveur ou stockage refusé
    });
    const claimsRef = useRef(claims);
    const activeRef = useRef(activeAccount);
    const confirmedRef = useRef(onConfirmed);
    useEffect(() => { activeRef.current = activeAccount; confirmedRef.current = onConfirmed; });

    const updateClaims = useCallback((next: Claims) => {
        claimsRef.current = next;
        setClaims(next);
    }, []);
    const pending = !!activeAccount && claims[accountKey(activeAccount)] !== undefined;

    useEffect(() => { setUnconfirmed(pending); return () => setUnconfirmed(false); }, [pending]);

    // Enregistrement des comptes en attente, un à la fois : un serveur d'avant répond sans `claim`, sous un autre tag.
    const sending = useRef<string | null>(null);
    const retry = useRef<ReturnType<typeof setTimeout>>(undefined);
    const sendClaim = useCallback(() => {
        const key = Object.keys(claimsRef.current)[0];
        if (!key || sending.current || !socket.connected) return;
        sending.current = key;
        socket.emit('create_account', { pseudo: key.slice(0, -5), tag: key.slice(-4), claim: claimsRef.current[key] });
    }, []);

    useEffect(() => {
        function onAccountsInfo(infos: AccountInfo[]) {
            setAccountsInfo(infos || []);
        }

        function onAccountCreated(reply: { pseudo: string; tag: string; claim?: string }) {
            const key = reply.claim
                ? Object.keys(claimsRef.current).find(k => claimsRef.current[k] === reply.claim)
                : sending.current;
            sending.current = null;
            if (!key) return sendClaim(); // réponse en double
            const sent = { pseudo: key.slice(0, -5), tag: key.slice(-4) };
            let account: Account = { pseudo: reply.pseudo, tag: reply.tag };
            try {
                account = confirmAccount(localStorage, sessionStorage, sent, reply);
            } catch { /* stockage refusé : le compte reste en mémoire */ }
            const renamed = accountKey(account) !== key;
            const next = { ...claimsRef.current };
            delete next[key];
            updateClaims(next);
            if (renamed) {
                setAccounts(prev => prev.map(a => (accountKey(a) === key ? account : a)));
                setActiveAccount(prev => (prev && accountKey(prev) === key ? account : prev));
                toast(`Tag déjà pris : vous êtes désormais ${account.pseudo}#${account.tag}`);
            }
            // Avant de relâcher la synchronisation de la partie : le serveur doit connaître le compte.
            if (activeRef.current && accountKey(activeRef.current) === key) {
                socket.emit('register_account', account);
                setUnconfirmed(false);
            }
            confirmedRef.current?.(sent, account);
            sendClaim();
        }

        function onAccountError({ reason, claim }: { reason: string; claim?: string }) {
            if (claim && !Object.values(claimsRef.current).includes(claim)) return;
            console.warn('Compte pas encore enregistré :', reason);
            sending.current = null; // base indisponible : la partie continue, on réessaie
            clearTimeout(retry.current);
            retry.current = setTimeout(sendClaim, 5000);
        }

        const onConnect = () => { sending.current = null; sendClaim(); };

        socket.on('connect', onConnect);
        socket.on('accounts_info', onAccountsInfo);
        socket.on('account_created', onAccountCreated);
        socket.on('account_error', onAccountError);
        sendClaim();
        return () => {
            clearTimeout(retry.current);
            sending.current = null;
            socket.off('connect', onConnect);
            socket.off('accounts_info', onAccountsInfo);
            socket.off('account_created', onAccountCreated);
            socket.off('account_error', onAccountError);
        };
    }, [sendClaim, updateClaims]);

    // Register account with the server for presence + invite delivery
    useEffect(() => {
        if (!activeAccount || pending) return;
        const send = () => socket.emit('register_account', activeAccount);
        if (socket.connected) send();
        socket.on('connect', send);
        return () => {
            socket.off('connect', send);
            socket.emit('unregister_account');
        };
    }, [activeAccount, pending]);

    // Hydrate accounts from localStorage on mount
    useEffect(() => {
        setAccounts(readAccountsFromStorage());
        setAccountsHydrated(true);
    }, []);

    // Once hydrated (and socket is up), fetch live game info for those accounts
    useEffect(() => {
        if (!accountsHydrated) return;
        const known = accounts.filter(a => claims[accountKey(a)] === undefined);
        if (known.length === 0) {
            setAccountsInfo([]);
            return;
        }
        const send = () => socket.emit('fetch_accounts_info', known);
        if (socket.connected) send();
        else socket.once('connect', send);
        return () => { socket.off('connect', send); };
    }, [accountsHydrated, accounts, claims]);

    const activate = (acc: Account) => {
        setActiveAccount(acc);
        localStorage.setItem(ACTIVE_ACCOUNT_KEY, JSON.stringify(acc));
    };

    const createAccount = () => {
        const trimmed = newPseudoInput.trim().slice(0, 32); // comme sanitizePseudo côté serveur
        if (trimmed.length === 0) return;
        const { account, claim } = newAccount(trimmed, accounts);
        const next = { ...claimsRef.current, [accountKey(account)]: claim };
        try {
            writeClaims(localStorage, next);
            writeAccountsToStorage([...accounts, account]);
        } catch { /* stockage refusé : le compte vit le temps de la page */ }
        updateClaims(next);
        setAccounts(prev => [...prev, account]);
        setNewPseudoInput('');
        try { activate(account); } catch { setActiveAccount(account); }
        toast.success(`Compte ${account.pseudo}#${account.tag} créé`);
        sendClaim();
    };

    const selectAccount = (acc: Account) => {
        activate(acc);
        // Refresh info for this single account so the resume prompt is up to date
        if (claimsRef.current[accountKey(acc)] === undefined) socket.emit('fetch_accounts_info', [acc]);
    };

    const removeAccount = (acc: Account) => {
        const next = accounts.filter(a => accountKey(a) !== accountKey(acc));
        setAccounts(next);
        writeAccountsToStorage(next);
        setAccountsInfo(prev => prev.filter(i => accountKey(i) !== accountKey(acc)));
        if (claimsRef.current[accountKey(acc)] !== undefined) {
            const kept = { ...claimsRef.current };
            delete kept[accountKey(acc)];
            writeClaims(localStorage, kept);
            updateClaims(kept);
        }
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
        pending,
        homeProps: {
            accounts,
            accountsInfo,
            activeAccount,
            accountPending: pending,
            newPseudoInput,
            onNewPseudoChange: setNewPseudoInput,
            onCreateAccount: createAccount,
            onSelectAccount: selectAccount,
            onRemoveAccount: removeAccount,
        },
    };
}

export interface HomeScreenProps extends Omit<NotificationStackProps, 'inGame'>, AccountPickerProps {
    activeAccount: Account | null;
    /** Compte pas encore enregistré au serveur : amis « Hors ligne ». */
    accountPending: boolean;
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
    accountPending,
    newPseudoInput,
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
      <main className="home flex min-h-dvh text-white relative">
        {/* Floating ambient blobs */}
        <div className="pointer-events-none fixed inset-0 -z-10 overflow-hidden">
            <div className={`absolute top-[-10%] left-[-5%] w-[40rem] h-[40rem] rounded-full blur-[120px] animate-float-blob transition-colors duration-500 ${blobTheme}`} />
            <div className="absolute top-[20%] right-[-10%] w-[35rem] h-[35rem] rounded-full bg-violet-500/20 blur-[120px] animate-float-blob" style={{ animationDelay: '-4s' }} />
            <div className="absolute bottom-[-15%] left-[20%] w-[40rem] h-[40rem] rounded-full bg-emerald-500/15 blur-[120px] animate-float-blob" style={{ animationDelay: '-8s' }} />
        </div>

        {/* ── Main content (flex-1, centered) ── */}
        <div className="home-stage flex-1 min-w-0 flex flex-col items-center justify-center">
        <div className={activeAccount ? "home-content" : "home-content welcome"}>
            <div className="brand">
                {!activeAccount && (
                    <div className="brand-board" aria-hidden="true">
                        <span /><span>1</span><span />
                        <span>2</span><span><Bomb /></span><span>1</span>
                        <span /><span><Flag /></span><span />
                    </div>
                )}
                <h1 className="font-black tracking-tighter">
                    DEMINEURS
                </h1>
                <p className="text-violet-200 text-xs mt-2 tracking-[.25em] uppercase font-semibold">Démineur <span className="whitespace-nowrap">Co-op</span></p>
            </div>

            {!activeAccount ? (
                <AccountPicker
                    accounts={accounts}
                    accountsInfo={accountsInfo}
                    newPseudoInput={newPseudoInput}
                    onNewPseudoChange={onNewPseudoChange}
                    onCreateAccount={onCreateAccount}
                    onSelectAccount={onSelectAccount}
                    onResumeGame={onResumeGame}
                    onRemoveAccount={onRemoveAccount}
                />
            ) : (
                /* === ACCOUNT IS SELECTED === */
                <div className="w-full flex flex-col gap-4">
                    {/* Active account badge */}
                    <div className="account-bar w-full flex items-center justify-between glass rounded-2xl px-3 py-2">
                        <div className="flex items-center gap-3 min-w-0">
                            <div className="p-2 rounded-xl bg-cyan-400/10 border border-cyan-300/20">
                                <User className="w-4 h-4 text-cyan-accent" />
                            </div>
                            <div className="min-w-0">
                                <div className="text-[11px] text-slate-400 uppercase tracking-widest">Connecté en tant que</div>
                                <div className="font-bold text-white truncate">
                                    {activeAccount.pseudo}
                                    <span className="font-mono text-slate-400 text-sm ml-0.5">#{activeAccount.tag}</span>
                                </div>
                            </div>
                        </div>
                        <button
                            onClick={onSwitchAccount}
                            className="shrink-0 text-xs font-bold text-slate-300 hover:text-white px-3 py-1.5 rounded-lg hover:bg-white/5 transition-colors"
                        >
                            CHANGER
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
                                                : (resumeInfinite ? 'INFINI' : 'CLASSIQUE')}
                                    </span>
                                    <span className="text-slate-500 mx-1">·</span>
                                    <span>{difficultyLabel(activeAccountInfo.gameDifficulty)}</span>
                                    {isInfiniteMode(activeAccountInfo.gameMode) && activeAccountInfo.gameLevel && (
                                        <>
                                            <span className="text-slate-500 mx-1">·</span>
                                            <span>Niveau {activeAccountInfo.gameLevel}</span>
                                        </>
                                    )}
                                </div>
                            </div>
                            <button
                                onClick={() => onResumeGame(activeAccount, activeAccountInfo.currentRoomId as string)}
                                className={`px-4 py-2 rounded-xl text-xs font-bold bg-gradient-to-r text-slate-950 hover:brightness-110 active:scale-95 transition-all ${resumeStyle.button}`}
                            >
                                REPRENDRE
                            </button>
                        </motion.div>
                    )}

                    {!setupOpen && !hexSetupOpen && !versusSetupOpen ? (
                <div className="mode-list">
                    {/* DÉMINEUR */}
                    <button
                        onClick={() => onOpenSetup(true)}
                        className="mode-card glass-sheen glass-tint-cyan"
                    >
                        <span className="mode-icon"><Bomb /></span>
                        <span className="min-w-0">
                            <strong>DÉMINEUR</strong>
                            <span className="block text-sm text-slate-300">Classique ou Infini · Solo & <span className="whitespace-nowrap">Co-op</span>.</span>
                        </span>
                        <ChevronRight className="size-5" />
                    </button>

                    {/* HEXCELLS MODE */}
                    <button
                        onClick={() => onOpenHexSetup(true)}
                        className="mode-card glass-sheen glass-tint-mint"
                    >
                        <span className="mode-icon"><Hexagon /></span>
                        <span className="min-w-0">
                            <strong>HEXCELLS</strong>
                            <span className="block text-sm text-slate-300">Classique ou Infini · Solo & <span className="whitespace-nowrap">Co-op</span>.</span>
                        </span>
                        <ChevronRight className="size-5" />
                    </button>

                    {/* VERSUS MODE */}
                    <button
                        onClick={() => onOpenVersusSetup(true)}
                        className="mode-card glass-sheen glass-tint-coral"
                    >
                        <span className="mode-icon"><Swords /></span>
                        <span className="min-w-0">
                            <strong>VERSUS</strong>
                            <span className="block text-sm text-slate-300">Duel 1v1 · Plateaux identiques · Manches ou Infini</span>
                        </span>
                        <ChevronRight className="size-5" />
                    </button>

                    {/* JOIN ROOM */}
                    <div className="join-room flex gap-2 w-full">
                        <input
                            type="text"
                            aria-label="Code de la salle"
                            placeholder="Code de la salle"
                            className="flex-1 px-4 py-3 rounded-2xl text-white focus:outline-none focus:border-cyan-300/60 focus:shadow-[0_0_20px_rgba(56,189,248,0.25)] transition-all placeholder:text-slate-500 glass uppercase"
                            onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                        />
                        <button
                            onClick={() => onJoinRoom(joinCode)}
                            className="px-6 py-3 glass glass-sheen text-white rounded-2xl font-bold transition-colors hover:bg-white/10"
                        >
                            REJOINDRE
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
            <aside className="social-panel hidden lg:flex w-[340px] shrink-0 sticky top-0 h-dvh border-l border-white/10 glass-strong flex-col">
                <SocialDrawer
                    isOpen={true}
                    variant="panel"
                    offline={accountPending}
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
                    className="social-trigger lg:hidden fixed bottom-4 left-4 z-30 w-12 h-12 rounded-2xl glass-strong flex items-center justify-center hover:bg-white/[0.08] active:scale-95 transition-all shadow-[0_8px_28px_-8px_rgba(0,0,0,0.6)] border border-white/10"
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
                    offline={accountPending}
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
