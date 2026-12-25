/**
 * Horizontal speed, display only; climb rate has its own unit (see units/verticalSpeed.ts).
 * Never apply this to values sent to the vehicle (`Waypoint.speed`, `TRIM_ARSPD_CM`), which
 * stay in m/s to avoid round-trip drift.
 */

export type SpeedUnit = "mps" | "kmh" | "mph" | "kt";

export interface SpeedUnitDef {
    value: SpeedUnit;
    label: string;
    /** Appended without a space. */
    suffix: string;
    fromMps: (mps: number) => number;
    /** For the tape's center readout and inline text. */
    decimals: number;
    /** Spacing between ticks, in this unit. */
    tapeTick: number;
    /** Every Nth tick (by value, not index) is labeled. */
    tapeMajorEvery: number;
    /** Tape edge value in this unit, close to ±6 m/s. */
    tapeHalfRange: number;
    /** Separate from `decimals` in case a unit's `tapeMajorEvery` isn't whole. */
    tapeTickDecimals: number;
}

export const SPEED_UNITS: SpeedUnitDef[] = [
    {
        value: "mps",
        label: "Meters per second",
        suffix: "m/s",
        fromMps: (v) => v,
        decimals: 1,
        tapeTick: 1,
        tapeMajorEvery: 2,
        tapeHalfRange: 6,
        tapeTickDecimals: 0,
    },
    {
        value: "kmh",
        label: "Kilometers per hour",
        suffix: "km/h",
        fromMps: (v) => v * 3.6,
        decimals: 1,
        tapeTick: 5,
        tapeMajorEvery: 10,
        tapeHalfRange: 25,
        tapeTickDecimals: 0,
    },
    {
        value: "mph",
        label: "Miles per hour",
        suffix: "mph",
        fromMps: (v) => v * 2.2369362920544,
        decimals: 1,
        tapeTick: 2,
        tapeMajorEvery: 10,
        tapeHalfRange: 14,
        tapeTickDecimals: 0,
    },
    {
        value: "kt",
        label: "Knots",
        suffix: "kt",
        fromMps: (v) => v * 1.9438444924406,
        decimals: 1,
        tapeTick: 2,
        tapeMajorEvery: 10,
        tapeHalfRange: 12,
        tapeTickDecimals: 0,
    },
];

const BY_VALUE: Record<SpeedUnit, SpeedUnitDef> = Object.fromEntries(
    SPEED_UNITS.map((u) => [u.value, u]),
) as Record<SpeedUnit, SpeedUnitDef>;

export function speedUnitDef(unit: SpeedUnit): SpeedUnitDef {
    return BY_VALUE[unit];
}

export function convertSpeed(mps: number, unit: SpeedUnit): number {
    return BY_VALUE[unit].fromMps(mps);
}

export function formatSpeed(mps: number | null, unit: SpeedUnit): string {
    if (mps === null) return "—";
    const def = BY_VALUE[unit];
    return `${def.fromMps(mps).toFixed(def.decimals)}${def.suffix}`;
}
