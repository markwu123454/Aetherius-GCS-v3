import {useSyncExternalStore} from "react";
import {listen} from "@tauri-apps/api/event";
import {createStore} from "@/lib/store.ts";
import {
    FirmwareVersionInfo,
    FixType,
    HomePosition,
    PositionSource,
    PREARM_TEXT_PREFIX,
    PrearmReason,
    releaseTypeOf,
    VehicleAttitude,
    VehicleKind,
    VehiclePosition,
    VehicleState,
} from "./vehicle.ts";
import {ConnectionStatus} from "./connection.ts";
import {modeLabel} from "./modes.ts";
import {fallbackLocation} from "./fallbackLocation.ts";

/** Emitted by `link.rs`. Null means not reported yet, as opposed to zero. */
interface Snapshot {
    armed: boolean | null;
    customMode: number | null;
    vehicleKind: VehicleKind | null;
    prearmPass: boolean | null;
    batteryVoltage: number | null;
    batteryCurrent: number | null;
    batteryPercent: number | null;
    batteryConsumedMah: number | null;
    gpsFix: number | null;
    satellites: number | null;
    hdop: number | null;
    lat: number | null;
    lon: number | null;
    relativeAlt: number | null;
    heading: number | null;
    sinceHeartbeatMs: number | null;
    commDropPercent: number | null;
    radioRssi: number | null;
    ekfOk: boolean | null;
    vibe: number | null;
    rollDeg: number | null;
    pitchDeg: number | null;
    yawDeg: number | null;
    rollRateDps: number | null;
    pitchRateDps: number | null;
    yawRateDps: number | null;
    groundspeed?: number | null;
    airspeed?: number | null;
    climbRate?: number | null;
    throttle?: number | null;
    homeLat?: number | null;
    homeLon?: number | null;
    windDir?: number | null;
    windSpeed?: number | null;
    wpDist?: number | null;
    xtrackError?: number | null;
    boardVoltage?: number | null;
    servoVoltage?: number | null;
    currentWp?: number | null;
    flightSwMajor?: number | null;
    flightSwMinor?: number | null;
    flightSwPatch?: number | null;
    flightSwVersionType?: number | null;
    boardVersion?: number | null;
    boardVendorId?: number | null;
    boardProductId?: number | null;
    flightCustomVersion?: string | null;
}

/** MAVLink GPS_FIX_TYPE; 0 (no GPS) and 1 (no fix) are both "no fix" to a pilot. */
const FIX_TYPES: FixType[] = ["none", "none", "2d", "3d", "dgps", "rtk-float", "rtk-fixed"];

/** Rendered as stale rather than as zeroes. */
export const NO_VEHICLE: VehicleState = {
    connected: false,
    armed: false,
    mode: "—",
    customMode: null,
    position: null,
    home: null,
    attitude: null,
    groundspeed: null,
    airspeed: null,
    climbRate: null,
    throttle: null,
    vehicleKind: null,
    prearmPass: null,
    prearmReasons: [],
    disabledChecks: [],
    battery: {voltage: 0, current: 0, consumed: 0, percent: 0},
    gps: {fix: "none", satellites: 0, hdop: 0},
    link: {rssi: 0, lossPercent: 0},
    ekf: {ok: false, vibe: 0},
    wind: null,
    nav: null,
    power: null,
    currentWp: null,
    firmware: null,
    updatedAt: 0,
};

/**
 * Exactly 0,0 is ArduPilot's no-fix placeholder, so it becomes `fallbackLocation`, or `null`
 * while that's being looked up.
 */
function positionOf(snapshot: Snapshot): VehiclePosition | null {
    if (snapshot.lat === null || snapshot.lon === null) {
        return null;
    }
    let lat = snapshot.lat;
    let lon = snapshot.lon;
    let source: PositionSource = "gps";
    if (lat === 0 && lon === 0) {
        const fallback = fallbackLocation();
        if (!fallback) {
            return null;
        }
        ({lat, lon} = fallback.location);
        source = fallback.source;
    }
    return {
        lat,
        lon,
        alt: snapshot.relativeAlt ?? 0,
        heading: snapshot.heading ?? 0,
        source,
    };
}

/** `null` until reported, as opposed to a real level attitude. */
function attitudeOf(snapshot: Snapshot): VehicleAttitude | null {
    if (snapshot.rollDeg == null || snapshot.pitchDeg == null) {
        return null;
    }
    return {
        roll: snapshot.rollDeg,
        pitch: snapshot.pitchDeg,
        yaw: snapshot.yawDeg ?? 0,
        rollRateDps: snapshot.rollRateDps ?? 0,
        pitchRateDps: snapshot.pitchRateDps ?? 0,
        yawRateDps: snapshot.yawRateDps ?? 0,
    };
}

