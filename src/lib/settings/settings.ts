import {DEFAULT_AIRSPACE_SETTINGS, type AirspaceSettings} from "@/lib/airspace/classes.ts";
import type {SpeedUnit} from "@/lib/units/speed.ts";
import type {VerticalSpeedUnit} from "@/lib/units/verticalSpeed.ts";
import type {AltitudeUnit} from "@/lib/units/altitude.ts";
import type {DistanceUnit} from "@/lib/units/distance.ts";

export type DisplayMode = "windowed" | "borderless" | "fullscreen";

export type MapBaseLayer = "esri" | "openfreemap";

/**
 * - `"groundspeed"`: zooms out with speed, which is what decides how fast the view falls
 * behind.
 * - `"altitude"`: zooms out with height, for a wider view during climbs.
 */
export type AutoZoomMode = "off" | "groundspeed" | "altitude";

export interface MapRegionalLayers {
    japanGsi: boolean;
    statkart: boolean;
    usgsNaip: boolean;
}

export const DEFAULT_MAP_REGIONAL_LAYERS: MapRegionalLayers = {
    japanGsi: false,
    statkart: false,
    usgsNaip: false,
};

/**
 * - `"off"`: bypasses the cache entirely.
 * - `"readOnly"`: never adds tiles, to lock in a cache built before a flight.
 * - `"readWrite"`: caches on a miss.
 */
export type MapCacheMode = "off" | "readOnly" | "readWrite";

export type MapCacheProvider = "esri" | "openfreemap" | "japanGsi" | "statkart" | "usgsNaip";

export type MapCacheProviders = Record<MapCacheProvider, boolean>;

export const DEFAULT_MAP_CACHE_PROVIDERS: MapCacheProviders = {
    esri: true,
    openfreemap: true,
    japanGsi: true,
    statkart: true,
    usgsNaip: true,
};

/**
 * Where the manual-control sticks start when they take over from the RC input.
 * - `"none"`: roll/pitch/yaw centered, throttle at minimum.
 * - `"throttle"`: throttle matches the transmitter, the rest centered.
 * - `"all"`: every stick matches the transmitter.
 *
 * An armed vehicle's throttle never starts at minimum; see `seedSticks` in `JoystickInput.tsx`.
 */
export type RcOverrideMatch = "none" | "throttle" | "all";

/** `ask` prompts in the CLI panel. */
export type CliPolicy = "allow" | "ask" | "block";

/**
 * The rows of Settings › CLI › Permissions. `whileArmed` also applies while armed; the stricter
 * wins.
 */
export interface CliPermissions {
    reads: CliPolicy;
    logs: CliPolicy;
    params: CliPolicy;
    scripts: CliPolicy;
    reboot: CliPolicy;
    whileArmed: CliPolicy;
}

export const DEFAULT_CLI_PERMISSIONS: CliPermissions = {
    reads: "allow",
    logs: "allow",
    params: "ask",
    scripts: "ask",
    reboot: "ask",
    whileArmed: "block",
};

/** Days kept on disk; `0` keeps it forever. */
export const CLI_HISTORY_OPTIONS = [7, 30, 90, 0] as const;

