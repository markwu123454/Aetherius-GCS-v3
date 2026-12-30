import {useSyncExternalStore} from "react";
import {invoke} from "@tauri-apps/api/core";
import {listen} from "@tauri-apps/api/event";
import {createStore} from "@/lib/store.ts";
import {requireBackend} from "@/lib/vehicle/connection.ts";

export interface TransferMark {
    direction: "up" | "down";
    phase: "waiting" | "active" | "failed";
    /** `null` for renames and deletes, which have none. */
    percent: number | null;
}

/** Mirrors `TransferSnapshot` in `scripting/vehicle_cache.rs`. */
export interface Transfers {
    /** By path on the vehicle. */
    marks: Record<string, TransferMark>;
    /** Moves on whenever a file or folder on the vehicle changes. */
    revision: number;
    /** The vehicle isn't running its latest scripts yet. */
    restartNeeded: boolean;
}

const transfersStore = createStore<Transfers>({marks: {}, revision: 0, restartNeeded: false});
let heard = false;

listen<Transfers>("script-transfers", (event) => {
    heard = true;
    transfersStore.set(event.payload);
}).catch(() => {
    // No Tauri backend.
});

void (async () => {
    try {
        requireBackend();
        const initial = await invoke<Transfers | null>("script_transfers");
        if (initial && !heard) transfersStore.set(initial);
    } catch {
        // No Tauri backend.
    }
})();

/** Mirrors `ArrivedText` in `scripting/vehicle_cache.rs`. */
export interface ArrivedText {
    path: string;
    /** In bytes. */
    start: number;
    end: number;
    text: string;
}

/** The script being downloaded, from its start to `end`. There's only ever one at a time. */
const arrivedStore = createStore<ArrivedText | null>(null);

listen<ArrivedText>("script-download-text", ({payload}) => {
    const before = arrivedStore.getSnapshot();
    if (payload.start === 0) arrivedStore.set(payload);
    // Otherwise the page was loaded partway through, and shows the file once it's complete.
    else if (before?.path === payload.path && before.end === payload.start) {
        arrivedStore.set({...payload, start: 0, text: before.text + payload.text});
    }
}).catch(() => {
    // No Tauri backend.
});

/** How much of a script has been downloaded so far, or `null` if it isn't being downloaded. */
export function arrivedText(path: string): string | null {
    const mark = transfersStore.getSnapshot().marks[path];
    const arrived = arrivedStore.getSnapshot();
    return mark?.direction === "down" && mark.phase === "active" && arrived?.path === path ? arrived.text : null;
}

export const subscribeArrivedText = arrivedStore.subscribe;

export const getTransfers = transfersStore.getSnapshot;
export const subscribeTransfers = transfersStore.subscribe;

export function useTransfers(): Transfers {
    return useSyncExternalStore(transfersStore.subscribe, transfersStore.getSnapshot);
}
