/**
 * Souris immobile `delay` ms sur une case (« x,y », `data-cell`) : `act`. Bouger, changer de case ou quitter le
 * plateau annule l'attente. Rien au toucher ni au stylet.
 */
export function hoverIntent(delay = 80) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cancel = () => clearTimeout(timer);
    const move = (pointerType: string, cell: string | null | undefined, act: (x: number, y: number) => void) => {
        cancel();
        if (pointerType !== 'mouse' || !cell) return;
        const [x, y] = cell.split(',').map(Number);
        timer = setTimeout(() => act(x, y), delay);
    };
    return { move, cancel };
}
