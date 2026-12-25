import {useEffect, useState} from "react";
import {open as openDialog} from "@tauri-apps/plugin-dialog";
import {useConnection} from "@/lib/vehicle/useConnection.ts";
import {useLogs, DownloadProgress} from "@/lib/logs/useLogs.ts";
import {LogEntry, savedLogKey} from "@/lib/logs/logs.ts";

function formatSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatRate(bytesPerSec: number): string {
    if (bytesPerSec < 1024) return `${bytesPerSec.toFixed(0)} B/s`;
    return `${(bytesPerSec / 1024).toFixed(1)} KB/s`;
}

function formatDuration(seconds: number): string {
    const whole = Math.max(0, Math.ceil(seconds));
    if (whole < 60) return `${whole}s`;
    return `${Math.floor(whole / 60)}m ${whole % 60}s`;
}

/**
 * 1980-01-01, the FAT default. Without a GPS fix the board's clock runs from here, so times
 * near it mean "unknown".
 */
const FAT_EPOCH_UTC_SECONDS = 315_532_800;
/** Generous, since the clock keeps ticking from the default until a fix. */
const FAT_EPOCH_GRACE_SECONDS = 24 * 60 * 60;

function formatTime(timeUtc: number): string {
    if (timeUtc === 0 || timeUtc < FAT_EPOCH_UTC_SECONDS + FAT_EPOCH_GRACE_SECONDS) {
        return "Unknown";
    }
    return new Date(timeUtc * 1000).toLocaleString();
}

interface LogRowProps {
    entry: LogEntry;
    downloading: boolean;
    progress: DownloadProgress | null;
    savedPath: string | undefined;
    onDownload: () => void;
    onCancel: () => void;
    onAnalyze: ((path: string) => void) | undefined;
}

function LogRow({entry, downloading, progress, savedPath, onDownload, onCancel, onAnalyze}: LogRowProps) {
    return (
        <div className="flex items-center gap-4 border-b border-border-subtle px-3 py-2 text-label">
            <span className="w-16 shrink-0 text-text-helper">#{entry.id}</span>
            <span className="w-48 shrink-0 text-text-primary">{formatTime(entry.timeUtc)}</span>
            <span className="w-20 shrink-0 text-text-secondary">{formatSize(entry.size)}</span>
            <div className="flex min-w-0 flex-1 items-center gap-2">
                {downloading && progress && (
                    <span className="text-text-helper">
                        {formatSize(progress.received)} / {formatSize(progress.total)} ({Math.round(progress.percent)}%)
                        {progress.bytesPerSec > 0 && ` · ${formatRate(progress.bytesPerSec)}`}
                        {progress.etaSeconds !== null && ` · ${formatDuration(progress.etaSeconds)} left`}
                    </span>
                )}
                {!downloading && savedPath && (
                    <span className="truncate text-state-ok" title={savedPath}>
                        Saved to {savedPath}
                    </span>
                )}
            </div>
            {savedPath && onAnalyze && (
                <button
                    type="button"
                    disabled={downloading}
                    onClick={() => onAnalyze(savedPath)}
                    className="h-control-sm w-fit shrink-0 border border-border-subtle px-3 text-label text-text-primary hover:enabled:bg-layer-hover-01 disabled:text-text-disabled"
                >
                    Analyze
                </button>
            )}
            <button
                type="button"
                onClick={downloading ? onCancel : onDownload}
                className="h-control-sm w-fit shrink-0 border border-border-subtle px-3 text-label text-text-primary hover:enabled:bg-layer-hover-01 disabled:text-text-disabled"
            >
                {downloading ? "Cancel" : savedPath ? "Re-download" : "Download"}
            </button>
        </div>
    );
}

interface LogsPageProps {
    /** Without it, no row shows an Analyze button. */
    onAnalyze?: (path: string) => void;
}

export default function LogsPage({onAnalyze}: LogsPageProps) {
    const connection = useConnection();
    const connected = connection.status === "connected";
    const logs = useLogs();
    const [openError, setOpenError] = useState<string | null>(null);

    const handleOpen = async () => {
        setOpenError(null);
        try {
            const path = await openDialog({
                multiple: false,
                filters: [{name: "Dataflash log", extensions: ["bin", "BIN"]}],
            });
            if (!path || Array.isArray(path)) return;
            onAnalyze?.(path);
        } catch (error) {
            setOpenError(error instanceof Error ? error.message : String(error));
        }
    };

    const openButton = onAnalyze && (
        <button
            type="button"
            onClick={() => void handleOpen()}
            className="h-control-sm w-fit border border-border-subtle px-3 text-label text-text-primary hover:bg-layer-hover-01"
        >
            Open…
        </button>
    );
    const openErrorRow = openError && (
        <div className="flex h-control-sm shrink-0 items-center border-b border-border-subtle px-3">
            <span className="text-label text-state-danger">{openError}</span>
        </div>
    );

    // Includes logs downloaded in earlier sessions.
    useEffect(() => {
        if (connected) {
            void logs.refresh();
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [connected]);

    if (!connected) {
        return (
            <div className="flex h-full w-full flex-col">
                <div className="flex h-control-sm shrink-0 items-center justify-end border-b border-border-subtle px-3">
                    {openButton}
                </div>
                {openErrorRow}
                <div className="flex min-h-0 flex-1 items-center justify-center text-label text-text-helper">
                    No vehicle connected
                </div>
            </div>
        );
    }

    return (
        <div className="flex h-full w-full flex-col">
            <div className="flex h-control-sm shrink-0 items-center justify-end gap-2 border-b border-border-subtle px-3">
                {openButton}
                <button
                    type="button"
                    disabled={logs.listing}
                    onClick={() => void logs.refresh()}
                    className="h-control-sm w-fit border border-border-subtle px-3 text-label text-text-primary hover:enabled:bg-layer-hover-01 disabled:text-text-disabled"
                >
                    {logs.listing ? "Refreshing…" : "Refresh"}
                </button>
            </div>
            {openErrorRow}
            {logs.listError && (
                <div className="flex h-control-sm shrink-0 items-center border-b border-border-subtle px-3">
                    <span className="text-label text-state-danger">{logs.listError}</span>
                </div>
            )}
            {logs.downloadError && (
                <div className="flex h-control-sm shrink-0 items-center border-b border-border-subtle px-3">
                    <span className="text-label text-state-danger">{logs.downloadError}</span>
                </div>
            )}
            <div className="min-h-0 flex-1 overflow-auto">
                <div className="flex items-center gap-4 border-b border-border-subtle bg-layer-01 px-3 py-2 text-micro text-text-helper uppercase">
                    <span className="w-16 shrink-0">ID</span>
                    <span className="w-48 shrink-0">Recorded</span>
                    <span className="w-20 shrink-0">Size</span>
                    <span className="min-w-0 flex-1" />
                    <span className="w-[220px] shrink-0" />
                </div>
                {logs.entries.length === 0 ? (
                    <div className="p-6 text-center text-label text-text-helper">
                        {logs.listing ? "Listing logs…" : "No logs listed yet — click Refresh."}
                    </div>
                ) : (
                    logs.entries.map((entry) => (
                        <LogRow
                            key={entry.id}
                            entry={entry}
                            downloading={logs.downloadingId === entry.id}
                            progress={logs.downloadingId === entry.id ? logs.progress : null}
                            savedPath={logs.savedPaths.get(savedLogKey(entry.id, entry.size))}
                            onDownload={() => void logs.download(entry)}
                            onCancel={logs.cancel}
                            onAnalyze={onAnalyze}
                        />
                    ))
                )}
            </div>
        </div>
    );
}
