"use client";
import { motion, AnimatePresence } from 'framer-motion';
import { Activity, Check, Hexagon, MailPlus, Swords, UserPlus, X } from 'lucide-react';
import { IncomingFriendRequest, IncomingJoinRequest, IncomingRoomInvite, ThemeKey } from '@/utils/types';
import { themeFor, isInfiniteMode } from '@/utils/theme';

const INVITE_STYLES: Record<ThemeKey, { tint: string; border: string; shadow: string; icon: string; badge: string; text: string }> = {
    mint: { tint: 'glass-tint-mint', border: 'border-emerald-300/25', shadow: 'shadow-[0_10px_30px_-10px_rgba(52,211,153,0.5)]', icon: 'bg-emerald-400/15 border-emerald-300/25', badge: 'bg-emerald-400/15 text-emerald-200 border-emerald-300/30', text: 'text-mint-accent' },
    amber: { tint: 'glass-tint-amber', border: 'border-amber-300/25', shadow: 'shadow-[0_10px_30px_-10px_rgba(251,191,36,0.5)]', icon: 'bg-amber-400/15 border-amber-300/25', badge: 'bg-amber-400/15 text-amber-200 border-amber-300/30', text: 'text-amber-accent' },
    cyan: { tint: 'glass-tint-cyan', border: 'border-cyan-300/25', shadow: 'shadow-[0_10px_30px_-10px_rgba(56,189,248,0.5)]', icon: 'bg-cyan-400/15 border-cyan-300/25', badge: 'bg-cyan-400/15 text-cyan-200 border-cyan-300/30', text: 'text-cyan-accent' },
    violet: { tint: 'glass-tint-violet', border: 'border-violet-300/25', shadow: 'shadow-[0_10px_30px_-10px_rgba(167,139,250,0.5)]', icon: 'bg-violet-400/15 border-violet-300/25', badge: 'bg-violet-400/15 text-violet-200 border-violet-300/30', text: 'text-violet-accent' },
    coral: { tint: 'glass-tint-coral', border: 'border-rose-300/25', shadow: 'shadow-[0_10px_30px_-10px_rgba(251,113,133,0.5)]', icon: 'bg-rose-400/15 border-rose-300/25', badge: 'bg-rose-400/15 text-rose-200 border-rose-300/30', text: 'text-coral-accent' },
};

export interface NotificationStackProps {
    inGame: boolean;
    incomingFriendRequests: IncomingFriendRequest[];
    incomingRequests: IncomingJoinRequest[];
    onAcceptFriend: (req: IncomingFriendRequest) => void;
    onDeclineFriend: (req: IncomingFriendRequest) => void;
    onAcceptJoin: (req: IncomingJoinRequest) => void;
    onDeclineJoin: (req: IncomingJoinRequest) => void;
    incomingInvites?: IncomingRoomInvite[];
    onAcceptInvite?: (inv: IncomingRoomInvite) => void;
    onDeclineInvite?: (inv: IncomingRoomInvite) => void;
}

