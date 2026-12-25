import {invoke} from "@tauri-apps/api/core";
import {requireBackend} from "@/lib/vehicle/connection.ts";

export type Root = "local" | "vehicle";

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
export function renameLocal(oldPath: string, newPath: string, overwrite = false): Promise<void> {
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

export function uploadToVehicle(localPath: string, remotePath: string): Promise<void> {
    requireBackend();
    return invoke<void>("upload_to_vehicle", {localPath, remotePath});
}

export function downloadFromVehicle(remotePath: string, localPath: string, overwrite = false): Promise<void> {
    requireBackend();
    return invoke<void>("download_vehicle_file", {remotePath, localPath, overwrite});
}

export function readVehicleFile(path: string): Promise<string> {
    requireBackend();
    return invoke<string>("read_vehicle_file", {path});
}

export function writeVehicleFile(path: string, content: string): Promise<void> {
    requireBackend();
    return invoke<void>("write_vehicle_file", {path, content});
}

export function createVehicleFile(path: string): Promise<void> {
    requireBackend();
    return invoke<void>("create_vehicle_file", {path});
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
export function renameVehicle(oldPath: string, newPath: string, overwrite = false): Promise<void> {
    requireBackend();
    return invoke<void>("rename_vehicle", {oldPath, newPath, overwrite});
}

/** Path in the local mirror, not on the vehicle. Only for native drag-out. */
export function absoluteVehiclePath(path: string): Promise<string> {
    requireBackend();
    return invoke<string>("absolute_vehicle_path", {path});
}

/** Clears and re-downloads the whole mirror. Call once per connect. */
export function syncVehicleScripts(): Promise<void> {
    requireBackend();
    return invoke<void>("sync_vehicle_scripts");
}

/** Call on disconnect. */
export function clearVehicleCache(): Promise<void> {
    requireBackend();
    return invoke<void>("clear_vehicle_cache");
}
