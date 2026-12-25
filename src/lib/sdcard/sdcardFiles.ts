import {invoke} from "@tauri-apps/api/core";
import {requireBackend} from "@/lib/vehicle/connection.ts";

export interface FsEntry {
    name: string;
    isDir: boolean;
}

/** `""` is the root. */
export function joinPath(dir: string, name: string): string {
    return dir === "" ? name : `${dir}/${name}`;
}

export function parentPath(path: string): string {
    const slash = path.lastIndexOf("/");
    return slash === -1 ? "" : path.slice(0, slash);
}

// `root` is passed on every call so the backend can't drift from the chosen folder.

export function listSdcardDir(root: string, path: string): Promise<FsEntry[]> {
    requireBackend();
    return invoke<FsEntry[]>("list_sdcard_dir", {root, path});
}

export function readSdcardFile(root: string, path: string): Promise<string> {
    requireBackend();
    return invoke<string>("read_sdcard_file", {root, path});
}

export function writeSdcardFile(root: string, path: string, content: string): Promise<void> {
    requireBackend();
    return invoke<void>("write_sdcard_file", {root, path, content});
}

export function createSdcardFile(root: string, path: string): Promise<void> {
    requireBackend();
    return invoke<void>("create_sdcard_file", {root, path});
}

export function createSdcardDir(root: string, path: string): Promise<void> {
    requireBackend();
    return invoke<void>("create_sdcard_dir", {root, path});
}

export function deleteSdcard(root: string, path: string): Promise<void> {
    requireBackend();
    return invoke<void>("delete_sdcard", {root, path});
}

/** Same `overwrite` contract as `renameLocal` in `scripting/scriptFiles.ts`. */
export function renameSdcard(root: string, oldPath: string, newPath: string, overwrite = false): Promise<void> {
    requireBackend();
    return invoke<void>("rename_sdcard", {root, oldPath, newPath, overwrite});
}

export interface SdCardLogEntry {
    relativePath: string;
    absolutePath: string;
    size: number;
    /** Unix seconds; `null` if the filesystem doesn't report it. */
    modifiedUnix: number | null;
}

/** Recursive, since cards nest logs (`APM/LOGS/*.BIN`). */
export function listSdcardLogs(root: string): Promise<SdCardLogEntry[]> {
    requireBackend();
    return invoke<SdCardLogEntry[]>("list_sdcard_logs", {root});
}

export interface ScriptsDirResolution {
    /** Absolute. When `exists` is `false`, the canonical `APM/scripts` to create. */
    path: string;
    exists: boolean;
}

export function resolveSdcardScriptsDir(root: string): Promise<ScriptsDirResolution> {
    requireBackend();
    return invoke<ScriptsDirResolution>("resolve_sdcard_scripts_dir", {root});
}

/** For a `resolveSdcardScriptsDir` result with `exists: false`; takes its absolute path. */
export function createSdcardScriptsDir(path: string): Promise<void> {
    requireBackend();
    return invoke<void>("create_sdcard_scripts_dir", {path});
}
