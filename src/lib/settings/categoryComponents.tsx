import {ReactElement, useEffect, useState, useSyncExternalStore} from "react";
import {revealItemInDir} from "@tauri-apps/plugin-opener";
import {cliHistoryDir, cliStore} from "@/lib/cli/cli.ts";
import {
    AutoZoomMode,
    CLI_HISTORY_OPTIONS,
    CliPermissions,
    CliPolicy,
    DisplayMode,
    MapBaseLayer,
    MapCacheMode,
    MapCacheProvider,
    MapRegionalLayers,
    MIN_CONSOLE_COLLAPSE_THRESHOLD,
    MIN_TELEM_RATE_HZ,
    MAX_TELEM_RATE_HZ,
    MIN_PREARM_CHECK_INTERVAL,
    MAX_PREARM_CHECK_INTERVAL,
    MIN_MAP_CACHE_MB,
    MIN_MAP_CACHE_ZOOM,
    MAX_MAP_CACHE_ZOOM,
    RcOverrideMatch,
    RECOMMENDED_SCRIPT_TRANSFER_BLOCKS,
    SCRIPT_TRANSFER_BLOCKS_OPTIONS,
} from "./settings.ts";
import {SettingsApi} from "./useSettings.ts";
import {AIRSPACE_CLASSES, type AirspaceClass, type AirspaceClassSettings} from "@/lib/airspace/classes.ts";
import {resolveToken} from "@/lib/airspace/airspace.ts";
import {SPEED_UNITS} from "@/lib/units/speed.ts";
import {VERTICAL_SPEED_UNITS} from "@/lib/units/verticalSpeed.ts";
import {ALTITUDE_UNITS} from "@/lib/units/altitude.ts";
import {DISTANCE_UNITS} from "@/lib/units/distance.ts";
import {clearMapCache, getMapCacheSizeBytes} from "@/lib/map/tileCache.ts";

export type SettingsCategoryComponent = (props: {settings: SettingsApi}) => ReactElement;

function clampedInt(value: number, min: number, max: number): number {
    return Math.max(min, Math.min(max, Math.round(value)));
}

function UnitRow<T extends string>({
    name,
    label,
    options,
    value,
    onChange,
}: {
    name: string;
    label: string;
    options: {value: T; label: string; suffix: string}[];
    value: T;
    onChange: (value: T) => void;
}) {
    return (
        <div className="flex flex-col gap-1">
            <span className="text-body text-text-primary">{label}</span>
            <div className="flex flex-wrap gap-x-4 gap-y-1" role="radiogroup" aria-label={`${label} unit`}>
                {options.map((opt) => (
                    <label key={opt.value} className="flex items-center gap-2 text-body text-text-secondary">
                        <input
                            type="radio"
                            name={name}
                            checked={value === opt.value}
                            onChange={() => onChange(opt.value)}
                        />
                        {opt.label}
                        <span className="text-label text-text-helper">{opt.suffix}</span>
                    </label>
                ))}
            </div>
        </div>
    );
}

