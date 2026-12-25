export type WaypointAction = "waypoint" | "takeoff" | "loiter" | "returnToLaunch" | "land";

export interface Waypoint {
    /** For React keys only; the backend goes by array order. */
    id: number;
    lat: number;
    lon: number;
    /** Meters above home. */
    altitude: number;
    /** m/s, null = autopilot default. Not uploaded yet. */
    speed: number | null;
    action: WaypointAction;
}

export const DEFAULT_WAYPOINT_ALTITUDE_M = 30;
