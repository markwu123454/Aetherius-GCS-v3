import {ReactNode, useEffect, useMemo, useState} from "react";
import {useReboot} from "@/lib/vehicle/useReboot.ts";
import {useNavigation} from "@/lib/navigation/useNavigation.tsx";
import {LiveParamEntry} from "@/lib/params/liveParams.ts";
import {useParamSheet} from "@/lib/params/useParamSheet.ts";
import {ParamDef, VehicleFirmware} from "@/lib/params/paramSheet.ts";
import {
    ROTATION_CUSTOM_1,
    ROTATION_CUSTOM_2,
    ROTATION_CUSTOM_OLD,
    RotationDeg,
    rotationAngles,
    rotationOptions,
} from "@/lib/params/rotations.ts";
import {ParamContext, ParamRow, useParamWrite} from "./MotorsSetupPanel.tsx";
import PlacementDrawing, {MarkerShape, PlacementMarker} from "./PlacementDrawing.tsx";

interface PlacementSetupPanelProps {
    live: Map<string, LiveParamEntry>;
    onSet: (name: string, value: number) => Promise<number>;
    firmware: VehicleFirmware;
}

/** Forward, right, down: ArduPilot's body-frame X, Y, Z. */
type Triple = [string, string, string];

function posTriple(prefix: string): Triple {
    return [`${prefix}X`, `${prefix}Y`, `${prefix}Z`];
}

function tripleName(triple: Triple): string {
    return triple[0].slice(0, -2);
}

function valueOf(live: Map<string, LiveParamEntry>, name: string): number | undefined {
    return live.get(name)?.value;
}

/** A `_TYPE` of 0 means none fitted; a missing one, that the firmware has no type param for it. */
function fitted(live: Map<string, LiveParamEntry>, typeName: string): boolean {
    return valueOf(live, typeName) !== 0;
}

const COLORS = {
    board: {chip: "bg-red-50", line: "text-red-50"},
    imu: {chip: "bg-purple-40", line: "text-purple-40"},
    gps: {chip: "bg-blue-40", line: "text-blue-40"},
    gps2: {chip: "bg-cyan-40", line: "text-cyan-40"},
    rangefinder: {chip: "bg-green-40", line: "text-green-40"},
    flow: {chip: "bg-orange-40", line: "text-orange-40"},
    viso: {chip: "bg-yellow-30", line: "text-yellow-30"},
} as const;

const DOWN = rotationAngles(25);

interface PositionItem {
    key: string;
    label: string;
    /** Every instance this row writes; the first is the one it reads. */
    params: Triple[];
    shape: MarkerShape;
    color: (typeof COLORS)[keyof typeof COLORS];
    rotation: RotationDeg | null;
}

interface Component {
    key: string;
    label: string;
    orientation: ReactNode;
    /** More than one only for a flight controller whose IMUs have different offsets. */
    positions: PositionItem[];
}

function customRotationParams(orientation: number): Triple | null {
    if (orientation === ROTATION_CUSTOM_OLD) return ["AHRS_CUSTOM_ROLL", "AHRS_CUSTOM_PIT", "AHRS_CUSTOM_YAW"];
    if (orientation === ROTATION_CUSTOM_1) return ["CUST_ROT1_ROLL", "CUST_ROT1_PITCH", "CUST_ROT1_YAW"];
    if (orientation === ROTATION_CUSTOM_2) return ["CUST_ROT2_ROLL", "CUST_ROT2_PITCH", "CUST_ROT2_YAW"];
    return null;
}

/** `null` when a custom rotation's angles haven't been reported. */
function boardRotation(live: Map<string, LiveParamEntry>): RotationDeg | null {
    const orientation = valueOf(live, "AHRS_ORIENTATION");
    if (orientation === undefined) return rotationAngles(0);
    const custom = customRotationParams(orientation);
    if (!custom) return rotationAngles(orientation);
    const [roll, pitch, yaw] = custom.map((name) => valueOf(live, name));
    if (roll === undefined || pitch === undefined || yaw === undefined) return null;
    return {roll, pitch, yaw};
}

interface Compass {
    label: string;
    suffix: string;
    external: boolean;
    can: {bus: number; node: number} | null;
}

