/**
 * Classes where `FRAME_TYPE` does something, verified against ArduPilot's AP_Motors source
 * rather than the param docs. The others ignore it.
 */
export const FRAME_TYPE_APPLIES_FOR = new Set([1, 2, 3, 4, 5, 12, 14]);

/** A Lua script defines the motor layout, so there's no geometry to draw. */
export const SCRIPTED_FRAME_CLASSES = new Set([15, 16, 17]);
