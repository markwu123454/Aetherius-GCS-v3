/** Display only; the backend always uses meters. */

export type DistanceUnit = "m" | "ft" | "km" | "mi" | "nmi";

export interface DistanceUnitDef {
    value: DistanceUnit;
    label: string;
    suffix: string;
    fromMeters: (m: number) => number;
    /** Enough that a few meters doesn't read as "0.00" in km/mi. */
    decimals: number;
}

export const DISTANCE_UNITS: DistanceUnitDef[] = [
    {value: "m", label: "Meters", suffix: "m", fromMeters: (v) => v, decimals: 1},
    {value: "ft", label: "Feet", suffix: "ft", fromMeters: (v) => v * 3.2808398950131, decimals: 1},
    {value: "km", label: "Kilometers", suffix: "km", fromMeters: (v) => v / 1000, decimals: 3},
    {value: "mi", label: "Miles", suffix: "mi", fromMeters: (v) => v / 1609.344, decimals: 3},
    {value: "nmi", label: "Nautical miles", suffix: "nmi", fromMeters: (v) => v / 1852, decimals: 3},
];

const BY_VALUE: Record<DistanceUnit, DistanceUnitDef> = Object.fromEntries(
    DISTANCE_UNITS.map((u) => [u.value, u]),
) as Record<DistanceUnit, DistanceUnitDef>;

export function distanceUnitDef(unit: DistanceUnit): DistanceUnitDef {
    return BY_VALUE[unit];
}

export function convertDistance(meters: number, unit: DistanceUnit): number {
    return BY_VALUE[unit].fromMeters(meters);
}

export function formatDistance(meters: number | null, unit: DistanceUnit): string {
    if (meters === null) return "—";
    const def = BY_VALUE[unit];
    return `${def.fromMeters(meters).toFixed(def.decimals)}${def.suffix}`;
}
