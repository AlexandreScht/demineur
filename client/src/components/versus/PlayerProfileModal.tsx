"use client";
import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Check, Loader2, User, UserPlus, X } from 'lucide-react';
import { socket } from '@/utils/socket';
import type { Account, Friend, VersusPlayer } from '@/utils/types';

type Status = 'idle' | 'sending' | 'sent' | 'friends';

const RESPONSE_TIMEOUT_MS = 8000;

// Server `friend_error` reasons (social.js) -> French; unknown reasons are shown as-is
const FRIEND_ERRORS: Record<string, string> = {
    'Not logged in': 'Connecte-toi pour ajouter des amis',
    'Invalid friend identifier': 'Identifiant invalide',
    "Can't add yourself": 'Vous ne pouvez pas vous ajouter vous-même',
    'Too many requests, slow down': 'Trop de demandes, réessayez dans un instant',
    'Account not found': 'Compte introuvable',
    'Server error': 'Erreur du serveur, réessayez',
};

const isGuestKey = (accountKey: string) => accountKey.startsWith('anon:');

interface DialogProps {
    player: VersusPlayer;
    activeAccount: Account | null;
    alreadyRequested: boolean;
    onRequested: (accountKey: string) => void;
    onClose: () => void;
}

function ProfileDialog({ player, activeAccount, alreadyRequested, onRequested, onClose }: DialogProps) {
    const guestOpponent = isGuestKey(player.accountKey);
    const iAmGuest = !activeAccount;
    const canInvite = !guestOpponent && !iAmGuest;

    // 'sent' comes from the lobby (alreadyRequested), the rest is local to this dialog
    const [local, setLocal] = useState<Exclude<Status, 'sent'>>('idle');
    const [error, setError] = useState<string | null>(null);
    const awaiting = useRef(false);
    const status: Status = local === 'friends' ? 'friends' : alreadyRequested ? 'sent' : local;

    // Latest callbacks, so socket listeners are not re-registered on every parent render
    const callbacks = useRef({ onRequested, onClose });
    useEffect(() => { callbacks.current = { onRequested, onClose }; });

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') callbacks.current.onClose(); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, []);

    useEffect(() => {
        if (!canInvite) return;
        const isTarget = (pseudo?: string, tag?: string) => pseudo === player.pseudo && tag === player.tag;

        function onFriendsList(list: Friend[]) {
            if (list?.some(f => isTarget(f.pseudo, f.tag))) setLocal('friends');
        }
        function onFriendAdded({ pseudo, tag }: { pseudo: string; tag: string }) {
            if (!isTarget(pseudo, tag)) return;
            awaiting.current = false;
            setError(null);
            setLocal('friends');
        }
        function onFriendRequestSent({ friendPseudo, friendTag }: { friendPseudo: string; friendTag: string }) {
            if (!isTarget(friendPseudo, friendTag)) return;
            awaiting.current = false;
            setError(null);
            setLocal('idle');
            callbacks.current.onRequested(player.accountKey);
        }
        function onFriendError({ reason }: { reason?: string }) {
            if (!awaiting.current) return;
            awaiting.current = false;
            if (reason === 'Already in your list') { setError(null); setLocal('friends'); return; }
            if (reason === 'Request already pending') {
                setError(null);
                setLocal('idle');
                callbacks.current.onRequested(player.accountKey);
                return;
            }
            setLocal('idle');
            setError((reason && FRIEND_ERRORS[reason]) || reason || 'Envoi impossible');
        }

        socket.on('friends_list', onFriendsList);
        socket.on('friend_added', onFriendAdded);
        socket.on('friend_request_sent', onFriendRequestSent);
        socket.on('friend_error', onFriendError);
        socket.emit('fetch_friends');
        return () => {
            socket.off('friends_list', onFriendsList);
            socket.off('friend_added', onFriendAdded);
            socket.off('friend_request_sent', onFriendRequestSent);
            socket.off('friend_error', onFriendError);
        };
    }, [canInvite, player.pseudo, player.tag, player.accountKey]);

    // No server answer (e.g. connection lost): give the button back
    useEffect(() => {
        if (status !== 'sending') return;
        const t = setTimeout(() => {
            awaiting.current = false;
            setLocal('idle');
            setError('Pas de réponse du serveur, réessayez');
        }, RESPONSE_TIMEOUT_MS);
        return () => clearTimeout(t);
    }, [status]);

    const invite = () => {
        if (!canInvite || status !== 'idle') return;
        if (!socket.connected) { setError('Connexion au serveur perdue'); return; }
        setError(null);
        awaiting.current = true;
        setLocal('sending');
        socket.emit('send_friend_request', { friendPseudo: player.pseudo, friendTag: player.tag });
    };

    const buttonDisabled = !canInvite || status !== 'idle';
    const buttonClass = status === 'idle' && canInvite
        ? 'bg-linear-to-r from-rose-400 to-pink-400 text-slate-950 hover:brightness-110 active:scale-[0.98] shadow-[0_10px_40px_-10px_rgba(251,113,133,0.6)]'
        : status === 'sent' || status === 'friends'
            ? 'glass text-emerald-200 cursor-default'
            : 'glass text-slate-500 cursor-not-allowed';

    return (
        <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="result-overlay fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-md p-4"
        >
            <motion.div
                role="dialog"
                aria-modal="true"
                aria-label={`Profil de ${player.pseudo}`}
                initial={{ scale: 0.9, y: 20 }}
                animate={{ scale: 1, y: 0 }}
                exit={{ scale: 0.95, y: 10 }}
                onClick={(e) => e.stopPropagation()}
                className="glass-strong glass-tint-coral relative p-5 md:p-6 rounded-3xl max-w-sm w-full flex flex-col gap-4"
                style={{ boxShadow: '0 30px 80px -20px rgba(0,0,0,0.7), 0 0 60px -10px rgba(251,113,133,0.45)' }}
            >
                <button
                    type="button"
                    onClick={onClose}
                    aria-label="Fermer"
                    className="absolute top-3 right-3 p-2 rounded-lg text-slate-400 hover:text-white hover:bg-white/5 transition-colors"
                >
                    <X className="w-5 h-5" />
                </button>

                <div className="flex items-center gap-3 min-w-0 pr-8">
                    <div className="p-2.5 rounded-xl bg-rose-400/15 border border-rose-300/30 text-coral-accent shrink-0 [&>svg]:w-5 [&>svg]:h-5">
                        <User />
                    </div>
                    <div className="min-w-0">
                        <div className="text-base font-bold text-white truncate">
                            {player.pseudo}
                            {!guestOpponent && (
                                <span className="font-mono text-slate-400 text-xs font-normal">#{player.tag}</span>
                            )}
                        </div>
                        <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
                            <span className={`w-2 h-2 rounded-full shrink-0 ${player.connected ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]' : 'bg-slate-500'}`} />
                            {player.connected ? 'Connecté' : 'Déconnecté'}
                        </div>
                    </div>
                </div>

                {guestOpponent ? (
                    <p className="glass rounded-xl px-3 py-2.5 text-sm text-slate-300">
                        <span className="font-bold text-slate-100">Joueur invité</span>
                        {' '}— sans compte, il ne peut pas être ajouté en ami.
                    </p>
                ) : (
                    <div className="flex flex-col gap-2">
                        <button
                            type="button"
                            onClick={invite}
                            disabled={buttonDisabled}
                            className={`w-full py-3 rounded-2xl font-bold text-sm flex items-center justify-center gap-2 transition-all ${buttonClass}`}
                        >
                            {status === 'sending' ? (
                                <Loader2 className="w-4 h-4 animate-spin" />
                            ) : status === 'sent' || status === 'friends' ? (
                                <Check className="w-4 h-4" />
                            ) : (
                                <UserPlus className="w-4 h-4" />
                            )}
                            {status === 'sent'
                                ? 'Demande envoyée'
                                : status === 'friends'
                                    ? 'Déjà ami'
                                    : 'Inviter en ami'}
                        </button>
                        {iAmGuest && (
                            <p className="text-center text-xs text-slate-400">Connecte-toi pour ajouter des amis</p>
                        )}
                        {error && (
                            <p role="alert" className="text-center text-xs text-rose-300">{error}</p>
                        )}
                    </div>
                )}
            </motion.div>
        </motion.div>
    );
}

export interface PlayerProfileModalProps {
    /** Player to show; null = closed */
    player: VersusPlayer | null;
    activeAccount: Account | null;
    /** A friend request to this player was already sent from this lobby */
    alreadyRequested: boolean;
    onRequested: (accountKey: string) => void;
    onClose: () => void;
}

export default function PlayerProfileModal({
    player,
    activeAccount,
    alreadyRequested,
    onRequested,
    onClose,
}: PlayerProfileModalProps) {
    return (
        <AnimatePresence>
            {player && (
                <ProfileDialog
                    key={player.accountKey}
                    player={player}
                    activeAccount={activeAccount}
                    alreadyRequested={alreadyRequested}
                    onRequested={onRequested}
                    onClose={onClose}
                />
            )}
        </AnimatePresence>
    );
}
