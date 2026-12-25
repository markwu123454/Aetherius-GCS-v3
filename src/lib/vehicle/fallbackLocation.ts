/** Where to show a vehicle reporting 0,0, ArduPilot's placeholder before it has a fix. */
import {invoke} from "@tauri-apps/api/core";

export interface LatLon {
    lat: number;
    lon: number;
}

/** From ArduPilot's `Tools/autotest/locations.txt`. */
export const SITL_DEFAULT_LOCATION: LatLon = {lat: -35.363261, lon: 149.16523};

type DeviceLookup =
    | {state: "idle"}
    | {state: "pending"}
    | {state: "found"; location: LatLon}
    | {state: "failed"};

let lookup: DeviceLookup = {state: "idle"};

/** Not the webview's Geolocation API, which would show WebView2's permission prompt. */
function lookUpDeviceLocation(): void {
    lookup = {state: "pending"};
    invoke<LatLon | null>("device_location")
        .then((location) => {
            lookup = location ? {state: "found", location} : {state: "failed"};
        })
        .catch(() => {
            // No Tauri backend (a plain browser tab).
            lookup = {state: "failed"};
        });
}

/** `null` while the lookup is pending; the first call starts it. */
export function fallbackLocation(): {location: LatLon; source: "device" | "sitl"} | null {
    if (lookup.state === "idle") lookUpDeviceLocation();
    switch (lookup.state) {
        case "found":
            return {location: lookup.location, source: "device"};
        case "failed":
            return {location: SITL_DEFAULT_LOCATION, source: "sitl"};
        default:
            return null;
    }
}
