import {invoke} from "@tauri-apps/api/core";
import {requireBackend} from "@/lib/vehicle/connection.ts";
import {Waypoint} from "./mission.ts";

export function uploadMission(waypoints: Waypoint[]): Promise<void> {
    requireBackend();
    return invoke<void>("upload_mission", {waypoints});
}

export interface DownloadedMission {
    waypoints: Omit<Waypoint, "id">[];
    /** Items with no matching editor action (e.g. DO_*), which were dropped. */
    skipped: number;
}

export function downloadMission(): Promise<DownloadedMission> {
    requireBackend();
    return invoke<DownloadedMission>("download_mission");
}
