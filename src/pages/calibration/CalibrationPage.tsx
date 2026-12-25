import {useEffect, useMemo, useState} from "react";
import {useConnection} from "@/lib/vehicle/useConnection.ts";
import {useVehicle} from "@/lib/vehicle/useVehicle.ts";
import {useLiveParams} from "@/lib/params/useLiveParams.ts";
import {LiveParamEntry} from "@/lib/params/liveParams.ts";
import {paramDefaultStatus} from "@/lib/calibration/paramDefaultStatus.ts";
import RadioCalibrationPanel from "./RadioCalibrationPanel.tsx";
import AccelCalibrationPanel from "./AccelCalibrationPanel.tsx";
import GyroCalibrationPanel from "./GyroCalibrationPanel.tsx";
import CompassCalibrationPanel from "./CompassCalibrationPanel.tsx";
import LevelHorizonCalibrationPanel from "./LevelHorizonCalibrationPanel.tsx";
import EscCalibrationPanel, {escCalibrationNotNeeded} from "./EscCalibrationPanel.tsx";
import {VehicleKind} from "@/lib/vehicle/vehicle.ts";
import {escCalibrationInProgress, useEscCalibration} from "@/lib/calibration/escCalibration.ts";

type CalibrationStatus = "complete" | "incomplete" | "not-needed" | "unknown";

interface CalibrationItem {
    id: string;
    label: string;
    status: CalibrationStatus;
}

const STATUS_LABEL: Record<CalibrationStatus, string> = {
    complete: "Calibrated",
    incomplete: "Needs calibration",
    "not-needed": "Not needed",
    unknown: "Unknown",
};

/**
 * QGroundControl's convention: green complete, red incomplete, no dot optional. `unknown` gets
 * a dim dot so it doesn't look optional.
 */
const STATUS_DOT: Record<CalibrationStatus, string | null> = {
    complete: "bg-state-ok",
    incomplete: "bg-state-danger",
    "not-needed": null,
    unknown: "bg-state-unknown",
};

function paramValue(live: Map<string, LiveParamEntry>, name: string): number | undefined {
    return live.get(name)?.value;
}

// ArduPilot's defaults, per QGC's `APMRadioComponent::setupComplete()`.
const RC_MIN_DEFAULT = 1100;
const RC_MAX_DEFAULT = 1900;
const RC_TRIM_DEFAULT = 1500;
const RCMAP_PARAMS = ["RCMAP_ROLL", "RCMAP_PITCH", "RCMAP_THROTTLE", "RCMAP_YAW"] as const;

/**
 * Mirrors QGC's `APMRadioComponent::setupComplete()`: all four axes mapped, and at least one
 * with MIN/MAX/TRIM changed from the defaults. RCMAP_* ships mapped, so the second test usually
 * decides.
 */
function radioStatus(live: Map<string, LiveParamEntry>): CalibrationStatus {
    const channels: number[] = [];
    for (const param of RCMAP_PARAMS) {
        const value = paramValue(live, param);
        if (value === undefined) return "unknown";
        if (value <= 0) return "incomplete";
        channels.push(Math.round(value));
    }
    for (const channel of channels) {
        const min = paramValue(live, `RC${channel}_MIN`);
        const max = paramValue(live, `RC${channel}_MAX`);
        const trim = paramValue(live, `RC${channel}_TRIM`);
        if (min === undefined || max === undefined || trim === undefined) return "unknown";
        if (min !== RC_MIN_DEFAULT || max !== RC_MAX_DEFAULT || trim !== RC_TRIM_DEFAULT) {
            return "complete";
        }
    }
    return "incomplete";
}

/** Zero trims are ambiguous (never calibrated, or perfectly level); non-zero means it ran. */
function levelHorizonStatus(live: Map<string, LiveParamEntry>): CalibrationStatus {
    const trimX = paramValue(live, "AHRS_TRIM_X");
    const trimY = paramValue(live, "AHRS_TRIM_Y");
    if (trimX === undefined || trimY === undefined) return "unknown";
    return trimX !== 0 || trimY !== 0 ? "complete" : "unknown";
}

/**
 * QGC's rule (`compassSetupNeeded`): `DEV_ID` 0 is not fitted, `USE` 0 is switched off, and
 * all-zero offsets are uncalibrated.
 */
function compassStatus(
    live: Map<string, LiveParamEntry>,
    instance: 1 | 2 | 3,
): {fitted: boolean; status: CalibrationStatus} {
    const suffix = instance === 1 ? "" : String(instance);
    const devId = paramValue(live, `COMPASS_DEV_ID${suffix}`);
    if (devId === undefined) return {fitted: false, status: "unknown"};
    if (devId === 0) return {fitted: false, status: "not-needed"};

    const use = paramValue(live, `COMPASS_USE${suffix}`);
    if (use === 0) return {fitted: true, status: "not-needed"};

    const offsets = [`COMPASS_OFS${suffix}_X`, `COMPASS_OFS${suffix}_Y`, `COMPASS_OFS${suffix}_Z`].map((name) =>
        paramValue(live, name),
    );
    if (use === undefined || offsets.some((value) => value === undefined)) return {fitted: true, status: "unknown"};
    return {fitted: true, status: offsets.every((value) => value === 0) ? "incomplete" : "complete"};
}

