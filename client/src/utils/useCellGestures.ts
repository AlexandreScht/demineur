"use client";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { MouseEvent, TouchEvent } from 'react';
import {
    createGestureController,
    type Box, type CellGesture, type CellMark, type GesturePointer,
} from './gestures';

const VIBRATION_MS = 30;

const isTouchOrPen = (e: PointerEvent) => e.pointerType === 'touch' || e.pointerType === 'pen';

const toPointer = (e: PointerEvent): GesturePointer => ({
    id: e.pointerId, type: e.pointerType, isPrimary: e.isPrimary, x: e.clientX, y: e.clientY,
});

interface Options {
    /** What a finger or pen can do on the cell carrying this `data-cell` value; null when inert. */
    cell: (key: string) => CellGesture | null;
    disabled?: boolean;
    /** Changes with the board: pending gestures and the open menu are dropped. */
    resetKey?: string | number;
}

export interface MarkMenu {
    anchor: Box;
    current: CellMark;
    onPick: (mark: CellMark) => void;
    onClose: () => void;
}

/**
 * Touch and pen gestures of a board (the mouse keeps its own click / contextmenu handlers).
 * Spread `boardProps` on the element wrapping the `data-cell` cells, and render `menu` outside of it.
 */
export function useCellGestures({ cell, disabled = false, resetKey }: Options) {
    const [controller] = useState(createGestureController);
    const [menu, setMenu] = useState<{ key: string; anchor: Box; resetKey: Options['resetKey'] } | null>(null);
    const rootRef = useRef<Element | null>(null);
    // Kind of the last press on the board: tells apart the clicks a finger synthesizes.
    const lastPress = useRef('mouse');
    const latest = useRef({ cell, disabled, resetKey });

    useLayoutEffect(() => { latest.current = { cell, disabled, resetKey }; });
    useLayoutEffect(() => () => controller.cancel(), [controller, disabled, resetKey]);

    useEffect(() => {
        const targetOf = (element: Element) => {
            const key = element.getAttribute('data-cell') ?? '';
            const { cell: lookup, disabled: off, resetKey: board } = latest.current;
            const gesture = off ? null : lookup(key);
            if (!gesture) return null;
            const { left, top, width, height } = element.getBoundingClientRect();
            const openMenu = () => {
                setMenu({ key, anchor: { left, top, width, height }, resetKey: board });
                try { navigator.vibrate?.(VIBRATION_MS); } catch {}
            };
            // Immediate "pressed" look, straight on the element (no React render, nothing sent, nothing opened).
            // A cell still waiting for the server's answer (`data-pending`, see utils/cellFlow.ts) stays pressed.
            const pressed = (on: boolean) => {
                if (on) element.setAttribute('data-pressed', '');
                else if (!element.hasAttribute('data-pending')) element.removeAttribute('data-pressed');
            };
            return {
                key, tap: gesture.tap, doubleTap: gesture.secondary,
                longPress: gesture.mark ? openMenu : undefined,
                pressed,
            };
        };
        const onDown = (e: PointerEvent) => {
            const root = rootRef.current;
            const target = e.target instanceof Element ? e.target : null;
            const onBoard = !!target && !!root?.contains(target);
            // A pen barrel button is a right click: leave it to the mouse handlers.
            const gesture = isTouchOrPen(e) && e.button === 0;
            if (onBoard) lastPress.current = gesture ? e.pointerType : 'mouse';
            if (!gesture) return;
            const element = onBoard ? target.closest('[data-cell]') : null;
            controller.down(toPointer(e), element ? targetOf(element) : null);
        };
        const onMove = (e: PointerEvent) => { if (isTouchOrPen(e)) controller.move(toPointer(e)); };
        const onUp = (e: PointerEvent) => { if (isTouchOrPen(e)) controller.up(toPointer(e)); };
        const onCancel = (e: PointerEvent) => { if (isTouchOrPen(e)) controller.pointerCancel(toPointer(e)); };
        // Scrolling the page or the board.
        const onScroll = (e: Event) => {
            if (!rootRef.current || !(e.target instanceof Node) || !e.target.contains(rootRef.current)) return;
            controller.cancel();
            setMenu(null);
        };

        const options = { capture: true, passive: true };
        window.addEventListener('pointerdown', onDown, options);
        window.addEventListener('pointermove', onMove, options);
        window.addEventListener('pointerup', onUp, options);
        window.addEventListener('pointercancel', onCancel, options);
        window.addEventListener('scroll', onScroll, options);
        return () => {
            window.removeEventListener('pointerdown', onDown, options);
            window.removeEventListener('pointermove', onMove, options);
            window.removeEventListener('pointerup', onUp, options);
            window.removeEventListener('pointercancel', onCancel, options);
            window.removeEventListener('scroll', onScroll, options);
        };
    }, [controller]);

    const attach = useCallback((node: Element | null) => {
        if (!node) return;
        rootRef.current = node;
        // After a long press the finger must not start scrolling under the menu.
        // React's own touchmove listener is passive, hence the native one.
        const onTouchMove = (e: Event) => { if (controller.isHolding() && e.cancelable) e.preventDefault(); };
        node.addEventListener('touchmove', onTouchMove, { passive: false });
        return () => {
            node.removeEventListener('touchmove', onTouchMove);
            rootRef.current = null;
        };
    }, [controller]);

    const fromFinger = (e: MouseEvent) =>
        (e.nativeEvent as globalThis.PointerEvent).pointerType !== 'mouse' && lastPress.current !== 'mouse';

    const boardProps = {
        ref: attach,
        onClickCapture: (e: MouseEvent) => {
            if (!fromFinger(e)) return;
            e.preventDefault();
            e.stopPropagation();
        },
        onContextMenuCapture: (e: MouseEvent) => {
            if (!fromFinger(e)) return;
            e.preventDefault();
            e.stopPropagation();
            controller.nativeLongPress();
        },
        // Suppresses the synthesized mouse events and click of a touch on a cell.
        onTouchEnd: (e: TouchEvent) => {
            if (e.cancelable && (e.target as Element).closest('[data-cell]')) e.preventDefault();
        },
    };

    // The menu goes away with its board, and as soon as its cell can no longer be marked.
    const marking = menu && !disabled && menu.resetKey === resetKey ? cell(menu.key)?.mark : undefined;
    if (menu && !marking) setMenu(null);

    const markMenu: MarkMenu | null = menu && marking ? {
        anchor: menu.anchor,
        current: marking.current,
        onPick: mark => { marking.set(mark); setMenu(null); },
        onClose: () => setMenu(null),
    } : null;

    return { boardProps, menu: markMenu };
}
