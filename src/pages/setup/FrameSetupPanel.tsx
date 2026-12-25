import {useMemo, useState} from "react";
import type {ReactNode} from "react";
import {Code} from "@carbon/icons-react";
import {useReboot} from "@/lib/vehicle/useReboot.ts";
import {LiveParamEntry} from "@/lib/params/liveParams.ts";
import {useParamSheet} from "@/lib/params/useParamSheet.ts";
import {ParamDef} from "@/lib/params/paramSheet.ts";
import {paramDefaultStatus, ParamDefaultStatus} from "@/lib/calibration/paramDefaultStatus.ts";
import {findFrameDrawing, findFrameLayout, frameTypesFor} from "@/lib/frames/motorLayouts.ts";
import FrameDiagram from "@/components/FrameDiagram.tsx";
import {FRAME_TYPE_APPLIES_FOR, SCRIPTED_FRAME_CLASSES} from "./frameDiagrams.ts";
import {MotorCard, motorFunctionValues} from "./MotorMappingSection.tsx";

interface FrameSetupPanelProps {
    live: Map<string, LiveParamEntry>;
    /** Absent while disconnected, which makes the panel a wiring reference. */
    onSet?: (name: string, value: number) => Promise<number>;
}

const STATUS_LABEL: Record<ParamDefaultStatus, string> = {
    complete: "Configured",
    incomplete: "Needs configuration",
    unknown: "Unknown",
};

const STATUS_TONE: Record<ParamDefaultStatus, string> = {
    complete: "text-state-ok",
    incomplete: "text-state-danger",
    unknown: "text-text-helper",
};

function findParam(groups: {params: ParamDef[]}[], name: string): ParamDef | null {
    for (const group of groups) {
        const found = group.params.find((p) => p.name === name);
        if (found) return found;
    }
    return null;
}

/**
 * Numbers only fit in the big preview. Scripted classes have no geometry, so they get the Code
 * icon. A null `typeValue` is the class's own tile.
 */
function DiagramContent({classValue, typeValue, numbers = false, highlight = null}: {classValue: number | null; typeValue: number | null; numbers?: boolean; highlight?: number | null}) {
    if (classValue === null) return null;
    if (SCRIPTED_FRAME_CLASSES.has(classValue)) {
        return <Code size={32} className="text-text-helper" />;
    }
    const frame = findFrameDrawing(classValue, typeValue);
    if (!frame) return null;
    return <FrameDiagram frame={frame} spin numbers={numbers} highlight={highlight} className="h-full w-full" />;
}

interface TileProps {
    label: string;
    selected: boolean;
    disabled?: boolean;
    /** `sm` for the type row inside the preview card. */
    size?: "md" | "sm";
    onClick: () => void;
    children: ReactNode;
}

function Tile({label, selected, disabled, size = "md", onClick, children}: TileProps) {
    return (
        <button
            type="button"
            onClick={onClick}
            disabled={disabled}
            className={[
                "flex flex-col items-center gap-1 border p-2 text-center disabled:opacity-60",
                selected
                    ? "border-state-info bg-state-info/10"
                    : "border-border-subtle bg-layer-01 hover:bg-layer-hover-01",
            ].join(" ")}
        >
            <div className={`flex items-center justify-center ${size === "sm" ? "h-16 w-16" : "h-24 w-24"}`}>{children}</div>
            <span className="text-label leading-tight text-text-secondary">{label}</span>
        </button>
    );
}

/**
 * Tiles only stage a selection; `Set Frame` writes it, with `FRAME_TYPE` where it applies so no
 * stale type is left behind. Without `onSet`, it's a reference showing each motor's position,
 * spin and default output.
 */