const BUS_TYPE_DRONECAN = 3;

/** ArduPilot's device ID (`AP_HAL/Device.h`), whose address is the node ID for a CAN compass. */
function canSource(deviceId: number): Compass["can"] {
    if ((deviceId & 0x7) !== BUS_TYPE_DRONECAN) return null;
    return {bus: (deviceId >> 3) & 0x1f, node: (deviceId >> 8) & 0xff};
}

function fittedCompasses(live: Map<string, LiveParamEntry>): Compass[] {
    const list = ["", "2", "3"].flatMap((suffix) => {
        const deviceId = valueOf(live, `COMPASS_DEV_ID${suffix}`) ?? 0;
        if (deviceId === 0) return [];
        // Irregular names: COMPASS_EXTERNAL, _EXTERN2, _EXTERN3.
        const external = valueOf(live, suffix ? `COMPASS_EXTERN${suffix}` : "COMPASS_EXTERNAL") !== 0;
        return [{suffix, external, can: canSource(deviceId)}];
    });
    const single = list.filter((c) => c.external).length === 1;
    return list.map((c) => ({...c, label: single ? "Compass" : `Compass ${c.suffix || "1"}`}));
}

function rangefinderSlots(live: Map<string, LiveParamEntry>): string[] {
    return ["1", "2", "3", "4", "5", "6", "7", "8", "9", "A"].filter(
        (n) => live.has(`RNGFND${n}_POS_X`) && fitted(live, `RNGFND${n}_TYPE`),
    );
}

function Row({label, name, children}: {label: string; name?: string; children: ReactNode}) {
    return (
        <div className="grid grid-cols-[minmax(0,1fr)_13rem] items-center gap-3 border-b border-border-subtle-base px-2 py-1.5 last:border-b-0">
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                <span className="text-label text-text-primary">{label}</span>
                {name && <span className="font-mono text-micro text-text-helper">{name}</span>}
            </div>
            <div className="flex min-w-0 items-center gap-2">{children}</div>
        </div>
    );
}

function WriteStatus({pending, ok, error}: {pending: boolean; ok: boolean; error: string | null}) {
    return (
        <>
            {pending && <span className="shrink-0 text-micro text-text-helper">…</span>}
            {ok && <span className="shrink-0 text-micro text-state-ok">Set</span>}
            {error && <span className="min-w-0 truncate text-micro text-state-danger" title={error}>{error}</span>}
        </>
    );
}

function RotationRow({ctx, label, name, onChanged}: {ctx: ParamContext; label: string; name: string; onChanged?: () => void}) {
    const entry = ctx.live.get(name);
    const def = ctx.defs.get(name);
    const options = useMemo(() => rotationOptions(def?.values), [def]);
    const {pending, error, ok, write} = useParamWrite(ctx);

    useEffect(() => {
        if (ok) onChanged?.();
    }, [ok]);

    if (!entry) return null;
    const value = Math.round(entry.value);

    return (
        <Row label={label} name={name}>
            <select
                value={value}
                disabled={pending}
                onChange={(e) => void write(name, Number(e.target.value))}
                className="h-control-sm min-w-0 flex-1 border border-border-subtle bg-background px-1.5 text-label text-text-primary disabled:text-text-disabled"
            >
                {!options.some((o) => o.value === value) && <option value={value}>Value {value}</option>}
                {options.map((o) => (
                    <option key={o.value} value={o.value}>{o.label}</option>
                ))}
            </select>
            <WriteStatus pending={pending} ok={ok} error={error}/>
        </Row>
    );
}

interface NumberInputProps {
    value: number | undefined;
    decimals: number;
    disabled: boolean;
    min?: number;
    max?: number;
    onCommit: (value: number) => void;
    className?: string;
}

/**
 * Commits only a changed draft, so blurring an untouched field can't write back a rounded
 * value.
 */