function ConnectionSettings({settings}: {settings: SettingsApi}) {
    return (
        <div className="flex flex-col gap-8">
            <section className="flex flex-col gap-2">
                <h2 className="text-heading text-text-primary">Connection</h2>
                <label className="flex items-center gap-2 text-body text-text-secondary">
                    <input
                        type="checkbox"
                        checked={settings.confirmDisconnectWhenArmed}
                        onChange={(event) => settings.set("confirmDisconnectWhenArmed", event.target.checked)}
                    />
                    Confirm before disconnecting an armed vehicle
                </label>
            </section>

            <section className="flex flex-col gap-2 border-t border-border-subtle pt-6">
                <h2 className="text-heading text-text-primary">Link</h2>
                <p className="text-label text-text-helper">Changes take effect on next connection.</p>

                <label className="flex items-center gap-2 text-body text-text-secondary">
                    Recheck prearm every
                    <input
                        type="number"
                        min={MIN_PREARM_CHECK_INTERVAL}
                        max={MAX_PREARM_CHECK_INTERVAL}
                        step={1}
                        value={settings.prearmCheckInterval}
                        onChange={(event) => {
                            const v = event.target.valueAsNumber;
                            if (Number.isFinite(v)) settings.set("prearmCheckInterval", clampedInt(v, MIN_PREARM_CHECK_INTERVAL, MAX_PREARM_CHECK_INTERVAL));
                        }}
                        className="w-16 border-b border-border-strong bg-layer-02 px-2 py-1 text-center font-mono text-body text-text-primary"
                    />
                    s
                </label>

                <label className="flex items-center gap-2 text-body text-text-secondary">
                    Telemetry rate
                    <input
                        type="number"
                        min={MIN_TELEM_RATE_HZ}
                        max={MAX_TELEM_RATE_HZ}
                        step={1}
                        value={settings.telemRateHz}
                        onChange={(event) => {
                            const v = event.target.valueAsNumber;
                            if (Number.isFinite(v)) settings.set("telemRateHz", clampedInt(v, MIN_TELEM_RATE_HZ, MAX_TELEM_RATE_HZ));
                        }}
                        className="w-16 border-b border-border-strong bg-layer-02 px-2 py-1 text-center font-mono text-body text-text-primary"
                    />
                    Hz
                </label>
            </section>

            <section className="flex flex-col gap-2 border-t border-border-subtle pt-6">
                <h2 className="text-heading text-text-primary">Script transfers</h2>
                <label className="flex items-center gap-2 text-body text-text-secondary">
                    Blocks at once
                    <select
                        value={settings.scriptTransferBlocks}
                        onChange={(event) => settings.set("scriptTransferBlocks", Number(event.target.value))}
                        className="border-b border-border-strong bg-layer-02 px-2 py-1 text-body text-text-primary"
                    >
                        {SCRIPT_TRANSFER_BLOCKS_OPTIONS.map((blocks) => (
                            <option key={blocks} value={blocks}>
                                {blocks === RECOMMENDED_SCRIPT_TRANSFER_BLOCKS ? `${blocks} (recommended)` : blocks}
                            </option>
                        ))}
                    </select>
                </label>
            </section>
        </div>
    );
}

const DISPLAY_MODES: {value: DisplayMode; label: string}[] = [
    {value: "windowed", label: "Windowed"},
    {value: "borderless", label: "Borderless"},
    {value: "fullscreen", label: "Full screen"},
];

const SWATCH_TOKENS = [
    "--color-blue-60",
    "--color-blue-40",
    "--color-red-50",
    "--color-orange-40",
    "--color-yellow-30",
    "--color-green-50",
    "--color-gray-50",
];

function AirspaceClassRow({
    id,
    label,
    value,
    defaultColor,
    onChange,
}: {
    id: AirspaceClass;
    label: string;
    value: AirspaceClassSettings;
    defaultColor: string;
    onChange: (patch: Partial<AirspaceClassSettings>) => void;
}) {
    const color = value.color ?? defaultColor;

    return (
        <div className="flex flex-col gap-2 border-b border-border-subtle py-3 last:border-b-0">
            <div className="flex items-center gap-3">
                <label className="flex flex-1 items-center gap-2 text-body text-text-secondary">
                    <input
                        type="checkbox"
                        checked={value.visible}
                        onChange={(event) => onChange({visible: event.target.checked})}
                    />
                    {label}
                </label>

                <label className="flex items-center gap-2 text-label text-text-secondary">
                    <input
                        type="checkbox"
                        checked={value.dashed}
                        onChange={(event) => onChange({dashed: event.target.checked})}
                    />
                    Dashed
                </label>
            </div>

            <div className="flex items-center gap-2 pl-6">
                {SWATCH_TOKENS.map((token) => {
                    const swatch = resolveToken(token);
                    const selected = color.toLowerCase() === swatch.toLowerCase();
                    return (
                        <button
                            key={token}
                            type="button"
                            aria-label={`${label} colour ${token.replace("--color-", "")}`}
                            aria-pressed={selected}
                            onClick={() => onChange({color: swatch})}
                            style={{backgroundColor: swatch}}
                            className={[
                                "h-5 w-5 border",
                                selected ? "border-focus ring-1 ring-focus" : "border-border-subtle",
                            ].join(" ")}
                        />
                    );
                })}

                <input
                    type="color"
                    aria-label={`${label} custom colour`}
                    value={color}
                    onChange={(event) => onChange({color: event.target.value})}
                    className="h-5 w-8 border border-border-subtle bg-layer-01"
                />

                <button
                    type="button"
                    onClick={() => onChange({color: null})}
                    disabled={value.color === null}
                    className="text-label text-text-secondary hover:text-text-primary disabled:text-text-disabled"
                >
                    Reset
                </button>

                <span className="ml-auto font-mono text-label text-text-helper">{id.toUpperCase()}</span>
            </div>
        </div>
    );
}