/** `null` until reported, as opposed to a real 0,0. */
function homeOf(snapshot: Snapshot): HomePosition | null {
    if (snapshot.homeLat == null || snapshot.homeLon == null) {
        return null;
    }
    return {lat: snapshot.homeLat, lon: snapshot.homeLon};
}

/** `null` until AUTOPILOT_VERSION is answered. */
function firmwareOf(snapshot: Snapshot): FirmwareVersionInfo | null {
    if (
        snapshot.flightSwMajor == null ||
        snapshot.flightSwMinor == null ||
        snapshot.flightSwPatch == null ||
        snapshot.boardVersion == null ||
        snapshot.boardVendorId == null ||
        snapshot.boardProductId == null
    ) {
        return null;
    }
    return {
        major: snapshot.flightSwMajor,
        minor: snapshot.flightSwMinor,
        patch: snapshot.flightSwPatch,
        releaseType: releaseTypeOf(snapshot.flightSwVersionType ?? -1),
        gitHash: snapshot.flightCustomVersion ?? null,
        boardVersion: snapshot.boardVersion,
        vendorId: snapshot.boardVendorId,
        productId: snapshot.boardProductId,
    };
}

function fromSnapshot(snapshot: Snapshot): VehicleState {
    const sinceHeartbeat = snapshot.sinceHeartbeatMs;

    return {
        connected: sinceHeartbeat !== null,
        armed: snapshot.armed ?? false,
        mode: modeLabel(snapshot.vehicleKind, snapshot.customMode),
        customMode: snapshot.customMode,
        position: positionOf(snapshot),
        home: homeOf(snapshot),
        attitude: attitudeOf(snapshot),
        groundspeed: snapshot.groundspeed ?? null,
        airspeed: snapshot.airspeed ?? null,
        climbRate: snapshot.climbRate ?? null,
        throttle: snapshot.throttle ?? null,
        vehicleKind: snapshot.vehicleKind,
        prearmPass: snapshot.prearmPass ?? null,
        // Merged in from `prearmReasonsStore`.
        prearmReasons: [],
        disabledChecks: [],
        battery: {
            voltage: snapshot.batteryVoltage ?? 0,
            current: snapshot.batteryCurrent ?? 0,
            consumed: snapshot.batteryConsumedMah ?? 0,
            percent: snapshot.batteryPercent ?? 0,
        },
        gps: {
            fix: FIX_TYPES[snapshot.gpsFix ?? 0] ?? "none",
            satellites: snapshot.satellites ?? 0,
            hdop: snapshot.hdop ?? 0,
        },
        link: {
            rssi: snapshot.radioRssi ?? 0,
            lossPercent: snapshot.commDropPercent ?? 0,
        },
        // Defaults to `true`, or every vehicle would show a warning until EKF_STATUS_REPORT
        // arrives.
        ekf: {ok: snapshot.ekfOk ?? true, vibe: snapshot.vibe ?? 0},
        wind: snapshot.windDir != null && snapshot.windSpeed != null
            ? {dir: snapshot.windDir, speed: snapshot.windSpeed}
            : null,
        nav: snapshot.wpDist != null && snapshot.xtrackError != null
            ? {wpDist: snapshot.wpDist, xtrackError: snapshot.xtrackError}
            : null,
        currentWp: snapshot.currentWp ?? null,
        power: snapshot.boardVoltage != null
            ? {boardVoltage: snapshot.boardVoltage, servoVoltage: snapshot.servoVoltage ?? 0}
            : null,
        firmware: firmwareOf(snapshot),
        // The backend reports heartbeat age, not arrival time.
        updatedAt: sinceHeartbeat === null ? 0 : Date.now() - sinceHeartbeat,
    };
}

const vehicleStore = createStore<VehicleState>(NO_VEHICLE);

interface StatusTextEvent {
    severity: number;
    text: string;
}

interface CommandAckEvent {
    command: string;
}

/**
 * ArduPilot sends the full set of failing reasons as a burst on every recheck. Lines are
 * buffered and replace the list when the next `MAV_CMD_RUN_PREARM_CHECKS` ack marks the
 * previous burst complete.
 */
const prearmReasonsStore = createStore<PrearmReason[]>([]);

/** Time of the last reconciliation or passing check. */
const lastPrearmUpdateStore = createStore<number | null>(null);

/** This cycle's `PreArm:` lines and when each arrived. */
let pendingReasons: {text: string; at: number}[] = [];

