import {useSyncExternalStore} from "react";
import {createStore} from "@/lib/store.ts";
import {getVehicleSnapshot} from "./useVehicle.ts";

const sparklinesStore = createStore<boolean>(true);
export function setSparklinesEnabled(val: boolean): void { sparklinesStore.set(val); }
export function useTelemetrySparklines(): boolean {
    return useSyncExternalStore(sparklinesStore.subscribe, sparklinesStore.getSnapshot);
}

export interface TelemetryHistoryPoint {
    voltage: number;
    /** Not derivable from `voltage` alone, and `batteryTone`'s thresholds need it. */
    percent: number;
    vibe: number;
    lossPercent: number;
    rssi: number;
}

const CAPTURE_INTERVAL_MS = 200;
const RECORD_INTERVAL_MS = 1_000;
/** 10 minutes at one sample per second. */
const WINDOW_LENGTH = 600;

const historyStore = createStore<TelemetryHistoryPoint[]>([]);

let captureBuffer: TelemetryHistoryPoint[] = [];

function average(points: TelemetryHistoryPoint[], key: keyof TelemetryHistoryPoint): number {
    return points.reduce((sum, point) => sum + point[key], 0) / points.length;
}

function peak(points: TelemetryHistoryPoint[], key: keyof TelemetryHistoryPoint): number {
    return points.reduce((max, point) => Math.max(max, point[key]), 0);
}

/**
 * Module-level timers, so history accumulates while the panel is closed.
 *
 * Each point averages five captures to smooth jitter, except vibration, which records the peak
 * so brief spikes survive. Sampling continues while the link is stale, so the trace flatlines
 * rather than showing a gap.
 */
window.setInterval(() => {
    const current = getVehicleSnapshot();
    captureBuffer.push({
        voltage: current.battery.voltage,
        percent: current.battery.percent,
        vibe: current.ekf.vibe,
        lossPercent: current.link.lossPercent,
        rssi: current.link.rssi,
    });
}, CAPTURE_INTERVAL_MS);

window.setInterval(() => {
    if (captureBuffer.length === 0) {
        return;
    }
    const point: TelemetryHistoryPoint = {
        voltage: average(captureBuffer, "voltage"),
        percent: average(captureBuffer, "percent"),
        vibe: peak(captureBuffer, "vibe"),
        lossPercent: average(captureBuffer, "lossPercent"),
        rssi: average(captureBuffer, "rssi"),
    };
    captureBuffer = [];
    historyStore.update((prev) => [...prev, point].slice(-WINDOW_LENGTH));
}, RECORD_INTERVAL_MS);

export function useTelemetryHistory(): TelemetryHistoryPoint[] {
    return useSyncExternalStore(historyStore.subscribe, historyStore.getSnapshot);
}
