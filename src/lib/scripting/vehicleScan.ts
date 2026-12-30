import {useSyncExternalStore} from "react";
import {invoke} from "@tauri-apps/api/core";
import {listen} from "@tauri-apps/api/event";
import {createStore} from "@/lib/store.ts";
import {ConnectionStatus} from "@/lib/vehicle/connection.ts";
import {forgetVehicleReads, reportProblem, resolveProblems} from "./problems.ts";
import {scanVehicleScripts, toScriptError} from "./scriptFiles.ts";

export interface VehicleScan {
    state: "disconnected" | "scanning" | "ready" | "failed";
    /** Which vehicle, once `ready`. */
    vehicle: string | null;
}

const scanStore = createStore<VehicleScan>({state: "disconnected", vehicle: null});

// Bumped to discard late results.
let generation = 0;

let prepare: (vehicle: string) => Promise<void> = () => Promise.resolve();

/** Runs before `ready`, so that no file opens without its unsaved changes. */
export function beforeVehicleReady(step: (vehicle: string) => Promise<void>): void {
    prepare = step;
}

export async function scanVehicle(): Promise<void> {
    const own = ++generation;
    scanStore.set({state: "scanning", vehicle: null});
    try {
        const vehicle = await scanVehicleScripts();
        if (generation !== own) return;
        await prepare(vehicle);
        if (generation !== own) return;
        resolveProblems("scan", "vehicle", "");
        scanStore.set({state: "ready", vehicle});
    } catch (cause) {
        if (generation !== own) return;
        scanStore.set({state: "failed", vehicle: null});
        reportProblem({what: "scan", root: "vehicle", path: "", error: toScriptError(cause), retry: scanVehicle});
    }
}

listen<ConnectionStatus>("link-status", (event) => {
    const status = event.payload;
    const {state} = scanStore.getSnapshot();
    if (status === "connected") {
        // Not after a dropout, when the list is still good.
        if (state === "disconnected" || state === "failed") void scanVehicle();
    } else if (status !== "connecting" && status !== "losing" && state !== "disconnected") {
        generation++;
        scanStore.set({state: "disconnected", vehicle: null});
        forgetVehicleReads();
    }
}).catch(() => {
    // No Tauri backend.
});

// The page may have been reloaded with the vehicle connected.
void (async () => {
    try {
        const {status} = await invoke<{status: ConnectionStatus}>("link_state");
        if (status === "connected" && scanStore.getSnapshot().state === "disconnected") void scanVehicle();
    } catch {
        // No Tauri backend.
    }
})();

// The card may have been changed while the power was off.
listen("vehicle-rebooted", () => {
    if (scanStore.getSnapshot().state !== "disconnected") void scanVehicle();
}).catch(() => {});

export const getVehicleScan = scanStore.getSnapshot;
export const subscribeVehicleScan = scanStore.subscribe;

export function useVehicleScan(): VehicleScan {
    return useSyncExternalStore(scanStore.subscribe, scanStore.getSnapshot);
}
