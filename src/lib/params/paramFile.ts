import {LiveParamEntry} from "./liveParams.ts";
import {ParamDef, ParamGroup} from "./paramSheet.ts";

export interface ParamFileEntry {
    name: string;
    value: number;
}

const CHANGE_TOLERANCE = 1e-6;

/**
 * `NAME,VALUE` lines, compatible with Mission Planner, QGroundControl and MAVProxy. Full
 * precision, since `formatParamValue` is lossy.
 */
export function serializeParamFile(values: Map<string, LiveParamEntry>, firmware: string): string {
    const lines = [`# Aetherius GCS — ${firmware} — ${new Date().toISOString()}`];
    for (const name of [...values.keys()].sort()) {
        lines.push(`${name},${values.get(name)!.value}`);
    }
    return lines.join("\n") + "\n";
}

/** Skips blank lines, `#` comments and malformed lines. */
export function parseParamFile(text: string): ParamFileEntry[] {
    const entries: ParamFileEntry[] = [];
    for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith("#")) continue;
        const [name, rawValue] = line.split(",").map((s) => s.trim());
        if (!name || rawValue === undefined || rawValue === "") continue;
        const value = Number(rawValue);
        if (Number.isNaN(value)) continue;
        entries.push({name, value});
    }
    return entries;
}

export type ParamDiffStatus = "changed" | "unrecognized" | "unchanged";

export interface ParamDiffRow {
    name: string;
    fileValue: number;
    liveValue: number | undefined;
    /** `null` if the param sheet doesn't document this name. */
    def: ParamDef | null;
    status: ParamDiffStatus;
}

function flatParamIndex(groups: ParamGroup[]): Map<string, ParamDef> {
    const index = new Map<string, ParamDef>();
    for (const group of groups) {
        for (const param of group.params) {
            index.set(param.name, param);
        }
    }
    return index;
}

/**
 * `groups` only adds flags for display. "Unrecognized" means the vehicle never reported the
 * name, a sign that the file belongs to another vehicle.
 */
export function buildParamDiff(
    fileEntries: ParamFileEntry[],
    live: Map<string, LiveParamEntry>,
    groups: ParamGroup[] | null,
): ParamDiffRow[] {
    const defIndex = groups ? flatParamIndex(groups) : new Map<string, ParamDef>();
    return fileEntries.map((entry): ParamDiffRow => {
        const liveEntry = live.get(entry.name);
        const def = defIndex.get(entry.name) ?? null;
        const status: ParamDiffStatus =
            liveEntry === undefined
                ? "unrecognized"
                : Math.abs(liveEntry.value - entry.value) < CHANGE_TOLERANCE
                  ? "unchanged"
                  : "changed";
        return {name: entry.name, fileValue: entry.value, liveValue: liveEntry?.value, def, status};
    });
}
