import { create } from 'zustand';

export const MINIMAP_STORAGE_KEY = 'deminor_show_minimap';

interface SessionState {
    showMinimap: boolean;
    hydrated: boolean;
    setShowMinimap: (show: boolean) => void;
    toggleMinimap: () => void;
    hydrateSettings: () => void;
}

function persist(show: boolean) {
    if (typeof window === 'undefined') return;
    try {
        window.localStorage.setItem(MINIMAP_STORAGE_KEY, show ? 'true' : 'false');
    } catch {
        // storage unavailable: ignore
    }
}

export const useSessionStore = create<SessionState>((set, get) => ({
    showMinimap: true,
    hydrated: false,
    setShowMinimap: (show) => {
        set({ showMinimap: show });
        persist(show);
    },
    toggleMinimap: () => {
        const next = !get().showMinimap;
        set({ showMinimap: next });
        persist(next);
    },
    hydrateSettings: () => {
        if (typeof window === 'undefined') return;
        let show = true;
        try {
            const v = window.localStorage.getItem(MINIMAP_STORAGE_KEY);
            if (v === 'false') show = false;
            else if (v === 'true') show = true;
        } catch {
            // ignore
        }
        set({ showMinimap: show, hydrated: true });
    },
}));
