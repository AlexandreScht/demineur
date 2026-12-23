"use client";
import { motion } from 'framer-motion';
import { ReactNode, useLayoutEffect } from 'react';
import { ThemeKey } from '@/utils/types';

interface GameContainerProps {
  isExploding: boolean;
  children: ReactNode;
  difficulty?: string;
  theme?: ThemeKey;
}

const GameContainer = ({ isExploding, children, difficulty, theme = 'cyan' }: GameContainerProps) => {
  // La partie démarre en haut de page : le défilement de l'écran de réglage ne doit pas cacher le HUD.
  useLayoutEffect(() => { window.scrollTo(0, 0); }, []);

  return (
    <motion.div
      data-theme={theme}
      // Explicit rest target: an empty target froze the shake mid-way (shifted shell, 1px page scroll).
      animate={isExploding ? { x: [-10, 10, -10, 10, 0], y: [-5, 5, -5, 5, 0] } : { x: 0, y: 0 }}
      transition={{ duration: 0.5 }}
      className={`game-shell theme-root min-h-dvh text-white flex flex-col items-center justify-start pt-3 pb-6 px-1 md:pt-8 md:pb-16 md:px-6 relative ${isExploding ? 'overflow-hidden' : ''}`}
    >
      {/* Floating ambient blobs */}
      <div className="pointer-events-none fixed inset-0 -z-10 overflow-hidden">
        <div
          className="absolute top-[-10%] left-[-5%] w-[40rem] h-[40rem] rounded-full blur-[120px] animate-float-blob"
          style={{ backgroundColor: 'color-mix(in srgb, var(--accent) 16%, transparent)' }}
        />
        <div className="absolute top-[30%] right-[-10%] w-[35rem] h-[35rem] rounded-full bg-violet-500/15 blur-[120px] animate-float-blob" style={{ animationDelay: '-4s' }} />
        <div className="absolute bottom-[-15%] left-[20%] w-[40rem] h-[40rem] rounded-full bg-emerald-500/10 blur-[120px] animate-float-blob" style={{ animationDelay: '-8s' }} />
      </div>

      {isExploding && (
        <div className="absolute inset-0 bg-rose-500/20 z-0 pointer-events-none animate-pulse" />
      )}
      <div className={`game-column z-10 w-full flex flex-col items-center ${difficulty === 'hardcore' ? 'max-w-[95vw]' : 'max-w-7xl'}`}>
        {children}
      </div>
    </motion.div>
  );
};

export default GameContainer;
