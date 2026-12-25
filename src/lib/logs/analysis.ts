import {invoke} from "@tauri-apps/api/core";
import {requireBackend} from "@/lib/vehicle/connection.ts";

export interface MessageTypeSummary {
    name: string;
    fields: string[];
    count: number;
}

export interface LogSummary {
    messageTypes: MessageTypeSummary[];
    /** Microseconds since boot (`TimeUS`), not wall-clock. */
    startUs: number;
    endUs: number;
}

/** The backend caches the parsed log, so repeat calls are cheap. */
export function openLog(path: string): Promise<LogSummary> {
    requireBackend();
    return invoke<LogSummary>("open_log", {path});
}

export interface SeriesResponse {
    timeUs: number[];
    /** Each array is the same length as `timeUs`; `NaN` where a record didn't decode the field. */
    series: Record<string, number[]>;
}

/**
 * `maxPoints` (typically the row's pixel width) has the backend decimate; re-call with a
 * narrower range for detail.
 */
export function getLogSeries(
    path: string,
    messageType: string,
    fields: string[],
    options?: {startUs?: number; endUs?: number; maxPoints?: number},
): Promise<SeriesResponse> {
    requireBackend();
    return invoke<SeriesResponse>("get_log_series", {
        path,
        messageType,
        fields,
        startUs: options?.startUs,
        endUs: options?.endUs,
        maxPoints: options?.maxPoints,
    });
}

export interface TextEvent {
    timeUs: number;
    text: string;
}

/** Never decimated; for sparse events such as `MSG`/`Message`. */
export function getLogTextEvents(path: string, messageType: string, field: string): Promise<TextEvent[]> {
    requireBackend();
    return invoke<TextEvent[]>("get_log_text_events", {path, messageType, field});
}

export interface AnalysisRowState {
    messageType: string;
    field: string;
    visible: boolean;
    /** Pixels; `undefined` uses the default. */
    height?: number;
}

export interface AnalysisFileState {
    /** In display order. */
    rows: AnalysisRowState[];
    startUs?: number;
    endUs?: number;
}

/** Resolves to `null` if this log has never been analyzed. */
export async function loadAnalysisState(path: string): Promise<AnalysisFileState | null> {
    requireBackend();
    return invoke<AnalysisFileState | null>("load_analysis_state", {path});
}

/** Overwrites with the full state, not a diff. */
export function saveAnalysisState(path: string, state: AnalysisFileState): Promise<void> {
    requireBackend();
    return invoke("save_analysis_state", {path, state});
}
