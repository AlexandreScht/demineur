"use client";
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Clock } from 'lucide-react';
import { chronoElapsedMs, chronoNextTickMs, formatChrono, type Chrono } from '@/utils/chrono';

/**
 * Cellule « temps de jeu » du HUD. Le tick d'une seconde vit ici et nulle part ailleurs : seul ce
 * composant se re-rend, ni la page ni la grille (l'état du chrono est dans un store externe).
 */
export default function MinesweeperChrono({ chrono }: { chrono: Chrono }) {
    const state = useSyncExternalStore(chrono.subscribe, chrono.getState, chrono.getState);
    // Dernier instant lu par le tick. Un instant plus ancien que le départ donne 00:00 (le temps est borné à 0).
    const [now, setNow] = useState(() => Date.now());

    useEffect(() => {
        if (state.status !== 'running') return;
        let timer: ReturnType<typeof setTimeout>;
        const schedule = () => {
            // Visé sur la prochaine seconde du chrono (et non +1000 ms) : pas de dérive, pas d'affichage en retard.
            timer = setTimeout(() => { setNow(Date.now()); schedule(); }, chronoNextTickMs(state, Date.now()) ?? 1000);
        };
        schedule();
        return () => clearTimeout(timer);
    }, [state]);

    return (
        <div
            role="timer"
            aria-label="Temps de jeu"
            title="Temps de jeu"
            className="flex items-center gap-1.5 md:gap-2 px-2 sm:px-4 border-r border-slate-700/50"
        >
            {/* Mobile : l'icône disparaît pour laisser sa place au code de salle, comme le libellé « Menu ». */}
            <Clock className="hidden sm:block w-3.5 h-3.5 md:w-4 md:h-4 text-cyan-400/70" />
            <span className="font-mono font-bold text-xs md:text-sm tabular-nums text-cyan-300">
                {formatChrono(chronoElapsedMs(state, now))}
            </span>
        </div>
    );
}
