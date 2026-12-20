"use client";
import { useConnection } from '@/utils/useConnection';
import { connectionLabel, connectionLevel, type ConnectionLevel } from '@/utils/connectionStatus';

const DOT: Record<ConnectionLevel, string> = {
    good: 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.7)]',
    warn: 'bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.7)]',
    bad: 'bg-rose-400 shadow-[0_0_8px_rgba(251,113,133,0.7)]',
    offline: 'bg-rose-500 shadow-[0_0_8px_rgba(244,63,94,0.8)] animate-pulse',
    unknown: 'bg-slate-500',
};

/** Pastille de connexion au serveur : vert < 150 ms, ambre < 400 ms, rouge au-delà, hors ligne. */
export default function ConnectionBadge() {
    const state = useConnection();
    const level = connectionLevel(state);
    const label = connectionLabel(state);
    // Mobile : pas de place pour le texte ; la pastille n'apparaît que si la connexion se dégrade.
    const showDotOnMobile = level === 'warn' || level === 'bad' || level === 'offline';

    return (
        <>
            <div
                role="status"
                aria-label={`Serveur : ${label}`}
                className="connection hidden md:flex fixed bottom-6 right-20 text-xs text-slate-200 items-center gap-2 glass px-3 py-1.5 rounded-full"
            >
                <span className={`w-2 h-2 rounded-full ${DOT[level]}`} />
                Serveur : {label}
            </div>
            {showDotOnMobile && (
                <span
                    role="status"
                    aria-label={`Serveur : ${label}`}
                    className={`md:hidden fixed z-40 ring-2 ring-slate-950 w-3 h-3 rounded-full pointer-events-none ${DOT[level]}`}
                    // À cheval sur le coin haut droit du HUD, comme un badge : ne couvre ni ses commandes ni le plateau.
                    style={{ top: 'max(2px, env(safe-area-inset-top))', right: 'max(2px, env(safe-area-inset-right))' }}
                />
            )}
        </>
    );
}
