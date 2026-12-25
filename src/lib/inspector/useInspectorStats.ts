import {useMemo, useState} from "react";
import {invoke} from "@tauri-apps/api/core";
import {useTauriEvent} from "@/lib/tauriEvent.ts";
import {useNow} from "@/lib/vehicle/useMockVehicle.ts";
import type {InspectorRow} from "./inspector.ts";

/** Under the backend's 200ms emit interval, so the age never jumps back. */
const TICK_MS = 100;

export interface InspectorStatsApi {
    rows: InspectorRow[];
    clear: () => void;
}

/**
 * Each snapshot is complete, so it replaces the last. `ageMs` is only accurate when taken, so
 * the time since is added on top.
 */
export function useInspectorStats(): InspectorStatsApi {
    const [snapshot, setSnapshot] = useState<{rows: InspectorRow[]; receivedAt: number}>(
        () => ({rows: [], receivedAt: Date.now()}),
    );
    const now = useNow(TICK_MS);

    useTauriEvent<InspectorRow[]>("inspector-stats", (rows) => {
        setSnapshot({rows, receivedAt: Date.now()});
    });

    const clear = () => {
        setSnapshot({rows: [], receivedAt: Date.now()});
        void invoke("reset_inspector_stats").catch(() => {});
    };

    // `now` can be up to one tick older than a fresh snapshot.
    const elapsed = Math.max(0, now - snapshot.receivedAt);
    const rows = useMemo(
        () => snapshot.rows.map((row) => ({...row, ageMs: row.ageMs + elapsed})),
        [snapshot, elapsed],
    );

    return {rows, clear};
}
