import type {ParamOption} from "./paramSheet.ts";

/** Degrees, ArduPilot's 3-2-1 convention. */
export interface RotationDeg {
    roll: number;
    pitch: number;
    yaw: number;
}

/**
 * ArduPilot's `enum Rotation` (`AP_Math/rotations.h`). For 38, the param reference's label says
 * Roll180, but the header's angles are the ones below.
 */
const ROTATIONS: Record<number, RotationDeg> = {
    0: {roll: 0, pitch: 0, yaw: 0},
    1: {roll: 0, pitch: 0, yaw: 45},
    2: {roll: 0, pitch: 0, yaw: 90},
    3: {roll: 0, pitch: 0, yaw: 135},
    4: {roll: 0, pitch: 0, yaw: 180},
    5: {roll: 0, pitch: 0, yaw: 225},
    6: {roll: 0, pitch: 0, yaw: 270},
    7: {roll: 0, pitch: 0, yaw: 315},
    8: {roll: 180, pitch: 0, yaw: 0},
    9: {roll: 180, pitch: 0, yaw: 45},
    10: {roll: 180, pitch: 0, yaw: 90},
    11: {roll: 180, pitch: 0, yaw: 135},
    12: {roll: 0, pitch: 180, yaw: 0},
    13: {roll: 180, pitch: 0, yaw: 225},
    14: {roll: 180, pitch: 0, yaw: 270},
    15: {roll: 180, pitch: 0, yaw: 315},
    16: {roll: 90, pitch: 0, yaw: 0},
    17: {roll: 90, pitch: 0, yaw: 45},
    18: {roll: 90, pitch: 0, yaw: 90},
    19: {roll: 90, pitch: 0, yaw: 135},
    20: {roll: 270, pitch: 0, yaw: 0},
    21: {roll: 270, pitch: 0, yaw: 45},
    22: {roll: 270, pitch: 0, yaw: 90},
    23: {roll: 270, pitch: 0, yaw: 135},
    24: {roll: 0, pitch: 90, yaw: 0},
    25: {roll: 0, pitch: 270, yaw: 0},
    26: {roll: 0, pitch: 180, yaw: 90},
    27: {roll: 0, pitch: 180, yaw: 270},
    28: {roll: 90, pitch: 90, yaw: 0},
    29: {roll: 180, pitch: 90, yaw: 0},
    30: {roll: 270, pitch: 90, yaw: 0},
    31: {roll: 90, pitch: 180, yaw: 0},
    32: {roll: 270, pitch: 180, yaw: 0},
    33: {roll: 90, pitch: 270, yaw: 0},
    34: {roll: 180, pitch: 270, yaw: 0},
    35: {roll: 270, pitch: 270, yaw: 0},
    36: {roll: 90, pitch: 180, yaw: 90},
    37: {roll: 90, pitch: 0, yaw: 270},
    38: {roll: 90, pitch: 68.8, yaw: 293.3},
    39: {roll: 0, pitch: 315, yaw: 0},
    40: {roll: 90, pitch: 315, yaw: 0},
    41: {roll: 0, pitch: 7, yaw: 0},
    42: {roll: 45, pitch: 0, yaw: 0},
    43: {roll: 315, pitch: 0, yaw: 0},
};

/** Custom rotations take their angles from their own params. */
export const ROTATION_CUSTOM_OLD = 100;
export const ROTATION_CUSTOM_1 = 101;
export const ROTATION_CUSTOM_2 = 102;

const CUSTOM_LABELS: Record<number, string> = {
    [ROTATION_CUSTOM_OLD]: "Custom (4.1 and older)",
    [ROTATION_CUSTOM_1]: "Custom 1",
    [ROTATION_CUSTOM_2]: "Custom 2",
};

export function rotationAngles(value: number): RotationDeg | null {
    return ROTATIONS[value] ?? null;
}

/** Yaw, pitch, roll: the param reference's order, and the order they're applied in. */
export function rotationLabel(value: number, fallback?: string): string {
    const angles = ROTATIONS[value];
    if (!angles) return CUSTOM_LABELS[value] ?? fallback ?? `Value ${value}`;
    const parts = (["yaw", "pitch", "roll"] as const)
        .filter((axis) => angles[axis] !== 0)
        .map((axis) => `${axis[0].toUpperCase()}${axis.slice(1)} ${Math.round(angles[axis])}°`);
    return parts.length === 0 ? "None" : parts.join(", ");
}

/** The param reference's list omits 41, which no board uses. */
export function rotationOptions(defValues: ParamOption[] | undefined): ParamOption[] {
    const values = defValues?.map((o) => o.value) ?? [
        ...Object.keys(ROTATIONS).map(Number).filter((v) => v !== 41),
        ROTATION_CUSTOM_OLD,
        ROTATION_CUSTOM_1,
        ROTATION_CUSTOM_2,
    ];
    return values.map((value) => ({
        value,
        label: rotationLabel(value, defValues?.find((o) => o.value === value)?.label),
    }));
}