const BASE_LAYER_OPTIONS: {value: MapBaseLayer; label: string}[] = [
    {value: "esri", label: "ESRI World Imagery"},
    {value: "openfreemap", label: "OpenFreeMap"},
];

const AUTO_ZOOM_MODES: {value: AutoZoomMode; label: string}[] = [
    {value: "off", label: "Off"},
    {value: "groundspeed", label: "By groundspeed"},
    {value: "altitude", label: "By altitude"},
];

const MAP_CACHE_MODES: {value: MapCacheMode; label: string}[] = [
    {value: "off", label: "Off"},
    {value: "readOnly", label: "Read-only"},
    {value: "readWrite", label: "Read + write"},
];

const MAP_CACHE_PROVIDER_OPTIONS: {key: MapCacheProvider; label: string}[] = [
    {key: "esri", label: "ESRI World Imagery"},
    {key: "openfreemap", label: "OpenFreeMap"},
    {key: "japanGsi", label: "Japan — GSI Seamless Photo"},
    {key: "statkart", label: "Norway — Kartverket Topo4"},
    {key: "usgsNaip", label: "US — USGS NAIP"},
];

function bytesToMb(bytes: number): string {
    return (bytes / (1024 * 1024)).toFixed(1);
}

type SizeUnit = "mb" | "gb";

/** `unit` is only for display; the setting is always in megabytes. */
function MapCacheSizeInput({settings}: {settings: SettingsApi}) {
    const [unit, setUnit] = useState<SizeUnit>("mb");
    const disabled = settings.mapCacheMode === "off";
    const displayValue = unit === "gb" ? settings.mapCacheMaxSizeMb / 1024 : settings.mapCacheMaxSizeMb;

    const commit = (raw: number) => {
        if (!Number.isFinite(raw) || raw <= 0) return;
        const mb = unit === "gb" ? raw * 1024 : raw;
        settings.set("mapCacheMaxSizeMb", Math.max(MIN_MAP_CACHE_MB, Math.round(mb)));
    };

    return (
        <label className="flex items-center gap-2 text-body text-text-secondary">
            Limit
            <input
                type="number"
                min={unit === "gb" ? MIN_MAP_CACHE_MB / 1024 : MIN_MAP_CACHE_MB}
                step={unit === "gb" ? 0.1 : 64}
                disabled={disabled}
                value={Math.round(displayValue * 100) / 100}
                onChange={(event) => commit(event.target.valueAsNumber)}
                className="w-24 border-b border-border-strong bg-layer-02 px-2 py-1 text-center font-mono text-body text-text-primary disabled:text-text-disabled"
            />
            <select
                value={unit}
                disabled={disabled}
                onChange={(event) => setUnit(event.target.value as SizeUnit)}
                className="border-b border-border-strong bg-layer-02 px-1 py-1 text-body text-text-primary disabled:text-text-disabled"
            >
                <option value="mb">MB</option>
                <option value="gb">GB</option>
            </select>
        </label>
    );
}

function MapCacheUsage() {
    const [sizeBytes, setSizeBytes] = useState<number | null>(null);
    const [clearing, setClearing] = useState(false);

    useEffect(() => {
        let cancelled = false;
        getMapCacheSizeBytes().then((bytes) => {
            if (!cancelled) setSizeBytes(bytes);
        });
        return () => {
            cancelled = true;
        };
    }, []);

    const handleClear = async () => {
        setClearing(true);
        try {
            await clearMapCache();
            setSizeBytes(0);
        } finally {
            setClearing(false);
        }
    };

    return (
        <div className="flex items-center gap-3">
            <span className="text-label text-text-helper">
                {sizeBytes === null ? "—" : `${bytesToMb(sizeBytes)} MB cached`}
            </span>
            <button
                type="button"
                onClick={handleClear}
                disabled={clearing || !sizeBytes}
                className="text-label text-text-secondary hover:text-text-primary disabled:text-text-disabled"
            >
                Clear cache
            </button>
        </div>
    );
}

const REGIONAL_LAYER_OPTIONS: {key: keyof MapRegionalLayers; label: string}[] = [
    {key: "japanGsi", label: "Japan — GSI Seamless Photo"},
    {key: "statkart", label: "Norway — Kartverket Topo4"},
    {key: "usgsNaip", label: "US — USGS NAIP"},
];