function NumberInput({value, decimals, disabled, min, max, onCommit, className = "w-24"}: NumberInputProps) {
    const shown = value !== undefined ? value.toFixed(decimals) : "";
    const [draft, setDraft] = useState(shown);
    const [editing, setEditing] = useState(false);

    useEffect(() => {
        if (!editing) setDraft(shown);
    }, [shown, editing]);

    const commit = () => {
        setEditing(false);
        const trimmed = draft.trim();
        const num = Number(trimmed);
        if (!trimmed || Number.isNaN(num) || draft === shown) return;
        onCommit(num);
    };

    return (
        <input
            type="number"
            value={draft}
            disabled={disabled || value === undefined}
            step={10 ** -decimals}
            min={min}
            max={max}
            placeholder={value === undefined ? "—" : undefined}
            onFocus={() => setEditing(true)}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
                if (e.key === "Enter") {
                    e.preventDefault();
                    e.currentTarget.blur();
                }
            }}
            className={`h-control-sm min-w-0 shrink-0 border border-border-subtle bg-background px-1.5 font-mono text-label text-text-primary placeholder:text-text-disabled focus-visible:outline-none disabled:text-text-disabled ${className}`}
        />
    );
}

function ScaledRow({ctx, label, name, scale, unit, decimals}: {ctx: ParamContext; label: string; name: string; scale: number; unit: string; decimals: number}) {
    const entry = ctx.live.get(name);
    const {pending, error, ok, write} = useParamWrite(ctx);
    if (!entry) return null;
    return (
        <Row label={label} name={name}>
            <NumberInput
                value={entry.value * scale}
                decimals={decimals}
                disabled={pending}
                onCommit={(v) => void write(name, v / scale)}
            />
            <span className="shrink-0 text-label text-text-helper">{unit}</span>
            <WriteStatus pending={pending} ok={ok} error={error}/>
        </Row>
    );
}

const AXES = ["Forward", "Right", "Down"] as const;

/** Shown in cm; the params are metres. */
function PositionRow({ctx, item}: {ctx: ParamContext; item: PositionItem}) {
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [ok, setOk] = useState(false);

    useEffect(() => {
        if (!ok) return;
        const t = window.setTimeout(() => setOk(false), 1500);
        return () => window.clearTimeout(t);
    }, [ok]);

    const write = async (axis: number, cm: number) => {
        const metres = cm / 100;
        const range = ctx.defs.get(item.params[0][axis])?.range;
        if (range && (metres < range[0] || metres > range[1])) {
            setError(`${AXES[axis]} must be ${range[0] * 100} to ${range[1] * 100} cm`);
            return;
        }
        setPending(true);
        setError(null);
        setOk(false);
        try {
            for (const triple of item.params) {
                await ctx.onSet(triple[axis], metres);
            }
            setOk(true);
        } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
        } finally {
            setPending(false);
        }
    };

    return (
        <div className="grid grid-cols-[minmax(0,1fr)_13rem] items-end gap-3 border-b border-border-subtle-base px-2 py-1.5 last:border-b-0">
            <div className="flex min-h-control-sm min-w-0 flex-col justify-center">
                <div className="flex flex-wrap items-center gap-x-2">
                    <span className="text-label text-text-primary">{item.label}</span>
                    <span className="font-mono text-micro text-text-helper">{item.params.map(tripleName).join(", ")}</span>
                    <WriteStatus pending={pending} ok={ok} error={null}/>
                </div>
                {error && <div className="text-micro text-state-danger">{error}</div>}
            </div>
            <div className="grid grid-cols-3 gap-2">
                {item.params[0].map((name, axis) => {
                    const metres = valueOf(ctx.live, name);
                    return (
                        <label key={name} className="flex min-w-0 flex-col">
                            <span className="text-micro text-text-helper">{AXES[axis]}</span>
                            <NumberInput
                                value={metres === undefined ? undefined : metres * 100}
                                decimals={1}
                                disabled={pending}
                                onCommit={(cm) => void write(axis, cm)}
                                className="w-full [&::-webkit-inner-spin-button]:appearance-none"
                            />
                        </label>
                    );
                })}
            </div>
        </div>
    );
}

const OFFSET_LABEL = "Offset from CG (cm)";

