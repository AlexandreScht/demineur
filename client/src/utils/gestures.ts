// Touch and pen gestures of the game boards. Pure logic (no DOM, no React), tested with node --test.

export const DOUBLE_TAP_MS = 300;
export const LONG_PRESS_MS = 500;
export const MOVE_TOLERANCE_PX = 10;

/** Cell mark, numbered like the Démineur `flag` field. */
export type CellMark = 0 | 1 | 2; // 0: none, 1: flag, 2: question

export interface CellMarking {
    current: CellMark;
    set: (mark: CellMark) => void;
}

/** What a finger or a pen can do on a cell. */
export interface CellGesture {
    /** Single tap. */
    tap: () => void;
    /** Mouse right click. When set, the single tap is held back for DOUBLE_TAP_MS. */
    secondary?: () => void;
    /** When set, a long press opens the mark menu. */
    mark?: CellMarking;
}

/** Gestures of an unrevealed cell. `flagMode` is the "Tap = drapeau" button. */
export function closedCellGesture({ leftClick, rightClick, flagMode, mark }: {
    leftClick: () => void;
    rightClick: () => void;
    flagMode: boolean;
    mark?: CellMarking;
}): CellGesture {
    return flagMode ? { tap: rightClick, mark } : { tap: leftClick, secondary: rightClick, mark };
}

export function parseCellKey(key: string): [number, number] {
    const [a, b] = key.split(',').map(Number);
    return [a, b];
}

export interface GesturePointer {
    id: number;
    type: string;
    isPrimary: boolean;
    x: number;
    y: number;
}

export interface GestureTarget {
    key: string;
    tap: () => void;
    doubleTap?: () => void;
    longPress?: () => void;
    /** Visual feedback only: true when a finger goes down on the cell, false when that press ends (release, cancel, scroll, pinch). */
    pressed?: (on: boolean) => void;
}

export interface GestureController {
    /** `target` is null when the pointer lands outside the cells. */
    down(pointer: GesturePointer, target: GestureTarget | null): void;
    move(pointer: GesturePointer): void;
    up(pointer: GesturePointer): void;
    /** The browser took the pointer away (scroll, pinch…). */
    pointerCancel(pointer: GesturePointer): void;
    /** Native touch context menu: some browsers report the long press before our timer. */
    nativeLongPress(): void;
    /** True while the finger that made a long press is still down. */
    isHolding(): boolean;
    /** Drops every pending gesture (scroll, new board, end of game). */
    cancel(): void;
}

interface Press {
    id: number;
    x: number;
    y: number;
    target: GestureTarget;
    longPressed: boolean;
    timer?: ReturnType<typeof setTimeout>;
}

/** Single tap waiting for a possible second one. Without `tap`, it expires silently. */
interface Pending {
    key: string;
    tap?: () => void;
    doubleTap: () => void;
    timer: ReturnType<typeof setTimeout>;
}

export function createGestureController(): GestureController {
    const pointers = new Map<number, string>();
    let press: Press | null = null;
    let pending: Pending | null = null;
    // Cell that was just double tapped: a third quick tap must not become a single tap.
    let quiet: { key: string; timer: ReturnType<typeof setTimeout> } | null = null;

    const dropPending = () => {
        if (pending) clearTimeout(pending.timer);
        pending = null;
    };
    const flush = () => {
        const held = pending;
        dropPending();
        held?.tap?.();
    };
    const dropQuiet = () => {
        if (quiet) clearTimeout(quiet.timer);
        quiet = null;
    };
    const cancel = () => {
        clearTimeout(press?.timer);
        press?.target.pressed?.(false);
        press = null;
        dropPending();
        dropQuiet();
    };
    const longPress = () => {
        if (!press || press.longPressed || !press.target.longPress) return;
        clearTimeout(press.timer);
        press.longPressed = true;
        if (pending?.key === press.target.key) dropPending();
        press.target.longPress();
    };
    const tap = (target: GestureTarget) => {
        if (pending?.key === target.key) {
            const doubleTap = target.doubleTap ?? pending.doubleTap;
            dropPending();
            dropQuiet();
            quiet = { key: target.key, timer: setTimeout(dropQuiet, DOUBLE_TAP_MS) };
            doubleTap();
            return;
        }
        flush();
        if (!target.doubleTap) {
            target.tap();
            return;
        }
        const afterDouble = quiet?.key === target.key;
        if (afterDouble) dropQuiet();
        pending = {
            key: target.key,
            tap: afterDouble ? undefined : target.tap,
            doubleTap: target.doubleTap,
            timer: setTimeout(flush, DOUBLE_TAP_MS),
        };
    };

    return {
        down(pointer, target) {
            // A primary pointer means no other one of its type is down: forget lost pointerups.
            if (pointer.isPrimary) {
                for (const [id, type] of pointers) if (type === pointer.type) pointers.delete(id);
            }
            pointers.set(pointer.id, pointer.type);
            if (pointers.size > 1) { cancel(); return; } // pinch
            if (press) cancel();
            if (!target) return;
            // Second press on the same cell: the window stays open until it is released.
            if (pending?.key === target.key) clearTimeout(pending.timer);
            if (quiet?.key === target.key) clearTimeout(quiet.timer);
            press = {
                id: pointer.id, x: pointer.x, y: pointer.y, target, longPressed: false,
                timer: target.longPress ? setTimeout(longPress, LONG_PRESS_MS) : undefined,
            };
            target.pressed?.(true);
        },
        move(pointer) {
            if (!press || press.id !== pointer.id || press.longPressed) return;
            if (Math.hypot(pointer.x - press.x, pointer.y - press.y) > MOVE_TOLERANCE_PX) cancel();
        },
        up(pointer) {
            pointers.delete(pointer.id);
            if (!press || press.id !== pointer.id) return;
            const { target, longPressed, timer } = press;
            clearTimeout(timer);
            target.pressed?.(false);
            press = null;
            if (!longPressed) tap(target);
        },
        pointerCancel(pointer) {
            pointers.delete(pointer.id);
            cancel();
        },
        nativeLongPress: longPress,
        isHolding: () => press?.longPressed ?? false,
        cancel,
    };
}

export interface Box {
    left: number;
    top: number;
    width: number;
    height: number;
}

/** Position of the mark menu: above the cell (clear of the finger), else below, always on screen. */
export function placeMenu(
    anchor: Box, menu: { width: number; height: number }, viewport: Box, gap = 12, margin = 8,
): { left: number; top: number } {
    const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
    const maxTop = viewport.top + viewport.height - menu.height - margin;
    const above = anchor.top - gap - menu.height;
    const below = anchor.top + anchor.height + gap;
    return {
        left: clamp(
            anchor.left + anchor.width / 2 - menu.width / 2,
            viewport.left + margin, viewport.left + viewport.width - menu.width - margin,
        ),
        top: clamp(above >= viewport.top + margin ? above : below, viewport.top + margin, maxTop),
    };
}
