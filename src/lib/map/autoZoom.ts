import type {AutoZoomMode} from "@/lib/settings/settings.ts";

/** Zoom while essentially stationary. Matches `FIRST_FIX_ZOOM` in `MapView.tsx`. */
const NEAR_ZOOM = 17;
const FAR_ZOOM = 13;

/** Below this it's GPS noise. */
const MIN_ZOOM_SPEED_MPS = 2;
/** Above small-UAS cruise, so the view widens before a fast pass. */
const MAX_ZOOM_SPEED_MPS = 30;

/** ~400 ft, the usual small-UAS ceiling. */
const MAX_ZOOM_ALT_M = 120;

function clamp(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, value));
}

/** Zoom is already logarithmic, so a linear blend looks smooth. */
function zoomFor(value: number, lo: number, hi: number): number {
    const t = clamp((value - lo) / (hi - lo), 0, 1);
    return NEAR_ZOOM + (FAR_ZOOM - NEAR_ZOOM) * t;
}

/** `null` when off or without telemetry; leave the camera's zoom alone. */
export function autoZoomTarget(mode: AutoZoomMode, groundspeedMps: number | null, altitudeM: number | null): number | null {
    switch (mode) {
        case "off":
            return null;
        case "groundspeed":
            return groundspeedMps === null ? null : zoomFor(groundspeedMps, MIN_ZOOM_SPEED_MPS, MAX_ZOOM_SPEED_MPS);
        case "altitude":
            return altitudeM === null ? null : zoomFor(altitudeM, 0, MAX_ZOOM_ALT_M);
    }
}
