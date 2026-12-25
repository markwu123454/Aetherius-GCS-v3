import {useCallback, useEffect, useRef, useState} from "react";
import {check, Update} from "@tauri-apps/plugin-updater";
import {relaunch} from "@tauri-apps/plugin-process";

export type UpdateStatus =
    | "idle"
    | "checking"
    | "up-to-date"
    | "available"
    | "downloading"
    | "ready"
    | "error";

export interface UpdateCheck {
    status: UpdateStatus;
    /** Set once a check has run, whether or not an update was found. */
    currentVersion: string | null;
    /** Only set while `status` is `"available"`, `"downloading"` or `"ready"`. */
    latestVersion: string | null;
    releaseNotes: string | null;
    /** Only meaningful while `"downloading"`. */
    downloadedBytes: number;
    /** `null` if the server didn't report a length. */
    totalBytes: number | null;
    error: string | null;
    checkNow: () => Promise<void>;
    /** Only once `status` is `"available"`. */
    installAndRelaunch: () => Promise<void>;
}

function message(error: unknown): string {
    if (error instanceof Error) {
        return error.message;
    }
    return typeof error === "string" ? error : "Update check failed";
}

/**
 * Holds the `Update` between check and install, since the plugin's methods live on that object.
 * The endpoint is in `tauri.conf.json`.
 */
export function useUpdateCheck(): UpdateCheck {
    const [status, setStatus] = useState<UpdateStatus>("idle");
    const [currentVersion, setCurrentVersion] = useState<string | null>(null);
    const [latestVersion, setLatestVersion] = useState<string | null>(null);
    const [releaseNotes, setReleaseNotes] = useState<string | null>(null);
    const [downloadedBytes, setDownloadedBytes] = useState(0);
    const [totalBytes, setTotalBytes] = useState<number | null>(null);
    const [error, setError] = useState<string | null>(null);
    const updateRef = useRef<Update | null>(null);

    // `Update` holds a Rust-side handle; release it on unmount.
    useEffect(() => {
        return () => {
            void updateRef.current?.close();
        };
    }, []);

    const checkNow = useCallback(async () => {
        setStatus("checking");
        setError(null);

        try {
            await updateRef.current?.close();
            const result = await check();
            updateRef.current = result;

            if (result) {
                setCurrentVersion(result.currentVersion);
                setLatestVersion(result.version);
                setReleaseNotes(result.body ?? null);
                setStatus("available");
            } else {
                setLatestVersion(null);
                setReleaseNotes(null);
                setStatus("up-to-date");
            }
        } catch (cause) {
            setError(message(cause));
            setStatus("error");
        }
    }, []);

    const installAndRelaunch = useCallback(async () => {
        const update = updateRef.current;
        if (!update) return;

        setStatus("downloading");
        setDownloadedBytes(0);
        setTotalBytes(null);
        setError(null);

        try {
            await update.downloadAndInstall((event) => {
                if (event.event === "Started") {
                    setTotalBytes(event.data.contentLength ?? null);
                } else if (event.event === "Progress") {
                    setDownloadedBytes((prev) => prev + event.data.chunkLength);
                }
            });
            setStatus("ready");
            await relaunch();
        } catch (cause) {
            setError(message(cause));
            setStatus("error");
        }
    }, []);

    return {
        status,
        currentVersion,
        latestVersion,
        releaseNotes,
        downloadedBytes,
        totalBytes,
        error,
        checkNow,
        installAndRelaunch,
    };
}
