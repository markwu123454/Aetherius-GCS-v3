import {useSyncExternalStore} from "react";
import {listen} from "@tauri-apps/api/event";
import {createStore} from "@/lib/store.ts";
import {clearStatus, setStatus} from "@/lib/topBarStatus.ts";
import {ConnectionStatus} from "@/lib/vehicle/connection.ts";
import {LiveParamEntry, ParamBatch, refreshParams, setParam as setParamCommand} from "./liveParams.ts";

export interface LiveParams {
    values: Map<string, LiveParamEntry>;
    /** `null` until the first value of a dump has arrived. */
    total: number | null;
    refresh: () => void;
    setParam: (name: string, value: number) => Promise<number>;
}

interface ParamsState {
    values: Map<string, LiveParamEntry>;
    total: number | null;
}

const paramsStore = createStore<ParamsState>({values: new Map(), total: null});

function refresh(): void {
    paramsStore.set({values: new Map(), total: null});
    // `refreshParams()` throws synchronously without a Tauri backend; the async wrapper turns
    // that into a rejection.
    void (async () => {
        try {
            await refreshParams();
        } catch {
        }
    })();
}

listen<ParamBatch>("param-values", (message) => {
    paramsStore.update((prev) => {
        const next = new Map(prev.values);
        for (const entry of message.payload.values) {
            next.set(entry.name, entry);
        }
        return {values: next, total: message.payload.total ?? prev.total};
    });
}).catch(() => {
    // No Tauri backend.
});

/**
 * A module store, so the dump runs once per connect instead of once per page. Cleared on
 * disconnect, since trusting another vehicle's parameters would be a configuration mistake.
 */
// Set once per connection, so losing → connected flapping during a slow dump doesn't keep
// restarting it.
let haveParams = false;

listen<ConnectionStatus>("link-status", (event) => {
    const status = event.payload;
    if (status === "connected") {
        if (!haveParams) {
            haveParams = true;
            refresh();
        }
        // losing → connected: the values are still valid.
    } else if (status !== "connecting" && status !== "losing") {
        haveParams = false;
        paramsStore.set({values: new Map(), total: null});
    }
}).catch(() => {
});

// A power cycle behind an open link only shows as Losing → Connected, but may have changed
// parameters. The backend raises this only when the boot clock steps back, not on a dropout.
listen("vehicle-rebooted", () => {
    if (haveParams) refresh();
}).catch(() => {});

/** For callers that know the values are stale when the link status can't show it. */
export function refreshLiveParams(): void {
    if (haveParams) refresh();
}

paramsStore.subscribe(() => {
    const {values, total} = paramsStore.getSnapshot();
    if (!haveParams || (total !== null && values.size >= total)) {
        clearStatus("params");
    } else if (total === null) {
        setStatus("params", "Reading parameters…");
    } else {
        setStatus("params", [{text: "Reading parameters "}, {text: `${values.size}/${total}`, tone: "info"}]);
    }
});

/** For watching a parameter outside React. */
export function subscribeLiveParams(listener: (values: Map<string, LiveParamEntry>) => void): () => void {
    return paramsStore.subscribe(() => listener(paramsStore.getSnapshot().values));
}

export function useLiveParams(): LiveParams {
    const state = useSyncExternalStore(paramsStore.subscribe, paramsStore.getSnapshot);
    return {...state, refresh, setParam: setParamCommand};
}
