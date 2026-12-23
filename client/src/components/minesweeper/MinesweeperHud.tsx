"use client";
import { isInfiniteMode } from '@/utils/theme';
import type { ThemeKey } from '@/utils/types';
import type { Chrono } from '@/utils/chrono';
import MinesweeperChrono from './MinesweeperChrono';
import { ArrowLeft, Check, Copy, Flag as FlagIcon, Heart, Radar, Trophy } from 'lucide-react';

export interface MinesweeperHudProps {
    setupMode: string | null;
    theme?: ThemeKey;
    score: number;
    remainingMines: number;
    scansAvailable: number;
    isScanning: boolean;
    roomId: string;
    copied: boolean;
    hp: number;
    chrono: Chrono;
    onLeaveRoom: () => void;
    onToggleScan: () => void;
    onCopyRoomId: () => void;
}

export default function MinesweeperHud({
    setupMode,
    theme = 'cyan',
    score,
    remainingMines,
    scansAvailable,
    isScanning,
    roomId,
    copied,
    hp,
    chrono,
    onLeaveRoom,
    onToggleScan,
    onCopyRoomId,
}: MinesweeperHudProps) {
    const violet = theme === 'violet';
    const glow = violet ? 'border-violet-400/35 shadow-[0_4px_24px_-8px_rgba(167,139,250,0.45)]' : 'border-slate-600/40 shadow-md shadow-black/40';
    return (
      <header className="mine-hud w-full flex justify-between items-center mb-2 md:mb-5 max-w-7xl mx-auto gap-2 sm:gap-3 sticky md:static top-0 z-30 py-2 md:py-0">

          {/* ── Left HUD Bar ── */}
          <div className={`flex items-stretch bg-slate-900/55 md:bg-slate-900/90 backdrop-blur-md md:backdrop-blur-none rounded-2xl border ${glow} h-[46px] overflow-hidden min-w-0`}>

             {/* MENU */}
             <button
                onClick={onLeaveRoom}
                className="flex items-center gap-2 px-2.5 sm:px-4 text-slate-400 hover:text-slate-100 hover:bg-slate-800 border-r border-slate-700/50 transition-colors"
                title="Retour au menu"
             >
                <ArrowLeft className="w-4 h-4" />
                <span className="hidden sm:inline text-[11px] font-bold tracking-widest uppercase">Menu</span>
             </button>

             {/* Level (hardcore) — amber accent */}
             {isInfiniteMode(setupMode) && (
                 <div className="relative flex items-center gap-2 px-2.5 sm:px-4 border-r border-slate-700/50">
                     <Trophy className={`w-4 h-4 ${violet ? 'text-violet-accent' : 'text-amber-400'}`} />
                     <span className="text-white font-mono font-bold text-sm tabular-nums">{score + 1}</span>
                     <span className="text-slate-500 text-[11px] font-semibold uppercase hidden sm:block">Niv</span>
                     <div className={`absolute bottom-0 left-2 right-2 h-[2px] rounded-full ${violet ? 'bg-violet-400' : 'bg-amber-400'}`} />
                 </div>
             )}

             {/* Mine Counter — rose accent when negative */}
             <div className={`relative flex items-center gap-2 px-2.5 sm:px-4 border-r border-slate-700/50 ${
                 remainingMines < 0 ? 'bg-rose-500/10' : ''
             }`}>
                 <FlagIcon className={`w-3.5 h-3.5 md:w-4 md:h-4 ${remainingMines < 0 ? 'text-rose-400 fill-rose-400' : 'text-rose-400/70 fill-rose-400/30'}`} />
                 <span className={`font-mono font-bold text-xs md:text-sm tabular-nums ${remainingMines < 0 ? 'text-rose-300' : 'text-white'}`}>
                     {remainingMines}
                 </span>
                 {remainingMines < 0 && (
                     <div className="absolute bottom-0 left-2 right-2 h-[2px] rounded-full bg-rose-400" />
                 )}
             </div>

             {/* Chrono — local, démarre au premier clic (cf. utils/chrono.ts) ; tick isolé dans son composant */}
             <MinesweeperChrono chrono={chrono} />

             {/* Scanner — emerald accent when active */}
             <button
                 onClick={() => scansAvailable > 0 && onToggleScan()}
                 disabled={scansAvailable <= 0}
                 title="Scanner une case"
                 aria-pressed={isScanning}
                 className={`relative flex hover:cursor-pointer items-center gap-2 px-2.5 sm:px-4 border-r border-slate-700/50 transition-colors ${
                     isScanning
                         ? 'bg-emerald-500/10 text-emerald-200'
                         : scansAvailable > 0
                             ? 'text-slate-300 hover:text-white hover:bg-slate-800'
                             : 'text-slate-600 cursor-not-allowed'
                 }`}
             >
                 <Radar className={`w-3.5 h-3.5 md:w-4 md:h-4 ${isScanning ? 'text-emerald-400' : scansAvailable > 0 ? 'text-emerald-500/70' : 'text-slate-600'}`} />
                 <span className="font-mono font-bold text-xs md:text-sm tabular-nums">{scansAvailable}</span>
                 {isScanning && (
                     <div className="absolute bottom-0 left-2 right-2 h-[2px] rounded-full bg-emerald-400" />
                 )}
             </button>

             {/* Room ID — visible on every viewport so phones can copy/share */}
             <button
                 onClick={onCopyRoomId}
                 className="flex hover:cursor-pointer items-center justify-center gap-1.5 sm:gap-2 px-2.5 sm:px-4 text-slate-400 hover:text-white hover:bg-slate-800 transition-colors shrink-0"
                 title="Copier le code de la salle"
             >
                 {/* Écrans étroits : pas d'icône (le code reste entier) ; la coche remplace le code après copie. */}
                 {copied
                     ? <Check className="w-4 h-4 text-emerald-400 shrink-0" />
                     : <Copy className="w-4 h-4 shrink-0 max-[399px]:hidden" />
                 }
                 <span className={`font-mono font-bold text-xs sm:text-sm tracking-wider sm:tracking-widest ${copied ? 'max-[399px]:hidden' : ''}`}>{roomId}</span>
             </button>
          </div>

          {/* ── Right: Hearts ── */}
          <div aria-label={`${hp} vies`} role="img" className={`flex items-center gap-1 bg-slate-900/55 md:bg-slate-900/90 backdrop-blur-md md:backdrop-blur-none rounded-2xl border ${glow} h-[46px] px-2.5 sm:px-3.5 shrink-0`}>
              {[...Array(3)].map((_, i) => (
                  <div
                     key={i}
                     className={i < hp ? `heart-wave-${i}` : ''}
                  >
                      <Heart
                         className={`w-3.5 h-3.5 md:w-4 md:h-4 fill-current ${
                             i < hp ? 'text-rose-400' : 'text-slate-700'
                         }`}
                      />
                  </div>
              ))}
              {hp > 3 && (
                  <span className="text-rose-300 font-bold text-[11px] font-mono ml-0.5 px-1 md:px-1.5 py-0.5 rounded bg-rose-500/15">
                      +{hp - 3}
                  </span>
              )}
          </div>

      </header>
    );
}
