import {invoke} from "@tauri-apps/api/core";
import {AlertLevel} from "./vehicle.ts";

/**
 * `disconnected` was asked for; `lost` means the transport failed and needs a reconnect.
 * `losing` means the socket is healthy but silent, which can last indefinitely and recover, so
 * it never escalates to `lost` on a timer.
 */
export type ConnectionStatus =
    | "disconnected"
    | "connecting"
    | "connected"
    | "losing"
    | "lost"
    | "disconnecting"
    /** Never established, as opposed to dropped. */
    | "error"
    /** Reboot sent; the backend is waiting for the vehicle to come back. */
    | "rebooting";

/** Produced by the Rust `LinkStatus` enum; the thresholds live in `link.rs`. */

/** Readings are equally out of date in `losing` and `lost`. */
export function isLinkFailing(status: ConnectionStatus): boolean {
    return status === "losing" || status === "lost";
}

/** Unlike `losing`, waiting won't help. */
export function needsReconnect(status: ConnectionStatus): boolean {
    return status === "lost";
}

/**
 * Radio links routinely drop out for a couple of seconds; showing that at full severity would
 * teach operators to ignore it.
 */
export const SILENCE_ESCALATES_AFTER = 10_000;

/**
 * `losing` isn't milder than `lost`: the vehicle stopped answering on a healthy socket. It
 * escalates by elapsed silence.
 */
export function linkSeverity(status: ConnectionStatus, silentFor: number | null): AlertLevel {
    switch (status) {
        case "lost":
        case "error":
            return "danger";
        case "losing":
            return silentFor !== null && silentFor > SILENCE_ESCALATES_AFTER ? "danger" : "warn";
        case "rebooting":
            return "warn";
        default:
            return "none";
    }
}

/** Nothing has been heard yet, so there's no age to report. */
export function isLinkIdle(status: ConnectionStatus): boolean {
    return status === "disconnected" || status === "connecting" || status === "error" || status === "rebooting";
}

/** A clear error for a plain browser tab, which has no backend. */
export function requireBackend(): void {
    if (!("__TAURI_INTERNALS__" in window)) {
        throw new Error("Needs the desktop app — run `npm run tauri dev`.");
    }
}

/** Mirrors the Rust `UsbBoardClass`. Tells a flight controller from a radio or GPS unit. */
export type UsbBoardClass = "pixhawk" | "sikRadio" | "rtkGps" | "openPilot";

/**
 * `label` is shown; `address` is what gets connected to. `class` and `portName` are `undefined`
 * for SITL.
 */
export interface ScannedLink {
    label: string;
    address: string;
    class?: UsbBoardClass;
    /** `undefined` for SITL. Matched against the firmware manifest's `USBID`. */
    vid?: number;
    pid?: number;
    /** Bare name (e.g. `COM5`), which flashing opens directly. */
    portName?: string;
    /**
     * Matches a `KnownBoard.uid`. `undefined` if it can't be derived from the USB serial
     * number; the board is then recognized only after connecting once.
     */
    candidateUid?: string;
}

/**
 * Only recognized USB boards, plus SITL if it's listening. Unrecognized ports are left out
 * rather than shown with a guessed baud rate.
 */
export function scanLinks(): Promise<ScannedLink[]> {
    requireBackend();
    // Also updates the snapshot every `useConnection()` reads.
    return invoke<ScannedLink[]>("refresh_links");
}

/**
 * Resolves once the vehicle accepts; the backend then reconnects on its own. Rejects if it
 * refuses or doesn't answer, and the link stays up.
 *
 * `force` overrides ArduPilot's refusal while armed; only pass it after the operator confirms.
 */
export function rebootVehicle(force = false): Promise<void> {
    requireBackend();
    return invoke<void>("reboot_link", {force});
}

/**
 * Endpoints are `tcp:host:port`, `udp:bindhost:port` or `serial:PORT:BAUD`, parsed only by the
 * backend.
 */
const STORAGE_KEY = "aetherius.link.v2";
// More than the 5 shown, so deleting one can backfill.
const HISTORY_LIMIT = 15;
export const HISTORY_DISPLAY_LIMIT = 5;

export function loadHistory(): string[] {
    try {
        const raw = window.localStorage.getItem(STORAGE_KEY);
        if (!raw) {
            return [];
        }
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed.filter((entry) => typeof entry === "string") : [];
    } catch {
        return [];
    }
}

export function saveHistory(history: string[]): void {
    try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(history));
    } catch {
        // Losing the history isn't worth failing over.
    }
}

export function withAttempt(history: string[], endpoint: string): string[] {
    const trimmed = endpoint.trim();
    if (!trimmed) {
        return history;
    }
    return [trimmed, ...history.filter((entry) => entry !== trimmed)].slice(0, HISTORY_LIMIT);
}

export function withoutAttempt(history: string[], endpoint: string): string[] {
    return history.filter((entry) => entry !== endpoint);
}
