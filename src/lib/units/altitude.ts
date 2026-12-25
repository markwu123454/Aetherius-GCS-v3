/**
 * Display only. Never apply this to values sent to the vehicle (waypoint and takeoff altitude,
 * `FENCE_ALT_MAX`/`MIN`), which stay in meters to avoid round-trip drift.
 */

export type AltitudeUnit = "m" | "ft";

export interface AltitudeUnitDef {
    value: AltitudeUnit;
    label: string;
    suffix: string;
    fromMeters: (m: number) => number;
    decimals: number;
    /** Spacing between ticks, in this unit. */
    tapeTick: number;
    /** Every Nth tick (by value) is labeled. */
    tapeMajorEvery: number;
    /** Tape edge value in this unit, close to ±25 m. */
    tapeHalfRange: number;
    tapeTickDecimals: number;
}

export const ALTITUDE_UNITS: AltitudeUnitDef[] = [
    {
        value: "m",
        label: "Meters",
        suffix: "m",
        fromMeters: (v) => v,
        decimals: 1,
        tapeTick: 5,
        tapeMajorEvery: 10,
        tapeHalfRange: 25,
        tapeTickDecimals: 0,
    },
    {
        value: "ft",
        label: "Feet",
        suffix: "ft",
        fromMeters: (v) => v * 3.2808398950131,
        decimals: 0,
        tapeTick: 20,
        tapeMajorEvery: 100,
        tapeHalfRange: 80,
        tapeTickDecimals: 0,
    },
];

const BY_VALUE: Record<AltitudeUnit, AltitudeUnitDef> = Object.fromEntries(
    ALTITUDE_UNITS.map((u) => [u.value, u]),
) as Record<AltitudeUnit, AltitudeUnitDef>;

export function altitudeUnitDef(unit: AltitudeUnit): AltitudeUnitDef {
    return BY_VALUE[unit];
}

export function convertAltitude(meters: number, unit: AltitudeUnit): number {
    return BY_VALUE[unit].fromMeters(meters);
}

export function formatAltitude(meters: number | null, unit: AltitudeUnit): string {
    if (meters === null) return "—";
    const def = BY_VALUE[unit];
    return `${def.fromMeters(meters).toFixed(def.decimals)}${def.suffix}`;
}
