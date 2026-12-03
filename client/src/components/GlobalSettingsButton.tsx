"use client";
import { useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { SlidersHorizontal, Map as MapIcon } from 'lucide-react';
import { useSessionStore } from '@/store/session';

export default function GlobalSettingsButton() {
    const showMinimap = useSessionStore((s) => s.showMinimap);
    const toggleMinimap = useSessionStore((s) => s.toggleMinimap);
    const hydrateSettings = useSessionStore((s) => s.hydrateSettings);
    const [open, setOpen] = useState(false);
    const containerRef = useRef<HTMLDivElement>(null);

    // Hydrate persisted settings after mount only (avoids SSR mismatch)
    useEffect(() => {
        hydrateSettings();
    }, [hydrateSettings]);

    // Close on outside click or Escape
    useEffect(() => {
        if (!open) return;
        const onPointerDown = (e: PointerEvent) => {
            if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
                setOpen(false);
            }
        };
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setOpen(false);
        };
        document.addEventListener('pointerdown', onPointerDown);
        document.addEventListener('keydown', onKeyDown);
        return () => {
            document.removeEventListener('pointerdown', onPointerDown);
            document.removeEventListener('keydown', onKeyDown);
        };
    }, [open]);

    // Desktop only (still mounted on phones, which have the in-game minimap button):
    // hiding it keeps the persisted settings hydrated.
    return (
        <div
            ref={containerRef}
            className="fixed bottom-4 right-4 z-[70] hidden md:flex flex-col items-end gap-2"
            style={{
                marginBottom: 'env(safe-area-inset-bottom)',
                marginRight: 'env(safe-area-inset-right)',
            }}
        >
            <AnimatePresence>
                {open && (
                    <motion.div
                        key="settings-panel"
                        initial={{ opacity: 0, y: 10, scale: 0.95 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={{ opacity: 0, y: 10, scale: 0.95 }}
                        transition={{ duration: 0.15 }}
                        role="dialog"
                        aria-label="Paramètres"
                        className="glass-strong rounded-2xl p-3 w-[min(260px,calc(100vw-2rem))] border border-cyan-300/25 shadow-[0_10px_30px_-10px_rgba(56,189,248,0.5)]"
                    >
                        <div className="text-[11px] text-slate-400 uppercase tracking-wider font-semibold mb-2 ml-1">
                            Paramètres
                        </div>
                        <div className="flex items-center gap-3 glass-soft rounded-xl p-2.5">
                            <div className="p-2 rounded-lg bg-cyan-400/10 border border-cyan-300/20 shrink-0">
                                <MapIcon className="w-4 h-4 text-cyan-accent" />
                            </div>
                            <div className="flex-1 min-w-0">
                                <div className="text-sm font-bold text-white truncate">Carte (Minimap)</div>
                                <div className="text-[11px] text-slate-400">Afficher sur desktop &amp; mobile</div>
                            </div>
                            <button
                                type="button"
                                role="switch"
                                aria-checked={showMinimap}
                                aria-label="Carte (Minimap)"
                                onClick={toggleMinimap}
                                className={`relative w-12 h-7 rounded-full transition-all border shrink-0 ${
                                    showMinimap
                                        ? 'bg-linear-to-r from-cyan-400 to-violet-400 border-white/20 shadow-[0_0_12px_rgba(56,189,248,0.5)]'
                                        : 'bg-white/10 border-white/15'
                                }`}
                            >
                                <div className={`absolute top-1 left-1 w-5 h-5 rounded-full bg-white transition-transform shadow-md ${
                                    showMinimap ? 'translate-x-5' : 'translate-x-0'
                                }`} />
                            </button>
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>

            <button
                type="button"
                onClick={() => setOpen((o) => !o)}
                aria-label="Paramètres"
                aria-expanded={open}
                title="Paramètres"
                className={`w-10 h-10 md:w-12 md:h-12 rounded-xl md:rounded-2xl glass-strong flex items-center justify-center hover:bg-white/[0.08] active:scale-95 transition-all shadow-[0_8px_28px_-8px_rgba(0,0,0,0.6)] border ${
                    open ? 'border-cyan-300/40 shadow-[0_0_18px_rgba(56,189,248,0.35)]' : 'border-white/10'
                }`}
            >
                <SlidersHorizontal className="w-5 h-5 text-cyan-accent" />
            </button>
        </div>
    );
}
