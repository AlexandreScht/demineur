"use client";
import { useRef } from 'react';
import type { MouseEvent, PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { Flag, HelpCircle, X } from 'lucide-react';
import { cn } from '@/utils/cn';
import { placeMenu, type CellMark } from '@/utils/gestures';
import type { MarkMenu } from '@/utils/useCellGestures';

const SIZE = { width: 210, height: 66 };

const ITEMS = [
    { mark: 1, label: 'Drapeau', Icon: Flag, color: 'text-rose-300' },
    { mark: 2, label: '?', Icon: HelpCircle, color: 'text-violet-300' },
    { mark: 0, label: 'Retirer', Icon: X, color: 'text-slate-300' },
] satisfies { mark: CellMark; label: string; Icon: typeof Flag; color: string }[];

/** Small mark menu opened by a long press on a closed cell. */
export default function CellMarkMenu({ anchor, current, onPick, onClose }: MarkMenu) {
    // Only presses that started here count: releasing the long press must neither pick nor close.
    const pressed = useRef<EventTarget | null>(null);
    const arm = (e: PointerEvent) => { pressed.current = e.currentTarget; };
    const isOwnClick = (e: MouseEvent) => e.detail === 0 || pressed.current === e.currentTarget;

    const visible = window.visualViewport;
    const position = placeMenu(anchor, SIZE, visible
        ? { left: visible.offsetLeft, top: visible.offsetTop, width: visible.width, height: visible.height }
        : { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight });

    return createPortal(
        <div className="game-board" onContextMenu={e => e.preventDefault()}>
            <div
                data-testid="cell-menu-backdrop"
                className="fixed inset-0 z-[70]"
                style={{ touchAction: 'none' }}
                onPointerDown={arm}
                onClick={e => { if (isOwnClick(e)) onClose(); }}
            />
            <div
                role="menu"
                aria-label="Marquer la case"
                className="fixed z-[71] flex items-center justify-center gap-1 rounded-2xl border border-white/20 bg-slate-900/95 shadow-[0_12px_32px_-8px_rgba(0,0,0,0.8)] backdrop-blur-md"
                style={{ ...position, ...SIZE, touchAction: 'none' }}
            >
                {ITEMS.map(({ mark, label, Icon, color }) => (
                    <button
                        key={mark}
                        type="button"
                        role="menuitemradio"
                        aria-checked={current === mark}
                        onPointerDown={arm}
                        onClick={e => { if (isOwnClick(e)) onPick(mark); }}
                        className={cn(
                            'flex h-14 w-16 flex-col items-center justify-center gap-1 rounded-xl border text-[11px] font-bold text-slate-200 active:bg-white/15',
                            current === mark ? 'border-white/30 bg-white/10' : 'border-transparent',
                        )}
                    >
                        <Icon className={cn('h-5 w-5', color)} />
                        {label}
                    </button>
                ))}
            </div>
        </div>,
        document.body,
    );
}