function boardPositions(live: Map<string, LiveParamEntry>): PositionItem[] {
    const board = boardRotation(live);

    // IMUs with matching offsets share one row that writes them all.
    const imus = [1, 2, 3]
        .filter((n) => live.has(`INS_POS${n}_X`) && (valueOf(live, n === 1 ? "INS_ACC_ID" : `INS_ACC${n}_ID`) ?? 1) !== 0)
        .map((n) => posTriple(`INS_POS${n}_`));
    if (imus.length === 0 && live.has("INS_POS1_X")) imus.push(posTriple("INS_POS1_"));
    if (imus.length === 0) return [];
    const agree = imus.every((t) => t.every((name, axis) => Math.abs((valueOf(live, name) ?? 0) - (valueOf(live, imus[0][axis]) ?? 0)) < 1e-4));
    if (agree) {
        return [{key: "fc", label: OFFSET_LABEL, params: imus, shape: "board", color: COLORS.board, rotation: board}];
    }
    return imus.map((triple, i) => ({
        key: `imu${i + 1}`,
        label: `IMU ${tripleName(triple).slice(-1)} offset from CG (cm)`,
        params: [triple],
        shape: i === 0 ? "board" : "sensor",
        color: i === 0 ? COLORS.board : COLORS.imu,
        rotation: i === 0 ? board : null,
    }));
}

interface Gps {
    n: number;
    params: Triple;
    /** `null` unless it's a CAN GPS. */
    canNode: number | null;
}

/** DroneCAN, and its moving-baseline base and rover. */
const GPS_TYPES_DRONECAN = [9, 22, 23];

function gpsSlots(live: Map<string, LiveParamEntry>): Gps[] {
    // 4.6 renamed GPS_POS1_X/GPS_TYPE to GPS1_POS_X/GPS1_TYPE.
    return [1, 2].flatMap((n) => {
        const renamed = live.has(`GPS${n}_POS_X`);
        const params = posTriple(renamed ? `GPS${n}_POS_` : `GPS_POS${n}_`);
        const typeName = live.has(`GPS${n}_TYPE`) ? `GPS${n}_TYPE` : n === 1 ? "GPS_TYPE" : "GPS_TYPE2";
        if (!live.has(params[0]) || !fitted(live, typeName)) return [];
        // The node ID can outlive a change to a serial GPS, so the type has to agree.
        const onCan = GPS_TYPES_DRONECAN.includes(valueOf(live, typeName) ?? 0);
        const node = valueOf(live, `GPS${n}_CAN_NODEID`) ?? valueOf(live, `GPS_CAN_NODEID${n}`) ?? 0;
        return [{n, params, canNode: onCan && node !== 0 ? node : null}];
    });
}

/**
 * Compasses in the same CAN unit as a GPS. Nothing links a serial GPS to an I2C compass, even in
 * one housing, so those are never matched. Node IDs are only unique per bus and a GPS doesn't
 * report its bus, so an ID seen on two is no match either.
 */
function compassesInGps(gps: Gps, allGps: Gps[], compasses: Compass[]): Compass[] {
    if (gps.canNode === null || allGps.some((g) => g !== gps && g.canNode === gps.canNode)) return [];
    const matches = compasses.filter((c) => c.external && c.can?.node === gps.canNode);
    return matches.every((c) => c.can?.bus === matches[0].can?.bus) ? matches : [];
}

/** Empty when the firmware has no position params for it. */
function sensorPosition(
    live: Map<string, LiveParamEntry>,
    prefix: string,
    look: Pick<PositionItem, "color" | "rotation"> & {shape?: MarkerShape},
): PositionItem[] {
    const params = posTriple(prefix);
    return live.has(params[0]) ? [{key: prefix, label: OFFSET_LABEL, params: [params], shape: "sensor", ...look}] : [];
}

function ComponentSection({ctx, component, active, onActive}: {ctx: ParamContext; component: Component; active: boolean; onActive: (key: string | null) => void}) {
    return (
        <section
            className="flex flex-col gap-2"
            onMouseEnter={() => onActive(component.key)}
            onMouseLeave={() => onActive(null)}
            onFocus={() => onActive(component.key)}
            onBlur={() => onActive(null)}
        >
            <h2 className={`flex items-center gap-2 text-label uppercase ${active ? "text-text-primary" : "text-text-helper"}`}>
                {component.positions.length > 0 && <span className={`size-2.5 shrink-0 ${component.positions[0].color.chip}`}/>}
                {component.label}
            </h2>
            <div className="border-t border-border-subtle">
                {component.orientation}
                {component.positions.map((item) => (
                    <PositionRow key={item.key} ctx={ctx} item={item}/>
                ))}
            </div>
        </section>
    );
}

