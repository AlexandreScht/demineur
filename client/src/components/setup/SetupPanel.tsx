"use client";
import { motion } from 'framer-motion';
import type { ReactNode } from 'react';
import type { ThemeKey } from '@/utils/types';

interface SetupPanelProps {
    theme: ThemeKey;
    icon: ReactNode;
    title: string;
    subtitle?: string;
    onCancel: () => void;
    children: ReactNode;
    className?: string;
}

export default function SetupPanel({ theme, icon, title, subtitle, onCancel, children, className = '' }: SetupPanelProps) {
    return (
        <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            data-theme={theme}
            className={`setup-panel theme-root w-full glass-strong p-3 sm:p-5 md:p-8 rounded-2xl md:rounded-3xl flex flex-col gap-4 md:gap-6 relative overflow-hidden ${className}`}
            style={{
                borderColor: 'color-mix(in srgb, var(--accent) 28%, rgba(255,255,255,0.12))',
                boxShadow: '0 20px 60px -15px rgba(0,0,0,0.6), 0 0 40px -14px color-mix(in srgb, var(--accent) 35%, transparent)',
            }}
        >
            <div className="flex justify-between items-center border-b border-white/10 pb-3 gap-2">
                <div className="flex items-center gap-3 min-w-0">
                    <div
                        className="p-2 rounded-xl border shrink-0 [&>svg]:w-5 [&>svg]:h-5"
                        style={{
                            color: 'var(--accent-soft)',
                            background: 'color-mix(in srgb, var(--accent) 14%, transparent)',
                            borderColor: 'color-mix(in srgb, var(--accent) 30%, transparent)',
                        }}
                    >
                        {icon}
                    </div>
                    <div className="min-w-0">
                        <h2 className="text-lg sm:text-2xl font-bold text-white leading-tight">{title}</h2>
                        {subtitle && <p className="text-slate-400 text-xs mt-0.5">{subtitle}</p>}
                    </div>
                </div>
                <button onClick={onCancel} className="text-slate-300 hover:text-white text-sm rounded-xl px-2 bg-white/5 hover:bg-white/10 shrink-0">
                    Annuler
                </button>
            </div>
            {children}
        </motion.div>
    );
}
