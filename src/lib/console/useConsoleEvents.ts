import {useRef} from "react";
import {useTauriEvent} from "@/lib/tauriEvent.ts";
import {clearConsole, logConsole} from "./consoleStore.ts";
import {levelFromSeverity, severityName} from "./console.ts";
import type {ConnectionStatus} from "@/lib/vehicle/connection.ts";
import {PREARM_TEXT_PREFIX, type VehicleState} from "@/lib/vehicle/vehicle.ts";

/** Emitted per STATUSTEXT, after multi-chunk reassembly in Rust. */
interface StatusTextEvent {
    severity: number;
    text: string;
}

interface CommandAckEvent {
    command: string;
    result: string;
    accepted: boolean;
}

/**
 * Only failures need a line: successful arm and mode changes are logged from the `vehicle` diff
 * below.
 */
const FAILURE_MESSAGE: Record<string, string> = {
    MAV_CMD_COMPONENT_ARM_DISARM: "Arming failed.",
    MAV_CMD_DO_SET_MODE: "Mode change failed.",
    MAV_CMD_NAV_TAKEOFF: "Takeoff failed.",
    MAV_CMD_NAV_RETURN_TO_LAUNCH: "Return to launch failed.",
    MAV_CMD_NAV_LAND: "Land failed.",
    MAV_CMD_MISSION_START: "Mission start failed.",
};

const LINK_LEVEL: Record<ConnectionStatus, "danger" | "warn" | "info"> = {
    disconnected: "info",
    connecting: "info",
    connected: "info",
    losing: "warn",
    lost: "danger",
    disconnecting: "info",
    error: "danger",
    rebooting: "warn",
};

const LINK_TEXT: Record<ConnectionStatus, string> = {
    disconnected: "Link disconnected",
    connecting: "Link connecting…",
    connected: "Link connected",
    losing: "Link silent — no telemetry arriving",
    lost: "Link lost — transport failed, reconnect required",
    disconnecting: "Link disconnecting…",
    error: "Link could not be established",
    rebooting: "Vehicle rebooting — reconnecting…",
};

/**
 * Mount once, in `App`: per-panel subscriptions would duplicate lines and miss them while
 * closed. `clearOnDisconnect` applies to `disconnected` but not `lost`, whose lines say what
 * went wrong.
 */
export function useConsoleEvents(clearOnDisconnect: boolean): void {
    useTauriEvent<StatusTextEvent>("statustext", (event) => {
        // Prearm lines have their own panel and repeat every few seconds.
        const level = event.text.startsWith(PREARM_TEXT_PREFIX) ? "debug" : levelFromSeverity(event.severity);
        logConsole(level, "vehicle", `${severityName(event.severity)}: ${event.text}`);
    });

    useTauriEvent<CommandAckEvent>("command-ack", (event) => {
        logConsole("debug", "command", `${event.command} → ${event.result}`);
        if (!event.accepted) {
            logConsole("danger", "vehicle", FAILURE_MESSAGE[event.command] ?? `${event.command} failed`);
        }
    });

    useTauriEvent<ConnectionStatus>("link-status", (status) => {
        if (status === "disconnected" && clearOnDisconnect) {
            clearConsole();
            return;
        }
        logConsole(LINK_LEVEL[status] ?? "info", "link", LINK_TEXT[status] ?? `Link ${status}`);
    });

    // Snapshots arrive ~10x a second; only transitions are worth a line.
    const previous = useRef<{armed: boolean; mode: string} | null>(null);

    useTauriEvent<VehicleState>("vehicle", (vehicle) => {
        const before = previous.current;
        previous.current = {armed: vehicle.armed, mode: vehicle.mode};

        // The first snapshot is the current state, not a change.
        if (!before) return;

        if (before.armed !== vehicle.armed) {
            logConsole(vehicle.armed ? "warn" : "info", "vehicle", vehicle.armed ? "ARMED" : "Disarmed");
        }
        if (before.mode !== vehicle.mode && vehicle.mode) {
            logConsole("info", "vehicle", `Mode ${before.mode || "—"} → ${vehicle.mode}`);
        }
    });
}