/** Plain parameter forms and motor testing are on the Setup page. */
function buildItems(vehicleKind: VehicleKind | null, live: Map<string, LiveParamEntry>): CalibrationItem[] {
    const items: CalibrationItem[] = [];

    items.push(
        {
            id: "accel",
            label: "Accelerometer",
            status: paramDefaultStatus(live, ["INS_ACCOFFS_X", "INS_ACCOFFS_Y", "INS_ACCOFFS_Z"]),
        },
        {
            id: "gyro",
            label: "Gyroscope",
            // ArduPilot recalibrates the gyro on every boot.
            status: "complete",
        },
    );

    items.push({
        id: "levelHorizon",
        label: "Level Horizon",
        status: levelHorizonStatus(live),
    });

    for (const instance of [1, 2, 3] as const) {
        const {fitted, status} = compassStatus(live, instance);
        // Skip empty slots, but only once they've been read.
        if (!fitted && status !== "unknown") continue;
        items.push({
            id: `compass-${instance}`,
            label: `Compass ${instance}`,
            status,
        });
    }

    // Pressure, CompassMot and airspeed calibration are omitted until they have working panels.
    items.push({
        id: "radio",
        label: "Radio",
        status: radioStatus(live),
    });

    // ArduCopter only, and heli builds compile it out, so check that the param exists.
    if (vehicleKind === "multirotor" && live.has("ESC_CALIBRATION")) {
        items.push({
            id: "esc",
            label: "ESC",
            // ArduPilot keeps no record of a completed ESC calibration.
            status: escCalibrationNotNeeded(paramValue(live, "MOT_PWM_TYPE")) ? "not-needed" : "unknown",
        });
    }

    return items;
}

function SidebarRow({item, active, onSelect}: {item: CalibrationItem; active: boolean; onSelect: () => void}) {
    const dot = STATUS_DOT[item.status];
    return (
        <button
            type="button"
            aria-current={active}
            title={STATUS_LABEL[item.status]}
            onClick={onSelect}
            className={[
                "flex items-center gap-2 px-3 py-2 text-left text-label whitespace-nowrap",
                active
                    ? "bg-background text-text-primary"
                    : "text-text-secondary hover:bg-layer-hover-01 hover:text-text-primary",
            ].join(" ")}
        >
            {dot ? (
                <span className={`size-2 shrink-0 ${dot}`} aria-hidden="true"/>
            ) : (
                <span className="size-2 shrink-0"/>
            )}
            {item.label}
        </button>
    );
}

export default function CalibrationPage() {
    const connection = useConnection();
    const vehicle = useVehicle();
    const connected = connection.status === "connected";
    const live = useLiveParams();

    const items = useMemo(() => buildItems(vehicle.vehicleKind, live.values), [vehicle.vehicleKind, live.values]);
    const esc = useEscCalibration();
    const escActive = escCalibrationInProgress(esc);

    const [selectedId, setSelectedId] = useState<string | null>(null);
    useEffect(() => {
        // Falls back to the first item when the selected one disappears.
        if (escActive && selectedId !== "esc" && items.some((item) => item.id === "esc")) {
            setSelectedId("esc");
        } else if (!items.some((item) => item.id === selectedId)) {
            setSelectedId(items[0]?.id ?? null);
        }
        // Only when the guide starts; otherwise picking another item mid-calibration would snap
        // back.
    }, [items, escActive]);

    const escPanel = (
        <EscCalibrationPanel
            live={live.values}
            connected={connected}
            linkLost={connection.status === "lost"}
            armed={vehicle.armed}
            radioCalibrated={radioStatus(live.values) === "unknown" ? null : radioStatus(live.values) === "complete"}
            paramsTotal={live.total}
            onSet={live.setParam}
        />
    );

    if (!connected) {
        // ESC calibration drops the link on purpose, so keep the guide on screen.
        if (escActive) {
            return <div className="h-full w-full overflow-auto p-6">{escPanel}</div>;
        }
        return (
            <div className="flex h-full w-full items-center justify-center text-label text-text-helper">
                No vehicle connected
            </div>
        );
    }

    const selected = items.find((item) => item.id === selectedId) ?? null;

    return (
        <div className="flex h-full w-full">
            <nav className="flex w-48 shrink-0 flex-col border-r border-border-subtle bg-layer-01">
                {items.map((item) => (
                    <SidebarRow
                        key={item.id}
                        item={item}
                        active={item.id === selectedId}
                        onSelect={() => setSelectedId(item.id)}
                    />
                ))}
            </nav>
            <div className="min-h-0 flex-1 overflow-auto p-6">
                {selected &&
                    (selected.id === "radio" ? (
                        <RadioCalibrationPanel live={live.values} vehicleKind={vehicle.vehicleKind}/>
                    ) : selected.id === "accel" ? (
                        <AccelCalibrationPanel live={live.values}/>
                    ) : selected.id === "gyro" ? (
                        <GyroCalibrationPanel/>
                    ) : selected.id.startsWith("compass-") ? (
                        <CompassCalibrationPanel live={live.values}/>
                    ) : selected.id === "esc" ? (
                        escPanel
                    ) : selected.id === "levelHorizon" ? (
                        <LevelHorizonCalibrationPanel live={live.values} vehicleKind={vehicle.vehicleKind}/>
                    ) : null)}
            </div>
        </div>
    );
}
