import {invoke} from "@tauri-apps/api/core";
import {requireBackend} from "@/lib/vehicle/connection.ts";

export type Root = "local" | "vehicle";

/** Mirrors `ScriptError` in `scripting/error.rs`. */
export interface ScriptError {
    /** The same for every file stopped by the same cause. */
    code: string;
    /** A sentence of its own, or if `aboutFile`, one that follows the file's name. */
    message: string;
    aboutFile: boolean;
    /** The vehicle's copy is now cut short. */
    unfinished: boolean;
}

export function toScriptError(cause: unknown): ScriptError {
    if (typeof cause === "object" && cause !== null && "code" in cause) return cause as ScriptError;
    const text = cause instanceof Error ? cause.message : String(cause);
    return {code: text, message: text.charAt(0).toUpperCase() + text.slice(1), aboutFile: false, unfinished: false};
}

export interface FsEntry {
    name: string;
    isDir: boolean;
}

/** `""` is the root. */
export function joinPath(dir: string, name: string): string {
    return dir === "" ? name : `${dir}/${name}`;
}

export function baseName(path: string): string {
    return path.slice(path.lastIndexOf("/") + 1);
}

/** `path` itself, or anything inside it. */
export function isWithin(path: string, folder: string): boolean {
    return folder === "" || path === folder || path.startsWith(`${folder}/`);
}

export function parentPath(path: string): string {
    const slash = path.lastIndexOf("/");
    return slash === -1 ? "" : path.slice(0, slash);
}

export function listLocalDir(path: string): Promise<FsEntry[]> {
    requireBackend();
    return invoke<FsEntry[]>("list_local_dir", {path});
}

export function readLocalFile(path: string): Promise<string> {
    requireBackend();
    return invoke<string>("read_local_file", {path});
}

export function writeLocalFile(path: string, content: string): Promise<void> {
    requireBackend();
    return invoke<void>("write_local_file", {path, content});
}

/** For files from outside, which may not be text. Like every `overwrite` here, `false` rejects with `exists`. */
export function importLocalFile(path: string, bytes: number[], overwrite: boolean): Promise<void> {
    requireBackend();
    return invoke<void>("import_local_file", {path, bytes, overwrite});
}

export function createLocalFile(path: string): Promise<void> {
    requireBackend();
    return invoke<void>("create_local_file", {path});
}

export function createLocalDir(path: string): Promise<void> {
    requireBackend();
    return invoke<void>("create_local_dir", {path});
}

export function deleteLocal(path: string): Promise<void> {
    requireBackend();
    return invoke<void>("delete_local", {path});
}

/** `overwrite` only applies to files; an existing folder is always rejected. */
export function renameLocal(oldPath: string, newPath: string, overwrite: boolean): Promise<void> {
    requireBackend();
    return invoke<void>("rename_local", {oldPath, newPath, overwrite});
}

/** Only for native drag-out; everything else uses relative paths. */
export function absoluteLocalPath(path: string): Promise<string> {
    requireBackend();
    return invoke<string>("absolute_local_path", {path});
}

export function listVehicleDir(path: string): Promise<FsEntry[]> {
    requireBackend();
    return invoke<FsEntry[]>("list_vehicle_dir", {path});
}

export function uploadToVehicle(localPath: string, remotePath: string, overwrite: boolean): Promise<void> {
    requireBackend();
    return invoke<void>("upload_to_vehicle", {localPath, remotePath, overwrite});
}

export function downloadFromVehicle(remotePath: string, localPath: string, overwrite: boolean): Promise<void> {
    requireBackend();
    return invoke<void>("download_vehicle_file", {remotePath, localPath, overwrite});
}

export function readVehicleFile(path: string): Promise<string> {
    requireBackend();
    return invoke<string>("read_vehicle_file", {path});
}

export function writeVehicleFile(path: string, content: string, overwrite: boolean): Promise<void> {
    requireBackend();
    return invoke<void>("write_vehicle_file", {path, content, overwrite});
}

export function importVehicleFile(path: string, bytes: number[], overwrite: boolean): Promise<void> {
    requireBackend();
    return invoke<void>("import_vehicle_file", {path, bytes, overwrite});
}

export function createVehicleDir(path: string): Promise<void> {
    requireBackend();
    return invoke<void>("create_vehicle_dir", {path});
}

export function deleteVehicle(path: string, isDir: boolean): Promise<void> {
    requireBackend();
    return invoke<void>("delete_vehicle", {path, isDir});
}

/** Same `overwrite` contract as `renameLocal`. */
export function renameVehicle(oldPath: string, newPath: string, overwrite: boolean): Promise<void> {
    requireBackend();
    return invoke<void>("rename_vehicle", {oldPath, newPath, overwrite});
}

/** Path in the app's copy, not on the vehicle. Only for native drag-out. */
export function absoluteVehiclePath(path: string): Promise<string> {
    requireBackend();
    return invoke<string>("absolute_vehicle_path", {path});
}

/** Resolves once everything is listed, with the vehicle's id. Downloads go on in the background. */
export function scanVehicleScripts(): Promise<string> {
    requireBackend();
    return invoke<string>("scan_vehicle_scripts");
}

export function retryScriptDownloads(): Promise<void> {
    requireBackend();
    return invoke<void>("retry_script_downloads");
}

/** Resolves a few seconds later, with any Lua errors the scripts reported. */
export function restartScripts(): Promise<string[]> {
    requireBackend();
    return invoke<string[]>("restart_scripts");
}
