// Hors ligne total : enregistrement du service worker (public/sw.js). Sans import : testé par node.
const STATIC = '/_next/static/';

/** Coupe-circuit (NEXT_PUBLIC_OFFLINE=0 ou mode local coupé) : service worker désinscrit, ses caches vidés. */
export async function removeOffline(
    sw: Pick<ServiceWorkerContainer, 'getRegistrations'>, storage: Pick<CacheStorage, 'keys' | 'delete'>,
) {
    await Promise.all((await sw.getRegistrations()).map((registration) => registration.unregister()));
    const keys = await storage.keys();
    await Promise.all(keys.filter((key) => key.startsWith('deminor-')).map((key) => storage.delete(key)));
}

/** Ce que la page a chargé sous /_next/static/ (scripts, styles, polices). */
function pageAssets() {
    const urls = [
        ...performance.getEntriesByType('resource').map((entry) => entry.name),
        ...Array.from(document.querySelectorAll<HTMLScriptElement | HTMLLinkElement>('script[src], link[href]'),
            (element) => ('src' in element ? element.src : element.href)),
    ];
    return [...new Set(urls.filter((url) => url.includes(STATIC)))];
}

const once = (target: EventTarget, event: string) =>
    new Promise((resolve) => target.addEventListener(event, resolve, { once: true }));

/**
 * Enregistre le service worker puis pose `data-offline-ready` sur <html> quand la page, ses ressources et le worker de
 * génération sont en cache. `warm` relance ce worker ; `onStale` : une version plus récente vient d'être mise en cache
 * alors que la page affichée venait de la copie (réseau lent).
 */
export function setupOffline(enabled: boolean, warm: () => Promise<void>, onStale: () => void) {
    const sw = typeof navigator === 'undefined' ? undefined : navigator.serviceWorker; // absent en http
    if (!sw) return;
    const report = (error: unknown) => console.warn('Hors ligne indisponible :', error);
    if (!enabled) {
        if (typeof caches !== 'undefined') void removeOffline(sw, caches).catch(report);
        return;
    }
    const controlled = !!sw.controller;
    sw.addEventListener('message', (event) => { if (event.data?.type === 'deminor:stale') onStale(); });
    sw.startMessages();
    void sw.register('/sw.js', { updateViaCache: 'none' }).catch(report);
    void Promise.all([
        controlled ? null : once(sw, 'controllerchange'),
        document.readyState === 'complete' ? null : once(window, 'load'),
    ]).then(async () => {
        // Première visite : chargée avant que le service worker ne contrôle la page, on redemande tout par lui.
        if (!controlled) {
            await Promise.all(pageAssets().map(async (url) => { await (await fetch(url)).arrayBuffer(); }));
        }
        await warm();
        const channel = new MessageChannel();
        channel.port1.onmessage = () => { document.documentElement.dataset.offlineReady = ''; };
        sw.controller?.postMessage({ type: 'deminor:ready' }, [channel.port2]);
    }).catch(report);
}
