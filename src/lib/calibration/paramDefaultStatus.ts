import {LiveParamEntry} from "@/lib/params/liveParams.ts";

export type ParamDefaultStatus = "complete" | "incomplete" | "unknown";

/**
 * All-zero means never calibrated, as in QGroundControl's `accelSetupNeeded`; `FRAME_CLASS` 0
 * is likewise "Undefined". Unknown until every param has been read.
 */
export function paramDefaultStatus(live: Map<string, LiveParamEntry>, names: string[]): ParamDefaultStatus {
    const values = names.map((name) => live.get(name)?.value);
    if (values.some((value) => value === undefined)) return "unknown";
    return values.every((value) => value === 0) ? "incomplete" : "complete";
}
