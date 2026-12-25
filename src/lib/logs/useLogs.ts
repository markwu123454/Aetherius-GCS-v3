import {useSyncExternalStore} from "react";
import {cancelCurrentDownload, downloadLog, logsStore, refreshLogs} from "./logsStore.ts";

export type {DownloadProgress} from "./logsStore.ts";

export function useLogs() {
    const state = useSyncExternalStore(logsStore.subscribe, logsStore.getSnapshot);
    return {
        entries: state.entries,
        listing: state.listing,
        listError: state.listError,
        refresh: refreshLogs,
        download: downloadLog,
        cancel: cancelCurrentDownload,
        downloadingId: state.downloadingId,
        progress: state.progress,
        downloadError: state.downloadError,
        savedPaths: state.savedPaths,
    };
}
