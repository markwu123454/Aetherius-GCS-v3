export type FixType = "none" | "2d" | "3d" | "dgps" | "rtk-float" | "rtk-fixed";

/** How ArduPilot tags a failing arming check in STATUSTEXT. */
export const PREARM_TEXT_PREFIX = "PreArm: ";

export interface PrearmReason {
    /** Without `PREARM_TEXT_PREFIX`. */
    text: string;
    /** Epoch ms when it was first reported, across consecutive check cycles. */
    since: number;
}

/**
 * `"gps"` is the vehicle's own fix. The others stand in while it reports 0,0: the computer's
 * location, or SITL's default.
 */
export type PositionSource = "gps" | "device" | "sitl";

export interface VehiclePosition {
    lat: number;
    lon: number;
    /** Meters above home, not sea level. */
    alt: number;
    /** Degrees, 0-359. */
    heading: number;
    source: PositionSource;
}

export interface VehicleAttitude {
    /** Degrees; positive is right wing down. */
    roll: number;
    /** Degrees; positive is nose up. */
    pitch: number;
    /**
     * Degrees, -180..180, from the EKF rather than GPS course, which is meaningless while the
     * vehicle is rotated by hand.
     */
    yaw: number;
    /** Degrees/second. Tells a vehicle at rest from one being handled. */
    rollRateDps: number;
    pitchRateDps: number;
    yawRateDps: number;
}

export interface HomePosition {
    lat: number;
    lon: number;
}

/** Only the kinds the UI treats differently. */
export type VehicleKind = "plane" | "multirotor" | "other";

export interface VehicleState {
    connected: boolean;
    armed: boolean;
    mode: string;
    /** The raw code `mode` came from, which `setMode` needs. `null` until a HEARTBEAT. */
    customMode: number | null;
    /**
     * `null` until the first GLOBAL_POSITION_INT, and while a 0,0 report waits on the
     * computer's location.
     */
    position: VehiclePosition | null;
    /** ArduPilot's recorded home. `null` until HOME_POSITION arrives. */
    home: HomePosition | null;
    attitude: VehicleAttitude | null;
    /** m/s */
    groundspeed: number | null;
    /** m/s, from the pitot sensor. Only meaningful on planes. */
    airspeed: number | null;
    /** m/s, positive climbing. */
    climbRate: number | null;
    /** 0-100 percent. */
    throttle: number | null;
    vehicleKind: VehicleKind | null;
    /**
     * From SYS_STATUS, the only prearm signal the status strip may show. `null` is unknown,
     * which must not read as a failure.
     */
    prearmPass: boolean | null;
    /** From the latest recheck cycle; empty once `prearmPass` is true. */
    prearmReasons: PrearmReason[];
    /** ARMING_CHECK categories the operator has switched off. */
    disabledChecks: string[];
    battery: {voltage: number; current: number; consumed: number; percent: number};
    gps: {fix: FixType; satellites: number; hdop: number};
    link: {rssi: number; lossPercent: number};
    ekf: {ok: boolean; vibe: number};
    /** Degrees the wind comes FROM, and m/s. */
    wind: {dir: number; speed: number} | null;
    /** Meters; `xtrackError` is signed. */
    nav: {wpDist: number; xtrackError: number} | null;
    /** `null` until MISSION_CURRENT arrives, typically once AUTO starts. */
    currentWp: number | null;
    /** FC 5V rail and servo rail, volts. */
    power: {boardVoltage: number; servoVoltage: number} | null;
    /** `null` until AUTOPILOT_VERSION is answered. */
    firmware: FirmwareVersionInfo | null;
    /** Last packet of any kind; decides staleness. */
    updatedAt: number;
}

/** ArduPilot's `FIRMWARE_VERSION_TYPE`, not the `.apj` manifest's similar string. */
export type FirmwareReleaseType = "dev" | "alpha" | "beta" | "rc" | "official" | "unknown";

export interface FirmwareVersionInfo {
    major: number;
    minor: number;
    patch: number;
    releaseType: FirmwareReleaseType;
    /** First 8 bytes, hex; `null` if not reported. */
    gitHash: string | null;
    /** Raw from AUTOPILOT_VERSION; the USB match gives a friendlier name. */
    boardVersion: number;
    vendorId: number;
    productId: number;
}

const RELEASE_TYPES: Record<number, FirmwareReleaseType> = {
    0: "dev",
    64: "alpha",
    128: "beta",
    192: "rc",
    255: "official",
};

export function releaseTypeOf(raw: number): FirmwareReleaseType {
    return RELEASE_TYPES[raw] ?? "unknown";
}

export function releaseTypeLabel(type: FirmwareReleaseType): string {
    switch (type) {
        case "dev":
            return "Dev";
        case "alpha":
            return "Alpha";
        case "beta":
            return "Beta";
        case "rc":
            return "RC";
        case "official":
            return "Stable";
        case "unknown":
            return "Unknown";
    }
}

/** "V4.5.7 (Stable)" */
export function firmwareVersionLabel(fw: FirmwareVersionInfo): string {
    return `V${fw.major}.${fw.minor}.${fw.patch} (${releaseTypeLabel(fw.releaseType)})`;
}

/** Milliseconds. */
export const STALE_AFTER = 3_000;

export type AlertLevel = "none" | "warn" | "danger";

const SEVERITY: Record<AlertLevel, number> = {none: 0, warn: 1, danger: 2};

export function worst(a: AlertLevel, b: AlertLevel): AlertLevel {
    return SEVERITY[a] >= SEVERITY[b] ? a : b;
}

/** Excludes link health, so there's only one notion of "stale". */
export function alertLevel(state: VehicleState): AlertLevel {
    if (state.battery.percent <= 15 || state.gps.fix === "none") {
        return "danger";
    }
    if (!state.ekf.ok || state.battery.percent <= 25 || state.link.lossPercent > 5) {
        return "warn";
    }
    if (state.prearmPass === false && !state.armed) {
        return "warn";
    }
    return "none";
}

const EARTH_RADIUS_M = 6_371_000;

export function distanceMeters(a: {lat: number; lon: number}, b: {lat: number; lon: number}): number {
    const toRad = (deg: number) => (deg * Math.PI) / 180;
    const dLat = toRad(b.lat - a.lat);
    const dLon = toRad(b.lon - a.lon);
    const sinDLat = Math.sin(dLat / 2);
    const sinDLon = Math.sin(dLon / 2);
    const h = sinDLat * sinDLat + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * sinDLon * sinDLon;
    return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(h));
}

export function fixLabel(fix: FixType): string {
    switch (fix) {
        case "none":
            return "NO FIX";
        case "2d":
            return "2D";
        case "3d":
            return "3D";
        case "dgps":
            return "DGPS";
        case "rtk-float":
            return "RTK FLT";
        case "rtk-fixed":
            return "RTK FIX";
    }
}