// Top-right corner: combined notification stack (friend + join requests)
export default function NotificationStack({
    inGame,
    incomingFriendRequests,
    incomingRequests,
    onAcceptFriend,
    onDeclineFriend,
    onAcceptJoin,
    onDeclineJoin,
    incomingInvites = [],
    onAcceptInvite,
    onDeclineInvite,
}: NotificationStackProps) {
    if (incomingFriendRequests.length === 0 && incomingRequests.length === 0 && incomingInvites.length === 0) return null;
    // En jeu : sur tactile, au-dessus des commandes basses (.notif-ingame, globals.css) pour ne pas couvrir le plateau.
    const positionClass = inGame ? "notif-ingame fixed right-4 z-[60]" : "fixed top-[calc(1rem+env(safe-area-inset-top))] right-4 z-[60]";
    const friendCardClass = inGame
      ? "glass-strong glass-tint-cyan rounded-2xl p-3 flex items-center gap-2 shadow-[0_10px_30px_-10px_rgba(56,189,248,0.5)] border border-cyan-300/25"
      : "bg-slate-900 rounded-2xl p-3 flex items-center gap-2 shadow-[0_10px_30px_-10px_rgba(56,189,248,0.5)] border border-cyan-300/25";
    const joinCardClass = inGame
      ? "glass-strong glass-tint-violet rounded-2xl p-3 flex items-center gap-2 shadow-[0_10px_30px_-10px_rgba(167,139,250,0.5)] border border-violet-300/25"
      : "bg-slate-900 rounded-2xl p-3 flex items-center gap-2 shadow-[0_10px_30px_-10px_rgba(167,139,250,0.5)] border border-violet-300/25";
    return (
      <div className={`${positionClass} flex flex-col gap-2 max-w-[320px] w-[min(320px,calc(100vw-2rem))]`}>
          <AnimatePresence>
              {incomingFriendRequests.map((req) => (
                  <motion.div
                      key={`fr-${req.fromPseudo}#${req.fromTag}-${req.receivedAt}`}
                      initial={{ opacity: 0, x: 20, scale: 0.95 }}
                      animate={{ opacity: 1, x: 0, scale: 1 }}
                      exit={{ opacity: 0, x: 20, scale: 0.95 }}
                      className={friendCardClass}
                  >
                      <div className="p-2 rounded-lg bg-cyan-400/15 border border-cyan-300/25 shrink-0">
                          <UserPlus className="w-4 h-4 text-cyan-accent" />
                      </div>
                      <div className="flex-1 min-w-0">
                          <div className="text-[11px] text-slate-400 uppercase tracking-wider font-semibold">Demande d&apos;ami</div>
                          <div className="text-sm font-bold text-white truncate">
                              {req.fromPseudo}<span className="font-mono text-slate-400 text-xs">#{req.fromTag}</span>
                          </div>
                      </div>
                      <button
                          onClick={() => onAcceptFriend(req)}
                          className="px-2 py-1.5 rounded-lg text-[11px] font-bold bg-gradient-to-r from-emerald-300 to-teal-300 text-slate-950 hover:brightness-110 active:scale-95 transition-all shadow-[0_0_10px_rgba(52,211,153,0.4)]"
                          title="Accepter"
                      >
                          <Check className="w-3.5 h-3.5" />
                      </button>
                      <button
                          onClick={() => onDeclineFriend(req)}
                          className="px-2 py-1.5 rounded-lg text-[11px] font-bold glass text-slate-300 hover:text-white hover:bg-white/10 transition-all"
                          title="Refuser"
                      >
                          <X className="w-3.5 h-3.5" />
                      </button>
                  </motion.div>
              ))}
              {incomingRequests.map((req) => (
                  <motion.div
                      key={`jr-${req.fromPseudo}#${req.fromTag}-${req.receivedAt}`}
                      initial={{ opacity: 0, x: 20, scale: 0.95 }}
                      animate={{ opacity: 1, x: 0, scale: 1 }}
                      exit={{ opacity: 0, x: 20, scale: 0.95 }}
                      className={joinCardClass}
                  >
                      <div className="p-2 rounded-lg bg-violet-400/15 border border-violet-300/25 shrink-0">
                          <MailPlus className="w-4 h-4 text-violet-accent" />
                      </div>
                      <div className="flex-1 min-w-0">
                          <div className="text-[11px] text-slate-400 uppercase tracking-wider font-semibold">Demande de rejoindre</div>
                          <div className="text-sm font-bold text-white truncate">
                              {req.fromPseudo}<span className="font-mono text-slate-400 text-xs">#{req.fromTag}</span>
                          </div>
                      </div>
                      <button
                          onClick={() => onAcceptJoin(req)}
                          className="px-2 py-1.5 rounded-lg text-[11px] font-bold bg-gradient-to-r from-emerald-300 to-teal-300 text-slate-950 hover:brightness-110 active:scale-95 transition-all shadow-[0_0_10px_rgba(52,211,153,0.4)]"
                          title="Accepter"
                      >
                          <Check className="w-3.5 h-3.5" />
                      </button>
                      <button
                          onClick={() => onDeclineJoin(req)}
                          className="px-2 py-1.5 rounded-lg text-[11px] font-bold glass text-slate-300 hover:text-white hover:bg-white/10 transition-all"
                          title="Refuser"
                      >
                          <X className="w-3.5 h-3.5" />
                      </button>
                  </motion.div>
              ))}
              {incomingInvites.map((inv) => {
                  const infinite = isInfiniteMode(inv.mode);
                  const st = INVITE_STYLES[themeFor(inv.gameType, infinite ? 'infinite' : 'classic', inv.roomKind)];
                  const label = inv.roomKind === 'versus'
                      ? 'Versus'
                      : `${inv.gameType === 'hexcells' ? 'Hexcells' : 'Démineur'}${infinite ? ' · Infini' : ''}`;
                  const Icon = inv.roomKind === 'versus' ? Swords : inv.gameType === 'hexcells' ? Hexagon : Activity;
                  const cardClass = `${inGame ? `glass-strong ${st.tint}` : 'bg-slate-900'} rounded-2xl p-3 flex items-center gap-2 ${st.shadow} border ${st.border}`;
                  return (
                      <motion.div
                          key={`inv-${inv.fromPseudo}#${inv.fromTag}-${inv.roomId}-${inv.receivedAt}`}
                          initial={{ opacity: 0, x: 20, scale: 0.95 }}
                          animate={{ opacity: 1, x: 0, scale: 1 }}
                          exit={{ opacity: 0, x: 20, scale: 0.95 }}
                          className={cardClass}
                      >
                          <div className={`p-2 rounded-lg border shrink-0 ${st.icon}`}>
                              <Icon className={`w-4 h-4 ${st.text}`} />
                          </div>
                          <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="text-[11px] text-slate-400 uppercase tracking-wider font-semibold">Invitation</span>
                                  <span className={`px-1.5 py-0.5 rounded-md text-[11px] font-bold border ${st.badge}`}>{label}</span>
                              </div>
                              <div className="text-sm font-bold text-white truncate">
                                  {inv.fromPseudo}<span className="font-mono text-slate-400 text-xs">#{inv.fromTag}</span>
                              </div>
                          </div>
                          <button
                              onClick={() => onAcceptInvite?.(inv)}
                              className="px-2 py-1.5 rounded-lg text-[11px] font-bold bg-gradient-to-r from-emerald-300 to-teal-300 text-slate-950 hover:brightness-110 active:scale-95 transition-all shadow-[0_0_10px_rgba(52,211,153,0.4)]"
                              title="Accepter"
                          >
                              <Check className="w-3.5 h-3.5" />
                          </button>
                          <button
                              onClick={() => onDeclineInvite?.(inv)}
                              className="px-2 py-1.5 rounded-lg text-[11px] font-bold glass text-slate-300 hover:text-white hover:bg-white/10 transition-all"
                              title="Refuser"
                          >
                              <X className="w-3.5 h-3.5" />
                          </button>
                      </motion.div>
                  );
              })}
          </AnimatePresence>
      </div>
    );
}
