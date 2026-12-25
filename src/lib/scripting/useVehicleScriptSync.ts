import {useSyncExternalStore} from "react";
import {listen} from "@tauri-apps/api/event";
import {createStore} from "@/lib/store.ts";
import {ConnectionStatus} from "@/lib/vehicle/connection.ts";
import {clearVehicleCache, syncVehicleScripts} from "./scriptFiles.ts";

export interface VehicleScriptSync {
    /** The mirror is fully populated, so `/vehicle` can be listed. */
    ready: boolean;
    syncing: boolean;
    error: string | null;
    retry: () => void;
}

function message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

interface SyncState {
    ready: boolean;
    syncing: boolean;
    error: string | null;
}

const syncStore = createStore<SyncState>({ready: false, syncing: false, error: null});

// Bumped on every connect/disconnect to discard late sync results.
let generation = 0;

function runSync(): void {
    const gen = ++generation;
    syncStore.set({ready: false, syncing: true, error: null});
    syncVehicleScripts()
        .then(() => {
            if (generation === gen) syncStore.set({ready: true, syncing: false, error: null});
        })
        .catch((err) => {
            if (generation === gen) syncStore.set({ready: false, syncing: false, error: message(err)});
        });
}

/**
 * Mirrors vehicle scripts to a local cache on connect rather than reading over FTP on every
 * click. Deleted on disconnect, since the next vehicle may have different files at the same
 * paths.
 */
listen<ConnectionStatus>("link-status", (event) => {
    generation++;
    if (event.payload === "connected") {
        runSync();
    } else {
        syncStore.set({ready: false, syncing: false, error: null});
        void clearVehicleCache();
    }
}).catch(() => {
    // No Tauri backend.
});

export function useVehicleScriptSync(): VehicleScriptSync {
    const state = useSyncExternalStore(syncStore.subscribe, syncStore.getSnapshot);
    return {...state, retry: runSync};
}

/** For stores that react to `ready` outside React. */
export function subscribeVehicleScriptSync(listener: () => void): () => void {
    return syncStore.subscribe(listener);
}

export function getVehicleScriptSync(): SyncState {
    return syncStore.getSnapshot();
}