function DisplaySettings({settings}: {settings: SettingsApi}) {
    const updateAirspace = (id: AirspaceClass, patch: Partial<AirspaceClassSettings>) =>
        settings.set("airspace", {
            ...settings.airspace,
            [id]: {...settings.airspace[id], ...patch},
        });

    return (
        <div className="flex flex-col gap-8">
            <section className="flex flex-col gap-2">
                <h2 className="text-heading text-text-primary">Display</h2>
                <div className="flex flex-col gap-1" role="radiogroup" aria-label="Display mode">
                    {DISPLAY_MODES.map((mode) => (
                        <label
                            key={mode.value}
                            className="flex items-center gap-2 text-body text-text-secondary"
                        >
                            <input
                                type="radio"
                                name="display-mode"
                                checked={settings.displayMode === mode.value}
                                onChange={() => settings.set("displayMode", mode.value)}
                            />
                            {mode.label}
                        </label>
                    ))}
                </div>
                <label className="flex items-center gap-2 text-body text-text-secondary">
                    <input
                        type="checkbox"
                        checked={settings.markerTilt}
                        onChange={(event) => settings.set("markerTilt", event.target.checked)}
                    />
                    Tilt map marker with vehicle attitude (multirotor only)
                </label>
            </section>

            <section className="flex flex-col gap-2 border-t border-border-subtle pt-6">
                <h2 className="text-heading text-text-primary">Auto-zoom</h2>
                <div className="flex flex-col gap-1" role="radiogroup" aria-label="Auto-zoom">
                    {AUTO_ZOOM_MODES.map((mode) => (
                        <label key={mode.value} className="flex items-start gap-2 text-body text-text-secondary">
                            <input
                                type="radio"
                                name="auto-zoom-mode"
                                className="mt-0.5"
                                checked={settings.autoZoomMode === mode.value}
                                onChange={() => settings.set("autoZoomMode", mode.value)}
                            />
                            {mode.label}
                        </label>
                    ))}
                </div>
            </section>

            <section className="flex flex-col gap-4 border-t border-border-subtle pt-6">
                <h2 className="text-heading text-text-primary">Units</h2>

                <UnitRow
                    name="speed-unit"
                    label="Speed"
                    options={SPEED_UNITS}
                    value={settings.speedUnit}
                    onChange={(v) => settings.set("speedUnit", v)}
                />

                <UnitRow
                    name="vertical-speed-unit"
                    label="Climb rate"
                    options={VERTICAL_SPEED_UNITS}
                    value={settings.verticalSpeedUnit}
                    onChange={(v) => settings.set("verticalSpeedUnit", v)}
                />

                <UnitRow
                    name="altitude-unit"
                    label="Altitude"
                    options={ALTITUDE_UNITS}
                    value={settings.altitudeUnit}
                    onChange={(v) => settings.set("altitudeUnit", v)}
                />

                <UnitRow
                    name="distance-unit"
                    label="Distance"
                    options={DISTANCE_UNITS}
                    value={settings.distanceUnit}
                    onChange={(v) => settings.set("distanceUnit", v)}
                />
            </section>

            <section className="flex flex-col gap-2 border-t border-border-subtle pt-6">
                <h2 className="text-heading text-text-primary">Base map</h2>
                <div className="flex flex-col gap-1" role="radiogroup" aria-label="Base map">
                    {BASE_LAYER_OPTIONS.map((opt) => (
                        <label key={opt.value} className="flex items-start gap-2 text-body text-text-secondary">
                            <input
                                type="radio"
                                name="map-base-layer"
                                className="mt-0.5"
                                checked={settings.mapBaseLayer === opt.value}
                                onChange={() => settings.set("mapBaseLayer", opt.value)}
                            />
                            {opt.label}
                        </label>
                    ))}
                </div>
            </section>

            <section className="flex flex-col gap-2 border-t border-border-subtle pt-6">
                <h2 className="text-heading text-text-primary">Regional overlays</h2>
                <div className="flex flex-col gap-1">
                    {REGIONAL_LAYER_OPTIONS.map((opt) => (
                        <label key={opt.key} className="flex items-start gap-2 text-body text-text-secondary">
                            <input
                                type="checkbox"
                                className="mt-0.5"
                                checked={settings.mapRegionalLayers[opt.key]}
                                onChange={(event) =>
                                    settings.set("mapRegionalLayers", {
                                        ...settings.mapRegionalLayers,
                                        [opt.key]: event.target.checked,
                                    })
                                }
                            />
                            {opt.label}
                        </label>
                    ))}
                </div>
            </section>

            <section className="flex flex-col gap-2 border-t border-border-subtle pt-6">
                <h2 className="text-heading text-text-primary">Map cache</h2>
                <div className="flex flex-col gap-1" role="radiogroup" aria-label="Map cache mode">
                    {MAP_CACHE_MODES.map((mode) => (
                        <label key={mode.value} className="flex items-start gap-2 text-body text-text-secondary">
                            <input
                                type="radio"
                                name="map-cache-mode"
                                className="mt-0.5"
                                checked={settings.mapCacheMode === mode.value}
                                onChange={() => settings.set("mapCacheMode", mode.value)}
                            />
                            {mode.label}
                        </label>
                    ))}
                </div>

                <MapCacheSizeInput settings={settings}/>

                <label className="flex items-center gap-2 text-body text-text-secondary">
                    Refresh after
                    <input
                        type="number"
                        min={0}
                        step={1}
                        disabled={settings.mapCacheMode === "off"}
                        value={settings.mapCacheMaxAgeDays}
                        onChange={(event) => {
                            const v = event.target.valueAsNumber;
                            if (Number.isFinite(v)) settings.set("mapCacheMaxAgeDays", Math.max(0, Math.round(v)));
                        }}
                        className="w-16 border-b border-border-strong bg-layer-02 px-2 py-1 text-center font-mono text-body text-text-primary disabled:text-text-disabled"
                    />
                    days (0 = never)
                </label>

                <div className="flex items-center gap-2 text-body text-text-secondary">
                    Cache zoom
                    <input
                        type="number"
                        min={MIN_MAP_CACHE_ZOOM}
                        max={settings.mapCacheMaxZoom}
                        step={1}
                        disabled={settings.mapCacheMode === "off"}
                        value={settings.mapCacheMinZoom}
                        onChange={(event) => {
                            const v = event.target.valueAsNumber;
                            if (Number.isFinite(v)) settings.set("mapCacheMinZoom", clampedInt(v, MIN_MAP_CACHE_ZOOM, settings.mapCacheMaxZoom));
                        }}
                        className="w-14 border-b border-border-strong bg-layer-02 px-2 py-1 text-center font-mono text-body text-text-primary disabled:text-text-disabled"
                    />
                    to
                    <input
                        type="number"
                        min={settings.mapCacheMinZoom}
                        max={MAX_MAP_CACHE_ZOOM}
                        step={1}
                        disabled={settings.mapCacheMode === "off"}
                        value={settings.mapCacheMaxZoom}
                        onChange={(event) => {
                            const v = event.target.valueAsNumber;
                            if (Number.isFinite(v)) settings.set("mapCacheMaxZoom", clampedInt(v, settings.mapCacheMinZoom, MAX_MAP_CACHE_ZOOM));
                        }}
                        className="w-14 border-b border-border-strong bg-layer-02 px-2 py-1 text-center font-mono text-body text-text-primary disabled:text-text-disabled"
                    />
                </div>

                <div className="flex flex-col gap-1">
                    <span className="text-body text-text-secondary">Cache these sources</span>
                    <div className="flex flex-wrap gap-x-4 gap-y-1">
                        {MAP_CACHE_PROVIDER_OPTIONS.map((opt) => (
                            <label key={opt.key} className="flex items-center gap-2 text-label text-text-secondary">
                                <input
                                    type="checkbox"
                                    disabled={settings.mapCacheMode === "off"}
                                    checked={settings.mapCacheProviders[opt.key]}
                                    onChange={(event) =>
                                        settings.set("mapCacheProviders", {
                                            ...settings.mapCacheProviders,
                                            [opt.key]: event.target.checked,
                                        })
                                    }
                                />
                                {opt.label}
                            </label>
                        ))}
                    </div>
                </div>

                <MapCacheUsage/>
            </section>

            <section className="flex max-w-2xl flex-col gap-1 border-t border-border-subtle pt-6">
                <h2 className="text-heading text-text-primary">Airspace</h2>
                {AIRSPACE_CLASSES.map((definition) => (
                    <AirspaceClassRow
                        key={definition.id}
                        id={definition.id}
                        label={definition.label}
                        value={settings.airspace[definition.id]}
                        defaultColor={resolveToken(definition.colorToken)}
                        onChange={(patch) => updateAirspace(definition.id, patch)}
                    />
                ))}
            </section>
        </div>
    );
}

