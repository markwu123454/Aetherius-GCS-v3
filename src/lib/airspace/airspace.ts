import type {FeatureCollection, MultiPolygon, Polygon} from "geojson";
import {expandCollection, type EncodedCollection} from "./expand";
import {airspaceDefinition, type AirspaceClass, type AirspaceClassSettings} from "./classes.ts";

export * from "./classes.ts";

export interface AirspaceManifest {
    cycle: string | null;
    format: string;
    classes: Record<string, {file: string; features: number; bytes: number; worstDeviationM: number}>;
}

export type AirspaceGeometry = FeatureCollection<Polygon | MultiPolygon>;

/** Null if the file is missing, which is normal: Class E is generated locally and gitignored. */
export async function loadAirspaceClass(id: AirspaceClass): Promise<AirspaceGeometry | null> {
    const response = await fetch(`airspace/class-${id}.json`);
    if (!response.ok) return null;

    const encoded = (await response.json()) as EncodedCollection;
    return expandCollection(encoded);
}

export async function loadAirspaceManifest(): Promise<AirspaceManifest | null> {
    const response = await fetch("airspace/index.json");
    return response.ok ? ((await response.json()) as AirspaceManifest) : null;
}

export function resolveToken(token: string): string {
    return getComputedStyle(document.documentElement).getPropertyValue(token).trim() || "#888888";
}

export function airspaceColor(id: AirspaceClass, settings: AirspaceClassSettings): string {
    return settings.color ?? resolveToken(airspaceDefinition(id).colorToken);
}

export function describeAltitude(value: number | null, code: string | null): string {
    if (code === "SFC") return "SFC";
    if (value === null) return "—";
    return `${value.toLocaleString()} ${code ?? "MSL"}`;
}
