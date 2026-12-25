export type VehicleFirmware = "ArduCopter" | "ArduPlane";

export const VEHICLE_FIRMWARES: VehicleFirmware[] = ["ArduCopter", "ArduPlane"];

/** Means "every group"; never a real key. */
export const ALL_GROUPS_KEY = "*";

export interface ParamOption {
    value: number;
    label: string;
}

/** From ArduPilot's `apm.pdef.xml`: what the firmware accepts, not what the vehicle has set. */
export interface ParamDef {
    name: string;
    humanName: string;
    description: string;
    user: "Standard" | "Advanced";
    units?: string;
    unitText?: string;
    range?: [number, number];
    increment?: number;
    /** Named values, e.g. `RTL_ALT_TYPE`'s 0/1. */
    values?: ParamOption[];
    /** Named bits, e.g. `SUPER_SIMPLE`'s switch mask. */
    bitmask?: ParamOption[];
    readOnly?: boolean;
    rebootRequired?: boolean;
    volatile?: boolean;
    calibration?: boolean;
}

/** ArduPilot's own grouping: one `<parameters name="...">` block. */
export interface ParamGroup {
    key: string;
    params: ParamDef[];
}

export interface ParamSheet {
    vehicle: VehicleFirmware;
    source: string;
    fetchedAt: string;
    groups: ParamGroup[];
}

/** `"COMPASS_"` → `"COMPASS"` */
export function groupLabel(key: string): string {
    return key.endsWith("_") ? key.slice(0, -1) : key;
}

const cache = new Map<VehicleFirmware, Promise<ParamSheet>>();

/** Fetched rather than bundled, since each sheet is ~2MB. */
export function loadParamSheet(vehicle: VehicleFirmware): Promise<ParamSheet> {
    let pending = cache.get(vehicle);
    if (!pending) {
        pending = fetch(`/params/${vehicle}.json`).then((response) => {
            if (!response.ok) {
                throw new Error(`could not load ${vehicle} parameter sheet (${response.status})`);
            }
            return response.json() as Promise<ParamSheet>;
        });
        cache.set(vehicle, pending);
    }
    return pending;
}

export interface ParamMatch {
    group: string;
    param: ParamDef;
}

interface SearchIndexEntry {
    match: ParamMatch;
    nameLower: string;
    humanNameLower: string;
}

/** Lowercasing ~5000 parameters on every keystroke made search lag. */
const searchIndexCache = new WeakMap<ParamSheet, SearchIndexEntry[]>();

function getSearchIndex(sheet: ParamSheet): SearchIndexEntry[] {
    let index = searchIndexCache.get(sheet);
    if (!index) {
        index = [];
        for (const group of sheet.groups) {
            for (const param of group.params) {
                index.push({
                    match: {group: group.key, param},
                    nameLower: param.name.toLowerCase(),
                    humanNameLower: param.humanName.toLowerCase(),
                });
            }
        }
        searchIndexCache.set(sheet, index);
    }
    return index;
}

export function searchParams(sheet: ParamSheet, query: string): ParamMatch[] {
    const q = query.trim().toLowerCase();
    if (!q) {
        return [];
    }

    const matches: ParamMatch[] = [];
    for (const entry of getSearchIndex(sheet)) {
        if (entry.nameLower.includes(q) || entry.humanNameLower.includes(q)) {
            matches.push(entry.match);
        }
    }
    return matches;
}