function PanelsSettings({settings}: {settings: SettingsApi}) {
    return (
        <div className="flex flex-col gap-8">
            <section className="flex flex-col gap-2">
                <h2 className="text-heading text-text-primary">Console</h2>
                <label className="flex items-center gap-2 text-body text-text-secondary">
                    Collapse a repeated line after
                    <input
                        type="number"
                        min={MIN_CONSOLE_COLLAPSE_THRESHOLD}
                        step={1}
                        value={settings.consoleCollapseThreshold}
                        onChange={(event) => {
                            const value = event.target.valueAsNumber;
                            if (Number.isFinite(value)) {
                                settings.set(
                                    "consoleCollapseThreshold",
                                    Math.max(MIN_CONSOLE_COLLAPSE_THRESHOLD, Math.round(value)),
                                );
                            }
                        }}
                        className="w-16 border-b border-border-strong bg-layer-02 px-2 py-1 text-center font-mono text-body text-text-primary"
                    />
                    repeats
                </label>
                <label className="flex items-center gap-2 text-body text-text-secondary">
                    <input
                        type="checkbox"
                        checked={settings.clearConsoleOnDisconnect}
                        onChange={(event) => settings.set("clearConsoleOnDisconnect", event.target.checked)}
                    />
                    Clear on disconnect
                </label>
            </section>

            <section className="flex flex-col gap-2 border-t border-border-subtle pt-6">
                <h2 className="text-heading text-text-primary">Telemetry</h2>
                <label className="flex items-center gap-2 text-body text-text-secondary">
                    <input
                        type="checkbox"
                        checked={settings.telemetrySparklines}
                        onChange={(event) => settings.set("telemetrySparklines", event.target.checked)}
                    />
                    Show sparklines on telemetry rows
                </label>
            </section>
        </div>
    );
}

