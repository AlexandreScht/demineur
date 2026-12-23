import { toast } from 'sonner';

/**
 * Copie dans le presse-papiers. `navigator.clipboard` n'existe qu'en contexte sécurisé (HTTPS, localhost) :
 * en HTTP, repli sur textarea + execCommand('copy'). En cas d'échec, le message donne le texte à recopier.
 */
export async function copyText(text: string): Promise<boolean> {
    if (navigator.clipboard) {
        try {
            await navigator.clipboard.writeText(text);
            return true;
        } catch { /* permission refusée : on tente le repli */ }
    }
    if (copyWithTextarea(text)) return true;
    toast.error(`Copie impossible. À recopier à la main : ${text}`, { duration: 10000 });
    return false;
}

function copyWithTextarea(text: string): boolean {
    const previous = document.activeElement as HTMLElement | null;
    const area = document.createElement('textarea');
    area.value = text;
    area.readOnly = true; // pas de clavier virtuel sur mobile
    Object.assign(area.style, { position: 'fixed', top: '0', left: '0', opacity: '0' });
    document.body.appendChild(area);
    try {
        area.focus({ preventScroll: true });
        area.select();
        area.setSelectionRange(0, text.length); // iOS ignore select()
        return document.execCommand('copy');
    } catch {
        return false;
    } finally {
        area.remove();
        previous?.focus({ preventScroll: true });
    }
}
