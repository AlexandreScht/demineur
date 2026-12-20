"use client";
import { useEffect, useState } from 'react';
import { MousePointer2 } from 'lucide-react';
import { socket } from '@/utils/socket';
import { moveCursor, removeCursor, type PartnerCursor, type PartnerCursors as Cursors } from '@/utils/partnerCursors';

/**
 * Curseurs des partenaires, à rendre dans le plateau (`position: relative`).
 * L'état vit ici et non dans la grille : un `partner_cursor` (jusqu'à ~40 par seconde) ne re-rend que cette couche.
 */
export default function PartnerCursors({ disabled }: { disabled?: boolean }) {
    const [cursors, setCursors] = useState<Cursors>({});

    useEffect(() => {
        if (disabled) return;
        const onMove = ({ id, x, y, role }: PartnerCursor & { id: string }) =>
            setCursors(prev => moveCursor(prev, id, { x, y, role }));
        const onLeave = ({ id }: { id: string }) => setCursors(prev => removeCursor(prev, id));
        socket.on('partner_cursor', onMove);
        socket.on('partner_leave', onLeave);
        return () => {
            socket.off('partner_cursor', onMove);
            socket.off('partner_leave', onLeave);
        };
    }, [disabled]);

    return (
        <>
            {Object.entries(cursors).map(([id, pos]) => (
                <div
                    key={id}
                    className="absolute pointer-events-none z-50 transition-all duration-75 ease-linear hidden md:block"
                    style={{ left: `${pos.x}%`, top: `${pos.y}%` }}
                >
                    <MousePointer2
                        className="w-7 h-7 drop-shadow-[0_0_10px_rgba(167,139,250,0.7)] text-violet-300 fill-violet-300/30"
                        strokeWidth={1.5}
                    />
                </div>
            ))}
        </>
    );
}
