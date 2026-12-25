import {invoke} from "@tauri-apps/api/core";
import {requireBackend} from "@/lib/vehicle/connection.ts";

export interface LogEntry {
    id: number;
    /** Unix seconds. `0` means the vehicle had no clock when it wrote the log. */
    timeUtc: number;
    size: number;
}

/** Takes a couple of seconds; the backend already retries missing entries. */
export function listLogs(): Promise<LogEntry[]> {
    requireBackend();
    return invoke<LogEntry[]>("list_logs");
}

/**
 * `size` must come from the log's `LogEntry`. Emits `log-download-progress`; subscribe before
 * awaiting.
 */
export function downloadLog(id: number, size: number): Promise<string> {
    requireBackend();
    return invoke<string>("download_log", {id, size});
}

/** Matches the backend's `CANCELLED` in `logs/mod.rs`. */
export const DOWNLOAD_CANCELLED = "cancelled";

/**
 * No-op unless `id` is the download in progress. The pending `downloadLog` then rejects with
 * `DOWNLOAD_CANCELLED`.
 */
export function cancelDownload(id: number): Promise<void> {
    requireBackend();
    return invoke("cancel_download", {id});
}

export interface DownloadedLog {
    id: number;
    path: string;
    /**
     * Bytes. The vehicle reuses log numbers after an erase, so match with `savedLogKey`, not id
     * alone.
     */
    size: number;
}

/** The same id with a different size is a different flight. */
export function savedLogKey(id: number, size: number): string {
    return `${id}:${size}`;
}

/**
 * Includes earlier sessions. A reused number gives several files for one id (`00000042.bin`,
 * `00000042-2.bin`, …).
 */
export function listDownloadedLogs(): Promise<DownloadedLog[]> {
    requireBackend();
    return invoke<DownloadedLog[]>("list_downloaded_logs");
}