/** App preferences, never sent to the vehicle. */
export interface Settings {
    confirmDisconnectWhenArmed: boolean;
    displayMode: DisplayMode;
    /** Display only; editable fields keep their wire unit. See units/speed.ts. */
    speedUnit: SpeedUnit;
    /** Separate because climb rate is conventionally in ft/min. */
    verticalSpeedUnit: VerticalSpeedUnit;
    /** Display only; see units/altitude.ts for what's excluded. */
    altitudeUnit: AltitudeUnit;
    distanceUnit: DistanceUnit;
    mapBaseLayer: MapBaseLayer;
    mapRegionalLayers: MapRegionalLayers;
    /** The only source of truth for which layers are drawn; the View menu writes here too. */
    airspace: AirspaceSettings;
    /** Repeats before a console line folds into one row with a `×N` count. */
    consoleCollapseThreshold: number;
    /** Only on a deliberate disconnect; a lost link keeps its log. */
    clearConsoleOnDisconnect: boolean;
    /** Compresses the marker along pitch and roll to suggest attitude. */
    markerTilt: boolean;
    telemetrySparklines: boolean;
    /** Seconds between MAV_CMD_RUN_PREARM_CHECKS while disarmed. Applies on next connection. */
    prearmCheckInterval: number;
    /** Hz for attitude, position, VFR_HUD and RC channels. Applies on next connection. */
    telemRateHz: number;
    /** Blocks of a script on their way to or from the vehicle at once. Applies on next transfer. */
    scriptTransferBlocks: number;
    autoZoomMode: AutoZoomMode;
    mapCacheMode: MapCacheMode;
    /** Megabytes. Enforced on write by evicting the oldest tiles. */
    mapCacheMaxSizeMb: number;
    /** Days; `0` never expires. Older tiles are refetched, and still used if that fails. */
    mapCacheMaxAgeDays: number;
    /** Lower-zoom tiles are too few to be worth caching. */
    mapCacheMinZoom: number;
    /**
     * Tile count roughly quadruples per zoom level, so this decides how much disk a region
     * costs.
     */
    mapCacheMaxZoom: number;
    /** `false` disables caching for that source. */
    mapCacheProviders: MapCacheProviders;
    rcOverrideMatch: RcOverrideMatch;
    /** Off by default: while on, any program running as this user can send requests. */
    cliEnabled: boolean;
    cliPermissions: CliPermissions;
    cliHistoryDays: number;
}

/** At least two lines are needed to collapse. */
export const MIN_CONSOLE_COLLAPSE_THRESHOLD = 2;

export const MIN_PREARM_CHECK_INTERVAL = 1;
export const MAX_PREARM_CHECK_INTERVAL = 60;
export const MIN_TELEM_RATE_HZ = 1;
/** Must not exceed the backend's 20 Hz emit throttle. */
export const MAX_TELEM_RATE_HZ = 20;

/** ArduPilot queues 5 and drops any more. Same limit as `MAX_BLOCKS` in `scripting/ftp_protocol.rs`. */
export const SCRIPT_TRANSFER_BLOCKS_OPTIONS = [1, 2, 3, 4, 5] as const;
/** Fills a default SiK radio's transmit window. Same as `DEFAULT_BLOCKS` in `scripting/vehicle_cache.rs`. */
export const RECOMMENDED_SCRIPT_TRANSFER_BLOCKS = 3;

/** Below this, nearly every write would evict. */
export const MIN_MAP_CACHE_MB = 64;

export const MIN_MAP_CACHE_ZOOM = 0;
export const MAX_MAP_CACHE_ZOOM = 19;

export const DEFAULT_SETTINGS: Settings = {
    confirmDisconnectWhenArmed: true,
    displayMode: "windowed",
    speedUnit: "mps",
    verticalSpeedUnit: "mps",
    altitudeUnit: "m",
    distanceUnit: "m",
    mapBaseLayer: "esri",
    mapRegionalLayers: DEFAULT_MAP_REGIONAL_LAYERS,
    airspace: DEFAULT_AIRSPACE_SETTINGS,
    consoleCollapseThreshold: MIN_CONSOLE_COLLAPSE_THRESHOLD,
    clearConsoleOnDisconnect: false,
    markerTilt: false,
    telemetrySparklines: true,
    prearmCheckInterval: 3,
    telemRateHz: 20,
    scriptTransferBlocks: RECOMMENDED_SCRIPT_TRANSFER_BLOCKS,
    autoZoomMode: "off",
    mapCacheMode: "readWrite",
    mapCacheMaxSizeMb: 512,
    mapCacheMaxAgeDays: 0,
    mapCacheMinZoom: MIN_MAP_CACHE_ZOOM,
    mapCacheMaxZoom: 18,
    mapCacheProviders: DEFAULT_MAP_CACHE_PROVIDERS,
    rcOverrideMatch: "throttle",
    cliEnabled: false,
    cliPermissions: DEFAULT_CLI_PERMISSIONS,
    cliHistoryDays: 30,
};