/** Blanks out numbers, so "Yaw inconsistent 46 deg" stays the same reason as its value moves. */
function reasonShape(text: string): string {
    return text.replace(/\d+(\.\d+)?/g, "#");
}

/**
 * Each reason keeps the `since` of the one it continues. Exact matches go first, so "Compass 1
 * not calibrated" can't pair with "Compass 2 not calibrated".
 */
function reconcilePendingReasons(): void {
    const unclaimed = new Set(prearmReasonsStore.getSnapshot());
    const claim = (matches: (reason: PrearmReason) => boolean): PrearmReason | undefined => {
        for (const reason of unclaimed) {
            if (matches(reason)) {
                unclaimed.delete(reason);
                return reason;
            }
        }
        return undefined;
    };

    const arrived = new Map<string, number>();
    for (const {text, at} of pendingReasons) {
        if (!arrived.has(text)) arrived.set(text, at);
    }
    const exact = new Map([...arrived.keys()].map((text) => [text, claim((reason) => reason.text === text)]));
    const next = [...arrived].map(([text, at]): PrearmReason => {
        const continued = exact.get(text) ?? claim((reason) => reasonShape(reason.text) === reasonShape(text));
        return {text, since: continued?.since ?? at};
    });

    prearmReasonsStore.set(next);
    pendingReasons = [];
}

listen<StatusTextEvent>("statustext", (message) => {
    const text = message.payload.text;
    if (!text.startsWith(PREARM_TEXT_PREFIX)) {
        return;
    }
    pendingReasons.push({text: text.slice(PREARM_TEXT_PREFIX.length), at: Date.now()});
}).catch(() => {
    // No Tauri backend.
});

listen<CommandAckEvent>("command-ack", (message) => {
    if (message.payload.command !== "MAV_CMD_RUN_PREARM_CHECKS") {
        return;
    }
    reconcilePendingReasons();
    lastPrearmUpdateStore.set(Date.now());
}).catch(() => {
    // No Tauri backend.
});

/**
 * When `armed` last went true, `null` while disarmed. An upper bound on flight time; actual
 * airborne time would need `EXTENDED_SYS_STATE.landed_state`.
 */
const armedSinceStore = createStore<number | null>(null);
let wasArmed = false;

// Module-level, so it updates with no panel mounted. Link state is handled elsewhere; the last
// readings are kept after a drop so they can be shown struck through.
listen<Snapshot>("vehicle", (message) => {
    const state = fromSnapshot(message.payload);
    if (state.armed && !wasArmed) {
        armedSinceStore.set(Date.now());
    } else if (!state.armed && wasArmed) {
        armedSinceStore.set(null);
    }
    wasArmed = state.armed;
    vehicleStore.set(state);

    // ArduPilot stops sending `PreArm:` lines once checks pass, so nothing else would clear the
    // list.
    if (state.prearmPass) {
        pendingReasons = [];
        if (prearmReasonsStore.getSnapshot().length > 0) {
            prearmReasonsStore.set([]);
            lastPrearmUpdateStore.set(Date.now());
        }
    }
}).catch(() => {
    // No Tauri backend.
});

// Same condition `useLiveParams` clears on, so nothing carries over to the next vehicle.
listen<ConnectionStatus>("link-status", (event) => {
    const status = event.payload;
    if (status !== "connected" && status !== "connecting" && status !== "losing") {
        vehicleStore.set(NO_VEHICLE);
        prearmReasonsStore.set([]);
        lastPrearmUpdateStore.set(null);
        armedSinceStore.set(null);
        wasArmed = false;
        pendingReasons = [];
    }
}).catch(() => {});

export function useVehicle(): VehicleState {
    const state = useSyncExternalStore(vehicleStore.subscribe, vehicleStore.getSnapshot);
    const prearmReasons = useSyncExternalStore(prearmReasonsStore.subscribe, prearmReasonsStore.getSnapshot);
    return prearmReasons === state.prearmReasons ? state : {...state, prearmReasons};
}

/** Pair with `useSecondsSince` for a duration. */
export function useArmedSince(): number | null {
    return useSyncExternalStore(armedSinceStore.subscribe, armedSinceStore.getSnapshot);
}

/** `null` until the first recheck cycle. */
export function usePrearmLastUpdate(): number | null {
    return useSyncExternalStore(lastPrearmUpdateStore.subscribe, lastPrearmUpdateStore.getSnapshot);
}

/** For reading outside React, e.g. from a timer. */
export function getVehicleSnapshot(): VehicleState {
    return vehicleStore.getSnapshot();
}
