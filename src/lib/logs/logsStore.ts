import {listen} from "@tauri-apps/api/event";
import {createStore} from "@/lib/store.ts";
import {
    cancelDownload as cancelDownloadCommand,
    DOWNLOAD_CANCELLED,
    downloadLog as downloadLogCommand,
    listDownloadedLogs,
    listLogs,
    LogEntry,
    savedLogKey,
} from "./logs.ts";

interface RawProgress {
    id: number;
    received: number;
    total: number;
}

export interface DownloadProgress extends RawProgress {
    /** 0–100. */
    percent: number;
    /** Average since the download started; `0` until the first progress event. */
    bytesPerSec: number;
    /** `null` until `bytesPerSec` is known. */
    etaSeconds: number | null;
}

interface LogsState {
    entries: LogEntry[];
    listing: boolean;
    listError: string | null;
    downloadingId: number | null;
    progress: DownloadProgress | null;
    downloadError: string | null;
    /** Keyed by `savedLogKey(id, size)`. */
    savedPaths: Map<string, string>;
}

function message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/**
 * Module-level so a download keeps running, with progress and cancel, when the Logs page
 * unmounts.
 */
const store = createStore<LogsState>({
    entries: [],
    listing: false,
    listError: null,
    downloadingId: null,
    progress: null,
    downloadError: null,
    savedPaths: new Map(),
});

export const logsStore = store;

let downloadStart: {id: number; startedAt: number} | null = null;

listen<RawProgress>("log-download-progress", (event) => {
    const payload = event.payload;
    if (!downloadStart || downloadStart.id !== payload.id) {
        return; // a stale event from a download this store no longer owns
    }
    const elapsedSec = (Date.now() - downloadStart.startedAt) / 1000;
    const bytesPerSec = elapsedSec > 0 ? payload.received / elapsedSec : 0;
    const remaining = payload.total - payload.received;
    const etaSeconds = bytesPerSec > 0 ? remaining / bytesPerSec : null;
    const percent = (payload.received / payload.total) * 100;
    store.update((s) => ({...s, progress: {...payload, percent, bytesPerSec, etaSeconds}}));
}).catch(() => {});

/** The disk listing replaces the previous one, so another vehicle's entries don't linger. */
export async function refreshLogs(): Promise<void> {
    store.update((s) => ({...s, listing: true, listError: null}));
    try {
        const [entries, downloaded] = await Promise.all([listLogs(), listDownloadedLogs()]);
        const savedPaths = new Map(downloaded.map((d) => [savedLogKey(d.id, d.size), d.path]));
        store.update((s) => ({...s, entries, savedPaths}));
    } catch (err) {
        store.update((s) => ({...s, listError: message(err)}));
    } finally {
        store.update((s) => ({...s, listing: false}));
    }
}

/** No-op if a download is already in flight. */
export async function downloadLog(entry: LogEntry): Promise<void> {
    if (store.getSnapshot().downloadingId !== null) {
        return;
    }
    downloadStart = {id: entry.id, startedAt: Date.now()};
    store.update((s) => ({
        ...s,
        downloadingId: entry.id,
        downloadError: null,
        progress: {id: entry.id, received: 0, total: entry.size, percent: 0, bytesPerSec: 0, etaSeconds: null},
    }));
    try {
        const path = await downloadLogCommand(entry.id, entry.size);
        store.update((s) => ({
            ...s,
            savedPaths: new Map(s.savedPaths).set(savedLogKey(entry.id, entry.size), path),
        }));
    } catch (err) {
        if (message(err) !== DOWNLOAD_CANCELLED) {
            store.update((s) => ({...s, downloadError: message(err)}));
        }
    } finally {
        downloadStart = null;
        store.update((s) => ({...s, downloadingId: null, progress: null}));
    }
}

export function cancelCurrentDownload(): void {
    const id = store.getSnapshot().downloadingId;
    if (id !== null) {
        void cancelDownloadCommand(id);
    }
}
