import {useSyncExternalStore} from "react";
import {listen} from "@tauri-apps/api/event";
import {createStore} from "@/lib/store.ts";
import {ConnectionStatus} from "@/lib/vehicle/connection.ts";

interface RcChannelsEvent {
    /** Microseconds, index 0 = channel 1. Only the channels the vehicle reported. */
    channels: number[];
}

/** Past this, sticks read as unknown rather than frozen but live-looking. */
const STALE_AFTER_MS = 3_000;

const rcChannelsStore = createStore<number[] | null>(null);
let staleTimer: number | undefined;

listen<RcChannelsEvent>("rc-channels", (event) => {
    const channels = event.payload.channels;
    rcChannelsStore.set(channels.length > 0 ? channels : null);
    window.clearTimeout(staleTimer);
    staleTimer = window.setTimeout(() => rcChannelsStore.set(null), STALE_AFTER_MS);
}).catch(() => {
    // No Tauri backend.
});

// Stick positions must not carry over into the next connection.
listen<ConnectionStatus>("link-status", (event) => {
    const status = event.payload;
    if (status !== "connected" && status !== "connecting" && status !== "losing") {
        window.clearTimeout(staleTimer);
        rcChannelsStore.set(null);
    }
}).catch(() => {});

/**
 * `null` when there's no current data. Without a receiver ArduPilot sends a `chancount` of
 * zero, which also reads as `null`.
 */
export function useRcChannels(): number[] | null {
    return useSyncExternalStore(rcChannelsStore.subscribe, rcChannelsStore.getSnapshot);
}