export default function PlacementSetupPanel({live, onSet, firmware}: PlacementSetupPanelProps) {
    const reboot = useReboot();
    const navigation = useNavigation();
    const sheetState = useParamSheet(firmware);
    const [rebootNeeded, setRebootNeeded] = useState(false);
    const [recal, setRecal] = useState<{level: boolean; compass: boolean}>({level: false, compass: false});

    const defs = useMemo(() => {
        const map = new Map<string, ParamDef>();
        if (sheetState.status === "ready") {
            for (const group of sheetState.sheet.groups) {
                for (const param of group.params) map.set(param.name, param);
            }
        }
        return map;
    }, [sheetState]);

    const ctx: ParamContext = {live, onSet, defs, onRebootNeeded: () => setRebootNeeded(true)};

    const [active, setActive] = useState<string | null>(null);
    const compasses = fittedCompasses(live);
    const rangefinders = rangefinderSlots(live);
    const orientation = valueOf(live, "AHRS_ORIENTATION");
    const custom = orientation === undefined ? null : customRotationParams(orientation);
    const customNeedsEnable = (orientation === ROTATION_CUSTOM_1 || orientation === ROTATION_CUSTOM_2) && !live.has(custom![0]);

    // Internal compasses turn with the board, so their calibration goes too.
    const boardChanged = () => setRecal((prev) => ({level: true, compass: prev.compass || compasses.some((c) => !c.external)}));
    const compassChanged = () => setRecal((prev) => ({...prev, compass: true}));
    const recalWhat = recal.level && recal.compass ? "Level Horizon and Compass" : recal.level ? "Level Horizon" : "Compass";

    const components: Component[] = [];

    const board = boardPositions(live);
    if (orientation !== undefined || board.length > 0) {
        components.push({
            key: "fc",
            label: "Flight controller",
            positions: board,
            orientation: (
                <>
                    <RotationRow ctx={ctx} label="Orientation" name="AHRS_ORIENTATION" onChanged={boardChanged}/>
                    {customNeedsEnable && <ParamRow ctx={ctx} spec={{name: "CUST_ROT_ENABLE", label: "Custom rotations"}}/>}
                    {custom && (
                        <>
                            <ParamRow ctx={ctx} spec={{name: custom[0], label: "Custom roll", decimals: 1}}/>
                            <ParamRow ctx={ctx} spec={{name: custom[1], label: "Custom pitch", decimals: 1}}/>
                            <ParamRow ctx={ctx} spec={{name: custom[2], label: "Custom yaw", decimals: 1}}/>
                        </>
                    )}
                </>
            ),
        });
    }

    const gps = gpsSlots(live);
    const gpsUnits = gps.map((g) => ({...g, compasses: compassesInGps(g, gps, compasses)}));
    const inGps = new Set(gpsUnits.flatMap((g) => g.compasses.map((c) => c.suffix)));

    // Internal compasses are part of the flight controller, with nothing of their own to set.
    for (const c of compasses.filter((c) => c.external && !inGps.has(c.suffix))) {
        components.push({
            key: `compass${c.suffix}`,
            label: c.label,
            positions: [],
            orientation: <RotationRow ctx={ctx} label="Orientation" name={`COMPASS_ORIENT${c.suffix}`} onChanged={compassChanged}/>,
        });
    }

    for (const {n, params, compasses: own} of gpsUnits) {
        const label = gps.length === 1 ? "GPS" : `GPS ${n}`;
        components.push({
            key: `gps${n}`,
            label: own.length > 0 ? `${label} / Compass` : label,
            orientation: own.map((c) => (
                <RotationRow
                    key={c.suffix}
                    ctx={ctx}
                    label={`${c.label} orientation`}
                    name={`COMPASS_ORIENT${c.suffix}`}
                    onChanged={compassChanged}
                />
            )),
            positions: [{
                key: `gps${n}`,
                label: OFFSET_LABEL,
                params: [params],
                shape: "puck",
                color: n === 1 ? COLORS.gps : COLORS.gps2,
                rotation: null,
            }],
        });
    }

    for (const n of rangefinders) {
        components.push({
            key: `rngfnd${n}`,
            label: rangefinders.length === 1 ? "Rangefinder" : `Rangefinder ${n}`,
            orientation: <ParamRow ctx={ctx} spec={{name: `RNGFND${n}_ORIENT`, label: "Orientation"}}/>,
            positions: sensorPosition(live, `RNGFND${n}_POS_`, {
                color: COLORS.rangefinder,
                rotation: rotationAngles(valueOf(live, `RNGFND${n}_ORIENT`) ?? 25),
            }),
        });
    }

    if (fitted(live, "FLOW_TYPE") && (live.has("FLOW_POS_X") || live.has("FLOW_ORIENT_YAW"))) {
        components.push({
            key: "flow",
            label: "Optical flow",
            orientation: <ScaledRow ctx={ctx} label="Yaw" name="FLOW_ORIENT_YAW" scale={0.01} unit="°" decimals={1}/>,
            positions: sensorPosition(live, "FLOW_POS_", {color: COLORS.flow, rotation: DOWN}),
        });
    }

    if (fitted(live, "VISO_TYPE") && (live.has("VISO_POS_X") || live.has("VISO_ORIENT"))) {
        components.push({
            key: "viso",
            label: "Visual odometry",
            orientation: <ParamRow ctx={ctx} spec={{name: "VISO_ORIENT", label: "Orientation"}}/>,
            positions: sensorPosition(live, "VISO_POS_", {
                color: COLORS.viso,
                rotation: rotationAngles(valueOf(live, "VISO_ORIENT") ?? 0),
            }),
        });
    }

    const markers = components.flatMap((component) =>
        component.positions.map((item): PlacementMarker => {
            const [x, y, z] = item.params[0].map((name) => valueOf(live, name) ?? 0);
            return {
                key: item.key,
                component: component.key,
                shape: item.shape,
                color: item.color.line,
                position: [x, y, z],
                rotation: item.rotation,
            };
        }),
    );
    // Components with nothing in the drawing leave it unfaded.
    const activeMarker = markers.some((m) => m.component === active) ? active : null;

    return (
        <div className="flex w-full flex-col gap-6">
            <h1 className="text-heading text-text-primary">Placement</h1>

            {sheetState.status === "loading" && (
                <p className="text-label text-text-helper">Loading {firmware} parameter reference…</p>
            )}
            {sheetState.status === "error" && <p className="text-label text-state-danger">{sheetState.message}</p>}

            {rebootNeeded && (
                <div className="flex items-center gap-2 border border-state-warn/40 bg-layer-01 px-3 py-2 text-label">
                    <span className="text-state-warn">This change only takes effect after a reboot.</span>
                    <button
                        type="button"
                        onClick={() => void reboot.reboot()}
                        disabled={reboot.pending}
                        className="text-state-info underline disabled:text-text-disabled"
                    >
                        {reboot.pending ? "Rebooting…" : "Reboot the vehicle"}
                    </button>
                    {reboot.error && <span className="text-state-danger">{reboot.error}</span>}
                </div>
            )}

            {(recal.level || recal.compass) && (
                <div className="flex items-center gap-2 border border-state-warn/40 bg-layer-01 px-3 py-2 text-label">
                    <span className="text-state-warn">Redo {recalWhat} calibration for the new orientation.</span>
                    <button
                        type="button"
                        onClick={() => navigation.openPage("calibration")}
                        className="text-state-info underline"
                    >
                        Open Calibration
                    </button>
                </div>
            )}

            <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
                <div className="xl:sticky xl:top-0 xl:order-last">
                    <PlacementDrawing markers={markers} active={activeMarker} onActive={setActive}/>
                </div>

                <div className="flex min-w-0 flex-col gap-6">
                    {components.map((component) => (
                        <ComponentSection
                            key={component.key}
                            ctx={ctx}
                            component={component}
                            active={component.key === active}
                            onActive={setActive}
                        />
                    ))}
                </div>
            </div>
        </div>
    );
}
