import {RC_CHANNEL_UNUSED} from "@/lib/calibration/rcChannels.ts";
import {StickFunction} from "@/lib/calibration/useRadioCalibration.ts";
import {LiveParamEntry} from "@/lib/params/liveParams.ts";

export const RCMAP_PARAM: Record<StickFunction, string> = {
    roll: "RCMAP_ROLL",
    pitch: "RCMAP_PITCH",
    throttle: "RCMAP_THROTTLE",
    yaw: "RCMAP_YAW",
};

// Mode 2 only, by far the most common.
export const LEFT_STICK: {vertical: StickFunction; horizontal: StickFunction} = {vertical: "throttle", horizontal: "yaw"};
export const RIGHT_STICK: {vertical: StickFunction; horizontal: StickFunction} = {vertical: "pitch", horizontal: "roll"};

/**
 * ArduPilot's reversed param changed name and values across versions. Checked on channel 1 and
 * assumed uniform.
 */
export function reversedParamIsBool(live: Map<string, LiveParamEntry>): boolean {
    return live.has("RC1_REVERSED");
}

export function isReversed(live: Map<string, LiveParamEntry>, channel: number, boolScheme: boolean): boolean {
    if (boolScheme) {
        return live.get(`RC${channel}_REVERSED`)?.value === 1;
    }
    return live.get(`RC${channel}_REV`)?.value === -1;
}

export interface ChannelCalibration {
    channel: number;
    min: number;
    max: number;
    trim: number;
    reversed: boolean;
}

/** `null` until the vehicle has reported all of these params. */
export function resolveChannelCalibration(
    fn: StickFunction,
    live: Map<string, LiveParamEntry>,
    boolScheme: boolean,
): ChannelCalibration | null {
    const mapped = live.get(RCMAP_PARAM[fn])?.value;
    if (mapped === undefined) {
        return null;
    }
    const channel = Math.round(mapped);
    const min = live.get(`RC${channel}_MIN`)?.value;
    const max = live.get(`RC${channel}_MAX`)?.value;
    const trim = live.get(`RC${channel}_TRIM`)?.value;
    if (min === undefined || max === undefined || trim === undefined) {
        return null;
    }
    return {channel, min, max, trim, reversed: isReversed(live, channel, boolScheme)};
}

/**
 * -1..1. Throttle is linear across `[min, max]` since it has no centered rest; others deflect
 * around trim. Positive is right, up or more.
 */
export function axisFromRaw(fn: StickFunction, raw: number, cal: ChannelCalibration): number {
    const {min, max, trim} = cal;
    let value: number;
    if (fn === "throttle") {
        value = max > min ? ((raw - min) / (max - min)) * 2 - 1 : 0;
    } else {
        const half = raw >= trim ? Math.max(1, max - trim) : Math.max(1, trim - min);
        value = (raw - trim) / half;
    }
    value = Math.min(1, Math.max(-1, value));
    return stickSign(fn, cal) * value;
}

/** ArduPilot reads higher pitch PWM as nose up, so stick up is the low end. */
function stickSign(fn: StickFunction, cal: ChannelCalibration): 1 | -1 {
    return cal.reversed !== (fn === "pitch") ? -1 : 1;
}

/** Inverse of `axisFromRaw`. */
export function rawFromAxis(fn: StickFunction, axis: number, cal: ChannelCalibration): number {
    const {min, max, trim} = cal;
    const signed = stickSign(fn, cal) * axis;
    let raw: number;
    if (fn === "throttle") {
        raw = max > min ? min + ((signed + 1) / 2) * (max - min) : trim;
    } else {
        const half = signed >= 0 ? Math.max(1, max - trim) : Math.max(1, trim - min);
        raw = trim + signed * half;
    }
    return Math.round(Math.min(Math.max(raw, min), max));
}

function resolveAxisFromChannels(
    fn: StickFunction,
    channels: number[] | null,
    live: Map<string, LiveParamEntry>,
    boolScheme: boolean,
): number | null {
    const cal = resolveChannelCalibration(fn, live, boolScheme);
    if (!cal || !channels) {
        return null;
    }
    const raw = channels[cal.channel - 1];
    if (raw === undefined || raw === RC_CHANNEL_UNUSED) {
        return null;
    }
    return axisFromRaw(fn, raw, cal);
}

export function resolveStick(
    layout: {vertical: StickFunction; horizontal: StickFunction},
    channels: number[] | null,
    live: Map<string, LiveParamEntry>,
    boolScheme: boolean,
): {x: number | null; y: number | null} {
    return {
        x: resolveAxisFromChannels(layout.horizontal, channels, live, boolScheme),
        y: resolveAxisFromChannels(layout.vertical, channels, live, boolScheme),
    };
}