export default function FrameSetupPanel({live, onSet}: FrameSetupPanelProps) {
    const reference = onSet === undefined;
    const reboot = useReboot();
    const sheetState = useParamSheet("ArduCopter");

    const classLiveEntry = live.get("FRAME_CLASS");
    const typeLiveEntry = live.get("FRAME_TYPE");
    const classRounded = classLiveEntry ? Math.round(classLiveEntry.value) : null;
    const typeRounded = typeLiveEntry ? Math.round(typeLiveEntry.value) : null;

    const status = paramDefaultStatus(live, ["FRAME_CLASS"]);

    const frameClass = sheetState.status === "ready" ? findParam(sheetState.sheet.groups, "FRAME_CLASS") : null;
    const frameType = sheetState.status === "ready" ? findParam(sheetState.sheet.groups, "FRAME_TYPE") : null;
    const servoFunction = sheetState.status === "ready" ? findParam(sheetState.sheet.groups, "SERVO1_FUNCTION") : null;
    const motorFunction = useMemo(() => motorFunctionValues(servoFunction?.values ?? []), [servoFunction]);

    // null = showing the live value. A reference has none, so it starts on Quad X.
    const [stagedClass, setStagedClass] = useState<number | null>(reference ? 1 : null);
    const [stagedType, setStagedType] = useState<string>(reference ? "1" : "");
    const [hot, setHot] = useState<number | null>(null);

    // Leaves out the undocumented Quad types in the layout data.
    const documentedTypes = (classValue: number) =>
        FRAME_TYPE_APPLIES_FOR.has(classValue)
            ? frameTypesFor(classValue).filter((t) => frameType?.values?.some((v) => v.value === t))
            : [];

    const [comboPending, setComboPending] = useState(false);
    const [comboResult, setComboResult] = useState<{ok: true} | {ok: false; message: string} | null>(null);

    const isEditing = stagedClass !== null;
    const effectiveClass = stagedClass ?? classRounded;
    const effectiveType = isEditing ? (stagedType !== "" ? Number(stagedType) : null) : typeRounded;
    const showTypeGrid = effectiveClass !== null && FRAME_TYPE_APPLIES_FOR.has(effectiveClass);
    const stagedNeedsType = stagedClass !== null && FRAME_TYPE_APPLIES_FOR.has(stagedClass);

    const handleClassClick = (value: number) => {
        setStagedClass(value);
        if (FRAME_TYPE_APPLIES_FOR.has(value) && value === classRounded && typeRounded !== null) {
            setStagedType(String(typeRounded));
        } else if (reference) {
            // Nothing to confirm in a reference, so go straight to a type: X where there is
            // one.
            const types = documentedTypes(value);
            setStagedType(types.length === 0 ? "" : String(types.includes(1) ? 1 : types[0]));
        } else {
            setStagedType("");
        }
        setComboResult(null);
    };

    const handleTypeClick = (value: number) => {
        if (!isEditing && effectiveClass !== null) {
            setStagedClass(effectiveClass);
        }
        setStagedType(String(value));
        setComboResult(null);
    };

    const handleCancel = () => {
        setStagedClass(null);
        setStagedType("");
        setComboResult(null);
    };

    const handleCombinedSet = async () => {
        if (!onSet || stagedClass === null || (stagedNeedsType && stagedType === "")) return;
        setComboPending(true);
        setComboResult(null);
        try {
            await onSet("FRAME_CLASS", stagedClass);
            if (stagedNeedsType) {
                await onSet("FRAME_TYPE", Number(stagedType));
            }
            setComboResult({ok: true});
            setStagedClass(null);
            setStagedType("");
        } catch (error) {
            setComboResult({ok: false, message: error instanceof Error ? error.message : String(error)});
        } finally {
            setComboPending(false);
        }
    };

    const classLabel = frameClass?.values?.find((v) => v.value === effectiveClass)?.label ?? null;
    const typeLabel =
        showTypeGrid && effectiveType !== null ? (frameType?.values?.find((v) => v.value === effectiveType)?.label ?? null) : null;
    const scripted = effectiveClass !== null && SCRIPTED_FRAME_CLASSES.has(effectiveClass);
    const typeOptions = effectiveClass !== null ? documentedTypes(effectiveClass) : [];
    const missingType = stagedNeedsType && stagedType === "";
    const layout = reference && effectiveClass !== null ? findFrameLayout(effectiveClass, effectiveType ?? 0) : null;

    return (
        <div className="flex w-full flex-col gap-4">
            <h2 className="text-heading text-text-primary">Frame</h2>

            {!reference && (
                <div className="flex items-center gap-2">
                    <span className="text-label text-text-helper">Status</span>
                    <span className={`text-label ${STATUS_TONE[status]}`}>{STATUS_LABEL[status]}</span>
                </div>
            )}

            {sheetState.status === "loading" && (
                <p className="text-label text-text-helper">Loading ArduCopter parameter reference…</p>
            )}
            {sheetState.status === "error" && <p className="text-label text-state-danger">{sheetState.message}</p>}

            {frameClass && (
                // Sticky, so the preview, types and Set stay in view while the class grid
                // scrolls.
                <div className="sticky top-0 z-10 flex items-start gap-4 border border-border-subtle bg-layer-01 p-4 shadow-[0_8px_16px_-8px_rgba(0,0,0,0.6)]">
                    <div className="flex h-44 w-44 shrink-0 items-center justify-center bg-background p-2">
                        <DiagramContent classValue={effectiveClass} typeValue={effectiveType} numbers highlight={hot} />
                    </div>
                    <div className="flex min-w-0 flex-1 flex-col gap-3">
                        <div className="flex flex-col gap-1">
                            {!reference && (
                                <span className="text-micro text-text-helper">{isEditing ? "Previewing" : "Currently set to"}</span>
                            )}
                            <span className="text-body text-text-primary">
                                {classLabel ?? (effectiveClass === null ? "Not read yet" : `Frame class ${effectiveClass}`)}
                                {typeLabel && ` — ${typeLabel}`}
                            </span>
                            {scripted && (
                                <span className="text-label text-text-helper">
                                    Motor layout is defined by a Lua script — there's no fixed diagram to show.
                                </span>
                            )}
                        </div>

                        {frameType && typeOptions.length > 0 && (
                            <div className="flex min-w-0 flex-col gap-1.5">
                                <span className="text-label text-text-secondary">Frame Type</span>
                                <div
                                    className={`flex gap-2 overflow-x-auto border p-1 pb-2 ${missingType ? "border-border-strong" : "border-transparent"}`}
                                >
                                    {typeOptions.map((typeValue) => (
                                        <Tile
                                            key={typeValue}
                                            size="sm"
                                            label={frameType.values?.find((v) => v.value === typeValue)?.label ?? `Type ${typeValue}`}
                                            selected={effectiveType === typeValue}
                                            disabled={comboPending}
                                            onClick={() => handleTypeClick(typeValue)}
                                        >
                                            <DiagramContent classValue={effectiveClass} typeValue={typeValue} />
                                        </Tile>
                                    ))}
                                </div>
                            </div>
                        )}

                        {isEditing && !reference && (
                            <div className="flex flex-wrap items-center gap-2">
                                <button
                                    type="button"
                                    disabled={missingType || comboPending}
                                    onClick={() => void handleCombinedSet()}
                                    className="h-control-sm w-fit border border-border-subtle px-3 text-label text-text-primary hover:enabled:bg-layer-hover-01 disabled:text-text-disabled"
                                >
                                    {comboPending ? "Setting…" : "Set Frame"}
                                </button>
                                <button
                                    type="button"
                                    disabled={comboPending}
                                    onClick={handleCancel}
                                    className="text-label text-text-helper hover:text-text-primary"
                                >
                                    Cancel
                                </button>
                                {comboResult && !comboResult.ok && (
                                    <span className="text-label text-state-danger">{comboResult.message}</span>
                                )}
                                {comboResult?.ok && <span className="text-label text-state-ok">Set.</span>}
                            </div>
                        )}
                    </div>
                </div>
            )}

            {layout && (
                <div className="flex flex-col gap-2">
                    <span className="text-label text-text-secondary">Motors</span>
                    <div className="overflow-x-auto pb-1">
                        <div className="flex w-max gap-2">
                            {layout.motors.map((motor) => (
                                <MotorCard
                                    key={motor.number}
                                    layout={layout}
                                    motor={motor}
                                    fn={motorFunction.get(motor.number)}
                                    hot={hot === motor.number}
                                    onHot={setHot}
                                >
                                    <span className="text-micro text-text-helper uppercase">Default output</span>
                                    <span className="flex h-control-sm items-center border-b border-border-strong bg-layer-01 px-2 font-mono text-body text-text-primary">
                                        {motor.number}
                                    </span>
                                </MotorCard>
                            ))}
                        </div>
                    </div>
                </div>
            )}

            {frameClass && (
                <div className="flex flex-col gap-2">
                    <span className="text-label text-text-secondary">Frame Class</span>
                    <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-2">
                        {frameClass.values
                            ?.filter((option) => option.value !== 0)
                            .map((option) => (
                                <Tile
                                    key={option.value}
                                    label={option.label}
                                    selected={effectiveClass === option.value}
                                    disabled={comboPending}
                                    onClick={() => handleClassClick(option.value)}
                                >
                                    <DiagramContent classValue={option.value} typeValue={null} />
                                </Tile>
                            ))}
                    </div>
                </div>
            )}

            {!reference && (
                <p className="text-label text-text-helper">
                    Both only take effect after a reboot — once you've set the ones you need,{" "}
                    <button
                        type="button"
                        onClick={() => void reboot.reboot()}
                        disabled={reboot.pending}
                        className="text-state-info underline disabled:text-text-disabled"
                    >
                        {reboot.pending ? "rebooting…" : "reboot the vehicle"}
                    </button>
                    .
                </p>
            )}
            {reboot.error && <p className="text-label text-state-danger">{reboot.error}</p>}
        </div>
    );
}
