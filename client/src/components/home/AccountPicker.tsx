"use client";
import { motion } from 'framer-motion';
import { Play, LogIn, User, UserPlus, X } from 'lucide-react';
import { isInfiniteMode } from '@/utils/theme';
import { Account, AccountInfo } from '@/utils/types';

export interface AccountPickerProps {
    accounts: Account[];
    accountsInfo: AccountInfo[];
    newPseudoInput: string;
    isCreatingAccount: boolean;
    onNewPseudoChange: (val: string) => void;
    onCreateAccount: () => void;
    onSelectAccount: (acc: Account) => void;
    onResumeGame: (acc: Account, roomId: string) => void;
    onRemoveAccount: (acc: Account) => void;
}

function accountKey(a: Account) {
    return `${a.pseudo}#${a.tag}`;
}

export default function AccountPicker({
    accounts,
    accountsInfo,
    newPseudoInput,
    isCreatingAccount,
    onNewPseudoChange,
    onCreateAccount,
    onSelectAccount,
    onResumeGame,
    onRemoveAccount,
}: AccountPickerProps) {
    return (
        /* === ACCOUNT PICKER === */
        <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            className="account-card glass-strong w-full flex flex-col gap-6"
        >
            {accounts.length > 0 && (
                <div className="flex flex-col gap-3">
                    <label className="text-slate-300/70 text-xs font-bold uppercase tracking-[0.2em] ml-1">
                        Vos comptes
                    </label>
                    <div className="flex flex-col gap-2">
                        {accounts.map((acc) => {
                            const info = accountsInfo.find(i => accountKey(i) === accountKey(acc));
                            const hasGame = !!info?.currentRoomId;
                            return (
                                <div
                                    key={accountKey(acc)}
                                    className="saved-account group relative glass rounded-2xl p-3 flex flex-wrap items-center gap-3 hover:bg-white/[0.07] hover:border-white/20 transition-all"
                                >
                                    <div className={`p-2.5 rounded-xl ${hasGame ? 'bg-violet-400/15 border border-violet-300/25' : 'bg-cyan-400/10 border border-cyan-300/20'}`}>
                                        <User className={`w-5 h-5 ${hasGame ? 'text-violet-accent' : 'text-cyan-accent'}`} />
                                    </div>

                                    <div className="flex-1 min-w-0">
                                        <div className="flex items-baseline gap-1">
                                            <span className="font-bold text-white truncate">{acc.pseudo}</span>
                                            <span className="font-mono text-slate-400 text-sm">#{acc.tag}</span>
                                        </div>
                                        {hasGame ? (
                                            <div className="text-xs text-slate-300/80 mt-0.5">
                                                <span className={isInfiniteMode(info?.gameMode) ? 'text-violet-accent font-bold' : 'text-cyan-accent font-bold'}>
                                                    {isInfiniteMode(info?.gameMode) ? 'INFINITE' : 'CLASSIC'}
                                                </span>
                                                <span className="text-slate-500 mx-1">·</span>
                                                <span className="capitalize">{info?.gameDifficulty}</span>
                                                {isInfiniteMode(info?.gameMode) && info.gameLevel && (
                                                    <>
                                                        <span className="text-slate-500 mx-1">·</span>
                                                        <span>Lv {info.gameLevel}</span>
                                                    </>
                                                )}
                                            </div>
                                        ) : (
                                            <div className="text-xs text-slate-500 mt-0.5">Aucune partie active</div>
                                        )}
                                    </div>

                                    <div className="flex items-center gap-1 ml-auto">
                                        {hasGame && info?.currentRoomId && (
                                            <button
                                                onClick={() => onResumeGame(acc, info.currentRoomId as string)}
                                                className="px-3 py-1.5 rounded-xl text-xs font-bold bg-gradient-to-r from-violet-300 to-fuchsia-300 text-slate-950 hover:brightness-110 active:scale-95 transition-all shadow-[0_0_14px_rgba(167,139,250,0.4)] flex items-center gap-1"
                                                title="Reprendre la partie"
                                            >
                                                <Play className="w-3 h-3" /> RESUME
                                            </button>
                                        )}
                                        <button
                                            onClick={() => onSelectAccount(acc)}
                                            className="px-3 py-1.5 rounded-xl text-xs font-bold bg-gradient-to-r from-cyan-300 to-sky-300 text-slate-950 hover:brightness-110 active:scale-95 transition-all shadow-[0_0_14px_rgba(56,189,248,0.4)] flex items-center gap-1"
                                            title="Utiliser ce compte"
                                        >
                                            <LogIn className="w-3 h-3" /> SELECT
                                        </button>
                                        <button
                                            onClick={() => onRemoveAccount(acc)}
                                            className="grid place-items-center rounded-lg text-slate-500 hover:text-rose-300 hover:bg-rose-500/10 transition-colors"
                                            title="Supprimer de cet appareil"
                                        >
                                            <X className="w-4 h-4" />
                                        </button>
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                </div>
            )}

            {/* CREATE NEW ACCOUNT */}
            <div className="flex flex-col gap-3">
                <label htmlFor="account-pseudo" className="text-xl font-bold tracking-tight">
                    {accounts.length > 0 ? 'Ou créer un nouveau compte' : 'Créer votre premier compte'}
                </label>
                <div className="flex flex-col gap-3">
                    <input
                        type="text"
                        id="account-pseudo"
                        aria-label="Pseudo"
                        aria-describedby="pseudo-help"
                        placeholder="Pseudo"
                        value={newPseudoInput}
                        onChange={(e) => onNewPseudoChange(e.target.value.slice(0, 32))}
                        onKeyDown={(e) => e.key === 'Enter' && newPseudoInput.trim().length > 0 && onCreateAccount()}
                        disabled={isCreatingAccount}
                        className="flex-1 px-4 py-3 rounded-2xl text-white focus:outline-none focus:border-cyan-300/60 focus:shadow-[0_0_20px_rgba(56,189,248,0.25)] transition-all placeholder:text-slate-500 glass"
                    />
                    <button
                        onClick={onCreateAccount}
                        disabled={newPseudoInput.trim().length === 0 || isCreatingAccount}
                        className={`px-5 py-3 rounded-2xl font-bold transition-all min-w-[120px] glass-sheen flex items-center justify-center gap-2 ${
                            newPseudoInput.trim().length > 0 && !isCreatingAccount
                                ? 'bg-gradient-to-r from-cyan-300 to-violet-300 text-slate-950 shadow-[0_0_25px_rgba(56,189,248,0.4)] hover:brightness-110'
                                : 'bg-violet-400/15 border border-violet-300/20 text-violet-200 cursor-not-allowed'
                        }`}
                    >
                        <UserPlus className="w-4 h-4" />
                        {isCreatingAccount ? '...' : 'CREATE'}
                    </button>
                </div>
                <p id="pseudo-help" className="text-sm text-slate-400 leading-relaxed">
                    Un tag #XXXX est généré automatiquement. Plusieurs comptes peuvent partager le même pseudo — le #tag les rend uniques.
                </p>
            </div>
        </motion.div>
    );
}