const RC_OVERRIDE_MATCH_MODES: {value: RcOverrideMatch; label: string; description: string}[] = [
    {value: "none", label: "Don't match", description: "Sticks start centered, throttle at minimum"},
    {value: "throttle", label: "Match throttle", description: "Throttle starts where the transmitter's is, other sticks centered"},
    {value: "all", label: "Match all", description: "Every stick starts where the transmitter's is"},
];

function FlightSettings({settings}: {settings: SettingsApi}) {
    return (
        <div className="flex flex-col gap-8">
            <section className="flex flex-col gap-2">
                <h2 className="text-heading text-text-primary">Manual control</h2>
                <div className="flex flex-col gap-1" role="radiogroup" aria-label="RC override starting position">
                    {RC_OVERRIDE_MATCH_MODES.map((mode) => (
                        <label key={mode.value} className="flex items-start gap-2 text-body text-text-secondary">
                            <input
                                type="radio"
                                name="rc-override-match"
                                className="mt-0.5"
                                checked={settings.rcOverrideMatch === mode.value}
                                onChange={() => settings.set("rcOverrideMatch", mode.value)}
                            />
                            <span>
                                {mode.label}
                                <span className="ml-2 text-label text-text-helper">{mode.description}</span>
                            </span>
                        </label>
                    ))}
                </div>
                <p className="text-label text-text-helper">
                    While armed, throttle always starts at what the vehicle is currently flying on,
                    whichever option is picked. If that isn't known, the override won't engage.
                </p>
            </section>
        </div>
    );
}

const CLI_POLICIES: {value: CliPolicy; label: string}[] = [
    {value: "allow", label: "Allow"},
    {value: "ask", label: "Ask"},
    {value: "block", label: "Block"},
];

const CLI_PERMISSION_ROWS: {key: keyof CliPermissions; label: string}[] = [
    {key: "reads", label: "Reads"},
    {key: "logs", label: "Log files"},
    {key: "params", label: "Parameter writes"},
    {key: "scripts", label: "Script writes"},
    {key: "reboot", label: "Reboot"},
];

