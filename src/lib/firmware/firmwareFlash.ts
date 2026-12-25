import {invoke} from "@tauri-apps/api/core";
import {requireBackend} from "@/lib/vehicle/connection.ts";

/** The manifest's own strings, unrelated to `VehicleKind`. */
export type ManifestVehicleType = "Copter" | "Plane";

/** Already narrowed by `flash_fetch_manifest` in `flash.rs`. */
export interface FirmwareOption {
    platform: string;
    version: string;
    versionType: string;
    /**
     * `"Copter"`, `"HELICOPTER"` or `"FIXED_WING"`. Must reach the UI: a board's multirotor and
     * heli builds are otherwise identical, `board_id` included.
     */
    mavType: string;
    /** e.g. `["0x3162/0x0053", ...]`. */
    usbid: string[];
    /** Checked against the bootloader's own report. */
    boardId?: number | null;
    url: string;
    manufacturer?: string | null;
    brandName?: string | null;
}

/** ArduPilot's `USBID` spelling: `0xVVVV/0xPPPP`, lowercase hex. */
export function usbIdTag(vid: number, pid: number): string {
    const hex = (n: number) => `0x${n.toString(16).toLowerCase().padStart(4, "0")}`;
    return `${hex(vid)}/${hex(pid)}`;
}

/** Matching on USB ID rather than `board_id` works without rebooting into the bootloader. */
export function matchesBoard(option: FirmwareOption, vid: number, pid: number): boolean {
    const wanted = usbIdTag(vid, pid);
    // The manifest mixes hex case: 16 of its 43 USB IDs are uppercase, including CubePilot's
    // and PX4's.
    return option.usbid.some((id) => id.toLowerCase() === wanted);
}

/** Unknown values pass through, because an unlabelled row is ambiguous. */
export function frameLabel(mavType: string): string {
    switch (mavType) {
        case "Copter":
            return "Multirotor";
        case "HELICOPTER":
            return "Traditional heli";
        case "FIXED_WING":
            return "Fixed wing";
        default:
            return mavType;
    }
}

export function fetchFirmwareManifest(vehicletype: ManifestVehicleType): Promise<FirmwareOption[]> {
    requireBackend();
    return invoke<FirmwareOption[]>("flash_fetch_manifest", {vehicletype});
}

/** Read from the `.apj` itself, not the manifest. */
export interface ApjSummary {
    boardId: number;
    boardRevision: number;
    imageSize: number;
}

/** The image is held by the backend for `startFlash`. */
export function prepareFirmware(url: string): Promise<ApjSummary> {
    requireBackend();
    return invoke<ApjSummary>("flash_prepare", {url});
}

/**
 * Resolves once the flash has started; progress and the result arrive as
 * `flash-progress`/`flash-result` events. `port` is a bare port name (`ScannedLink.portName`).
 *
 * Rejects if `url` isn't the image the backend has loaded, or if a flash is already running.
 */
export function startFlash(port: string, url: string, force: boolean): Promise<void> {
    requireBackend();
    return invoke<void>("flash_start", {port, url, force});
}

/** Mirrors the Rust `FlashProgress` enum in `flash.rs`. */
export type FlashProgress =
    | {stage: "waitingForBootloader"}
    | {stage: "identify"}
    | {stage: "erase"}
    | {stage: "program"; done: number; total: number}
    | {stage: "verify"}
    | {stage: "reboot"};

export interface FlashResult {
    ok: boolean;
    message?: string | null;
}
