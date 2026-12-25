/** Separate from `speedUnit` because climb rate is conventionally shown in ft/min. */

export type VerticalSpeedUnit = "mps" | "ftMin";

export interface VerticalSpeedUnitDef {
    value: VerticalSpeedUnit;
    label: string;
    suffix: string;
    fromMps: (mps: number) => number;
    decimals: number;
}

export const VERTICAL_SPEED_UNITS: VerticalSpeedUnitDef[] = [
    {value: "mps", label: "Meters per second", suffix: "m/s", fromMps: (v) => v, decimals: 1},
    {value: "ftMin", label: "Feet per minute", suffix: "ft/min", fromMps: (v) => v * 196.850393701, decimals: 0},
];

const BY_VALUE: Record<VerticalSpeedUnit, VerticalSpeedUnitDef> = Object.fromEntries(
    VERTICAL_SPEED_UNITS.map((u) => [u.value, u]),
) as Record<VerticalSpeedUnit, VerticalSpeedUnitDef>;

export function verticalSpeedUnitDef(unit: VerticalSpeedUnit): VerticalSpeedUnitDef {
    return BY_VALUE[unit];
}

export function formatVerticalSpeed(mps: number | null, unit: VerticalSpeedUnit): string {
    if (mps === null) return "—";
    const def = BY_VALUE[unit];
    return `${def.fromMps(mps).toFixed(def.decimals)}${def.suffix}`;
}
