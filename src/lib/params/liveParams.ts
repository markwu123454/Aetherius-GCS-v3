import {invoke} from "@tauri-apps/api/core";
import {requireBackend} from "@/lib/vehicle/connection.ts";

export interface LiveParamEntry {
    name: string;
    value: number;
    paramType: string;
    index: number;
}

export interface ParamBatch {
    total: number | null;
    values: LiveParamEntry[];
}

/** The backend clears its cache first. */
export function refreshParams(): Promise<void> {
    requireBackend();
    return invoke("refresh_params");
}

/**
 * Resolves to the confirmed value. Rejects if the vehicle echoes a different one (clamped or
 * refused).
 */
export function setParam(name: string, value: number): Promise<number> {
    requireBackend();
    return invoke<number>("set_param", {name, value});
}

/**
 * Display cleanup only: ArduPilot casts non-float parameters to `f32`, so the wire value is
 * already the real number.
 */
export function formatParamValue(entry: {value: number; paramType: string}): string {
    if (entry.paramType.startsWith("REAL")) {
        return Number(entry.value.toPrecision(6)).toString();
    }
    return Math.round(entry.value).toString();
}
