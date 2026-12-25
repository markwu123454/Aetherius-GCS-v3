import {useCallback, useEffect, useState} from "react";
import {load, Store} from "@tauri-apps/plugin-store";
import {DEFAULT_SETTINGS, Settings} from "./settings.ts";

const STORE_FILE = "settings.json";
const SETTINGS_KEY = "settings";

let storePromise: Promise<Store> | null = null;

function openStore(): Promise<Store> {
    storePromise ??= load(STORE_FILE, {autoSave: false});
    return storePromise;
}

async function readSettings(): Promise<Settings> {
    const store = await openStore();
    const saved = await store.get<Partial<Settings>>(SETTINGS_KEY);
    return {
        ...DEFAULT_SETTINGS,
        ...saved,
        // Merged one level deeper, so files saved before a new airspace class existed still get
        // its default.
        airspace: {...DEFAULT_SETTINGS.airspace, ...saved?.airspace},
        mapRegionalLayers: {...DEFAULT_SETTINGS.mapRegionalLayers, ...saved?.mapRegionalLayers},
        mapCacheProviders: {...DEFAULT_SETTINGS.mapCacheProviders, ...saved?.mapCacheProviders},
        cliPermissions: {...DEFAULT_SETTINGS.cliPermissions, ...saved?.cliPermissions},
    };
}

async function persist(settings: Settings): Promise<void> {
    const store = await openStore();
    await store.set(SETTINGS_KEY, settings);
    // Flush now instead of on the store's interval, so a crash can't lose the change.
    await store.save();
}

let current: Settings = DEFAULT_SETTINGS;
const listeners = new Set<(s: Settings) => void>();
let loadPromise: Promise<void> | null = null;

function emit(settings: Settings): void {
    current = settings;
    for (const fn of listeners) fn(settings);
}

function ensureLoaded(): void {
    loadPromise ??= readSettings()
        .then(emit)
        // No Tauri backend in a plain browser tab; defaults stand.
        .catch(() => {});
}

export interface SettingsApi extends Settings {
    set: <K extends keyof Settings>(key: K, value: Settings[K]) => void;
}

/**
 * Stored in `AppData/<app>/settings.json`, not `localStorage`, so a webview reset can't revert
 * it. All instances share one snapshot, so changes propagate live.
 */
export function useSettings(): SettingsApi {
    const [settings, setSettings] = useState<Settings>(current);

    useEffect(() => {
        listeners.add(setSettings);
        ensureLoaded();
        return () => {
            listeners.delete(setSettings);
        };
    }, []);

    const set = useCallback(<K extends keyof Settings>(key: K, value: Settings[K]) => {
        const next = {...current, [key]: value};
        persist(next).catch(() => {});
        emit(next);
    }, []);

    return {...settings, set};
}