function PolicySwitcher({label, value, onChange}: {label: string; value: CliPolicy; onChange: (value: CliPolicy) => void}) {
    return (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <span className="w-44 text-body text-text-secondary">{label}</span>
            <div role="group" aria-label={label} className="flex">
                {CLI_POLICIES.map((policy) => {
                    const selected = value === policy.value;
                    return (
                        <button
                            key={policy.value}
                            type="button"
                            aria-pressed={selected}
                            onClick={() => onChange(policy.value)}
                            className={[
                                "-ml-px h-control-sm min-w-[72px] border border-border-strong px-4 text-body first:ml-0",
                                selected
                                    ? "bg-text-primary text-background"
                                    : "text-text-secondary hover:bg-layer-hover-01 hover:text-text-primary",
                            ].join(" ")}
                        >
                            {policy.label}
                        </button>
                    );
                })}
            </div>
        </div>
    );
}

function CliSettings({settings}: {settings: SettingsApi}) {
    const status = useSyncExternalStore(cliStore.subscribe, cliStore.getSnapshot).status;
    const [folder, setFolder] = useState<string | null>(null);
    useEffect(() => {
        cliHistoryDir().then(setFolder).catch(() => {});
    }, []);
    const setPermission = (key: keyof CliPermissions, value: CliPolicy) =>
        settings.set("cliPermissions", {...settings.cliPermissions, [key]: value});

    return (
        <div className="flex flex-col gap-8">
            <section className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                    <span id="cli-access-label" className="w-44 text-body text-text-secondary">CLI access</span>
                    <button
                        type="button"
                        role="switch"
                        aria-checked={settings.cliEnabled}
                        aria-labelledby="cli-access-label"
                        onClick={() => settings.set("cliEnabled", !settings.cliEnabled)}
                        className={[
                            "relative h-6 w-12 shrink-0",
                            settings.cliEnabled ? "bg-blue-60" : "bg-gray-60",
                        ].join(" ")}
                    >
                        <span
                            aria-hidden="true"
                            className={[
                                "absolute top-[3px] h-[18px] w-[18px] bg-text-primary transition-[left] duration-100",
                                settings.cliEnabled ? "left-[27px]" : "left-[3px]",
                            ].join(" ")}
                        />
                    </button>
                    <span className="text-body text-text-primary">{settings.cliEnabled ? "On" : "Off"}</span>
                </div>
                {status.error && <span className="text-label text-state-danger">{status.error}</span>}
            </section>

            <section className="flex flex-col gap-3 border-t border-border-subtle pt-6">
                <h2 className="text-heading text-text-primary">Permissions</h2>
                {CLI_PERMISSION_ROWS.map((row) => (
                    <PolicySwitcher
                        key={row.key}
                        label={row.label}
                        value={settings.cliPermissions[row.key]}
                        onChange={(value) => setPermission(row.key, value)}
                    />
                ))}
                <div className="h-px bg-border-subtle-base"/>
                <PolicySwitcher
                    label="While armed"
                    value={settings.cliPermissions.whileArmed}
                    onChange={(value) => setPermission("whileArmed", value)}
                />
            </section>

            <section className="flex flex-col gap-3 border-t border-border-subtle pt-6">
                <h2 className="text-heading text-text-primary">History</h2>
                <label className="flex flex-wrap items-center gap-x-4 gap-y-2">
                    <span className="w-44 text-body text-text-secondary">Keep</span>
                    <select
                        value={settings.cliHistoryDays}
                        onChange={(event) => settings.set("cliHistoryDays", Number(event.target.value))}
                        className="h-control-sm border-b border-border-strong bg-layer-01 px-3 text-body text-text-primary"
                    >
                        {CLI_HISTORY_OPTIONS.map((days) => (
                            <option key={days} value={days}>{days === 0 ? "Forever" : `${days} days`}</option>
                        ))}
                    </select>
                </label>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                    <span className="w-44 text-body text-text-secondary">Folder</span>
                    <span className="min-w-0 font-mono text-label break-all text-text-primary">{folder ?? "—"}</span>
                    {folder && (
                        <button
                            type="button"
                            onClick={() => void revealItemInDir(folder)}
                            className="h-control-sm px-2 text-label text-blue-40 hover:bg-background-hover"
                        >
                            Open
                        </button>
                    )}
                </div>
            </section>
        </div>
    );
}

const CATEGORY_COMPONENTS: Record<string, SettingsCategoryComponent> = {
    connection: ConnectionSettings,
    flight: FlightSettings,
    display: DisplaySettings,
    panels: PanelsSettings,
    cli: CliSettings,
};

export function SettingsCategoryBody({id, settings}: {id: string; settings: SettingsApi}) {
    const Component = CATEGORY_COMPONENTS[id];
    return Component ? <Component settings={settings}/> : null;
}
