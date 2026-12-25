import {useEffect, useRef, useState} from "react";
import {createRoot, type Root} from "react-dom/client";
import {GeoJSONSource, Marker} from "maplibre-gl";
import {AirportLocation, Drone, LocationCurrent} from "@carbon/icons-react";
import {VehicleKind, VehiclePosition} from "@/lib/vehicle/vehicle.ts";
import {AIRSPACE_CLASSES, airspaceColor} from "@/lib/airspace/airspace.ts";
import type {AirspaceState} from "@/lib/airspace/useAirspace.ts";
import {useBaseMap} from "@/lib/map/useBaseMap.ts";
import {useVehicleTrack} from "@/lib/map/useVehicleTrack.ts";
import {autoZoomTarget} from "@/lib/map/autoZoom.ts";
import {useVehicle} from "@/lib/vehicle/useVehicle.ts";
import {useSettings} from "@/lib/settings/useSettings.ts";
import {useUploadedWaypoints} from "@/lib/mission/useMission.ts";
import {resolveToken} from "@/lib/airspace/airspace.ts";

const FIRST_FIX_ZOOM = 17;

/** The `LocationCurrent` artwork points northeast, not north. */
const LOCATION_CURRENT_BEARING = 45;

/**
 * Bounds on the gap between fixes: below the floor interpolation speed blows up; above the
 * ceiling, a late fix is snapped to.
 */
const MIN_INTERPOLATE_MS = 20;
const MAX_INTERPOLATE_MS = 500;

/** Fraction of the remaining zoom gap closed per tick (~60fps), about 86% in a quarter second. */
const AUTO_ZOOM_EASE = 0.06;

function clamp(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, value));
}

function lerp(a: number, b: number, t: number): number {
    return a + (b - a) * t;
}

/** Shortest path across the 0/360 wrap. */
function lerpAngle(a: number, b: number, t: number): number {
    const delta = ((((b - a) % 360) + 540) % 360) - 180;
    return a + delta * t;
}

function lerpLngLat(a: [number, number], b: [number, number], t: number): [number, number] {
    return [lerp(a[0], b[0], t), lerp(a[1], b[1], t)];
}

/**
 * scaleX is roll, scaleY is pitch, applied before MapLibre's heading rotation so they stay
 * aligned with the body.
 */
function VehicleMarkerIcon({kind, roll, pitch}: {kind: VehicleKind | null; roll: number; pitch: number}) {
    const icon = kind === "multirotor" ? <Drone size={28}/> : <LocationCurrent size={28}/>;
    return (
        <div style={{
            width: 28, height: 28, position: "relative",
            transformStyle: "preserve-3d",
            transform: `perspective(80px) rotateX(${-pitch}deg) rotateY(${roll}deg)`,
            transformOrigin: "center",
        }}>
            {/* Visible as thickness when tilted. */}
            <div style={{position: "absolute", inset: 0, transform: "translateZ(-3px)", opacity: 0.45}}>
                {icon}
            </div>
            <div style={{position: "absolute", inset: 0}}>{icon}</div>
        </div>
    );
}

function markerRotation(heading: number, kind: VehicleKind | null): number {
    return kind === "plane" || kind === null || kind === "other" ? heading - LOCATION_CURRENT_BEARING : heading;
}

interface MapViewProps {
    position: VehiclePosition | null;
    vehicleKind: VehicleKind | null;
    airspace: AirspaceState;
}

export default function MapView({position, vehicleKind, airspace}: MapViewProps) {
    const {containerRef, mapRef, styleReady} = useBaseMap();
    const track = useVehicleTrack();
    const {markerTilt, autoZoomMode} = useSettings();
    const vehicle = useVehicle();
    const uploadedWaypoints = useUploadedWaypoints();
    const tiltActive = markerTilt && vehicleKind === "multirotor";
    const roll  = tiltActive ? (vehicle.attitude?.roll  ?? 0) : 0;
    const pitch = tiltActive ? (vehicle.attitude?.pitch ?? 0) : 0;
    const markerRef = useRef<Marker | null>(null);
    const iconRootRef = useRef<Root | null>(null);
    /** A stand-in is where the vehicle is assumed to be while it reports 0,0. */
    const centeredOnRef = useRef<"standIn" | "fix" | null>(null);
    const missionMarkersRef = useRef<Marker[]>([]);
    const [following, setFollowing] = useState(false);

    // A ref because state lags the tick loop by several frames, during which `jumpTo` would
    // cancel the user's drag. `following` only styles the button.
    const followingRef = useRef(false);

    function setFollowingNow(value: boolean): void {
        followingRef.current = value;
        setFollowing(value);
    }

    const vehicleKindRef = useRef(vehicleKind);
    useEffect(() => {
        vehicleKindRef.current = vehicleKind;
    }, [vehicleKind]);

    const autoZoomModeRef = useRef(autoZoomMode);
    useEffect(() => {
        autoZoomModeRef.current = autoZoomMode;
    }, [autoZoomMode]);

    const groundspeedRef = useRef(vehicle.groundspeed);
    useEffect(() => {
        groundspeedRef.current = vehicle.groundspeed;
    }, [vehicle.groundspeed]);

    const altitudeRef = useRef<number | null>(position?.alt ?? null);
    useEffect(() => {
        altitudeRef.current = position?.alt ?? null;
    }, [position]);

    // A deliberate eased camera move is in flight; the tick loop's `jumpTo` would cut it off.
    const recenteringRef = useRef(false);

    // The last two fixes and their arrival times, which the tick loop interpolates between.
    const previousFixRef = useRef<{lngLat: [number, number]; heading: number; at: number} | null>(null);
    const latestFixRef = useRef<{lngLat: [number, number]; heading: number; at: number} | null>(null);

    // Runs after `useBaseMap`'s effect, so the map exists. The listeners die with it.
    useEffect(() => {
        const map = mapRef.current;
        if (!map) return;

        // Not `dragstart`, which fires late enough for the tick loop's `jumpTo` to swallow
        // short drags.
        map.on("mousedown", () => setFollowingNow(false));
        map.on("touchstart", () => setFollowingNow(false));

        // `zoomstart` also fires for our own easeTo; only user gestures have `originalEvent`.
        map.on("zoomstart", (event) => {
            if (event.originalEvent) {
                setFollowingNow(false);
            }
        });
    }, [mapRef]);

    useEffect(() => {
        return () => {
            iconRootRef.current?.unmount();
            iconRootRef.current = null;
            markerRef.current?.remove();
            markerRef.current = null;
            for (const m of missionMarkersRef.current) m.remove();
            missionMarkersRef.current = [];
        };
    }, []);

    useEffect(() => {
        iconRootRef.current?.render(<VehicleMarkerIcon kind={vehicleKind} roll={roll} pitch={pitch}/>);
    }, [vehicleKind, roll, pitch]);

    // Added before airspace so it renders beneath. Gray is disarmed, blue is armed.
    useEffect(() => {
        const map = mapRef.current;
        if (!map || !styleReady) return;

        const empty = {type: "Feature" as const, properties: {} as Record<string, never>, geometry: {type: "MultiLineString" as const, coordinates: [] as [number, number][][]}};

        // `styleReady` can toggle while the sources remain, and a second addSource throws.
        if (!map.getSource("track-disarmed")) {
            map.addSource("track-disarmed", {type: "geojson", data: empty});
            map.addLayer({
                id: "track-disarmed",
                type: "line",
                source: "track-disarmed",
                layout: {"line-join": "round", "line-cap": "round"},
                paint: {"line-color": "#8d8d8d", "line-width": 1.5, "line-opacity": 0.7},
            });
        }

        if (!map.getSource("track-armed")) {
            map.addSource("track-armed", {type: "geojson", data: empty});
            map.addLayer({
                id: "track-armed",
                type: "line",
                source: "track-armed",
                layout: {"line-join": "round", "line-cap": "round"},
                paint: {"line-color": "#4589ff", "line-width": 2, "line-opacity": 0.85},
            });
        }
    }, [styleReady, mapRef]);

    useEffect(() => {
        const map = mapRef.current;
        if (!map || !styleReady) return;
        (map.getSource("track-disarmed") as GeoJSONSource)?.setData(track.disarmed as never);
        (map.getSource("track-armed") as GeoJSONSource)?.setData(track.armed as never);
    }, [styleReady, track, mapRef]);

    // Added once and then shown or hidden: re-uploading Class E's 4,327 polygons on every
    // toggle is slow.
    useEffect(() => {
        const map = mapRef.current;
        if (!map || !styleReady) return;

        for (const definition of AIRSPACE_CLASSES) {
            const geometry = airspace.loaded.get(definition.id);
            if (!geometry) continue;

            const settings = airspace.classes[definition.id];
            const color = airspaceColor(definition.id, settings);
            const sourceId = `airspace-${definition.id}`;
            const fillId = `${sourceId}-fill`;
            const lineId = `${sourceId}-line`;

            if (!map.getSource(sourceId)) {
                map.addSource(sourceId, {type: "geojson", data: geometry});
                map.addLayer({
                    id: fillId,
                    type: "fill",
                    source: sourceId,
                    // Low because shelves overlap heavily at busy fields.
                    paint: {"fill-color": color, "fill-opacity": 0.08},
                });
                // Two layers, because MapLibre can't reset a dash array to solid.
                map.addLayer({
                    id: lineId,
                    type: "line",
                    source: sourceId,
                    paint: {"line-color": color, "line-width": 1.5},
                });
                map.addLayer({
                    id: `${lineId}-dashed`,
                    type: "line",
                    source: sourceId,
                    paint: {"line-color": color, "line-width": 1.5, "line-dasharray": [3, 2]},
                });
            }

            map.setPaintProperty(fillId, "fill-color", color);
            map.setPaintProperty(lineId, "line-color", color);
            map.setPaintProperty(`${lineId}-dashed`, "line-color", color);

            const shown = settings.visible;
            map.setLayoutProperty(fillId, "visibility", shown ? "visible" : "none");
            map.setLayoutProperty(lineId, "visibility", shown && !settings.dashed ? "visible" : "none");
            map.setLayoutProperty(
                `${lineId}-dashed`,
                "visibility",
                shown && settings.dashed ? "visible" : "none",
            );
        }
    }, [styleReady, airspace.loaded, airspace.classes]);

    useEffect(() => {
        const map = mapRef.current;
        if (!map || !styleReady) return;
        if (!map.getSource("mission-route")) {
            map.addSource("mission-route", {
                type: "geojson",
                data: {type: "Feature", properties: {}, geometry: {type: "LineString", coordinates: []}},
            });
            map.addLayer({
                id: "mission-route",
                type: "line",
                source: "mission-route",
                layout: {"line-join": "round", "line-cap": "round"},
                paint: {
                    "line-color": resolveToken("--color-orange-40"),
                    "line-width": 2,
                    "line-opacity": 0.85,
                    "line-dasharray": [4, 3],
                },
            });
        }
    }, [styleReady, mapRef]);

    useEffect(() => {
        const map = mapRef.current;
        if (!map || !styleReady) return;
        (map.getSource("mission-route") as GeoJSONSource | undefined)?.setData({
            type: "Feature",
            properties: {},
            geometry: {
                type: "LineString",
                coordinates: uploadedWaypoints.map((wp) => [wp.lon, wp.lat]),
            },
        });
    }, [styleReady, mapRef, uploadedWaypoints]);

    // Rebuilt from scratch: the list is short and changes are rare.
    useEffect(() => {
        const map = mapRef.current;
        if (!map || !styleReady) return;

        for (const m of missionMarkersRef.current) m.remove();
        missionMarkersRef.current = [];

        const wpExtra = (vehicle.vehicleKind === "plane" || vehicle.vehicleKind === "multirotor") ? 2 : 1;
        const activeWpIdx = vehicle.currentWp !== null ? vehicle.currentWp - wpExtra : -1;

        for (let i = 0; i < uploadedWaypoints.length; i++) {
            const wp = uploadedWaypoints[i];
            const isActive = i === activeWpIdx;

            const el = document.createElement("div");
            el.style.width = "18px";
            el.style.height = "18px";
            el.style.borderRadius = "50%";
            el.style.background = isActive
                ? resolveToken("--color-green-40")
                : resolveToken("--color-orange-40");
            el.style.border = "2px solid rgba(255,255,255,0.9)";
            el.style.boxShadow = "0 1px 2px rgba(0,0,0,0.55)";
            el.style.display = "flex";
            el.style.alignItems = "center";
            el.style.justifyContent = "center";
            el.style.color = "white";
            el.style.fontSize = "9px";
            el.style.fontWeight = "bold";
            el.style.fontFamily = "monospace";
            el.style.pointerEvents = "none";
            el.textContent = String(i + 1);

            missionMarkersRef.current.push(
                new Marker({element: el}).setLngLat([wp.lon, wp.lat]).addTo(map),
            );
        }
    }, [styleReady, mapRef, uploadedWaypoints, vehicle.currentWp, vehicle.vehicleKind]);

    // Only records where the marker is headed; the tick loop below moves it.
    useEffect(() => {
        const map = mapRef.current;
        if (!map || !position) return;

        const lngLat: [number, number] = [position.lon, position.lat];

        if (position.source !== "gps") {
            // Drawing the vehicle at a stand-in would show it where it isn't. The fixes go too,
            // so the next one doesn't glide in from a stale position.
            markerRef.current?.remove();
            previousFixRef.current = null;
            latestFixRef.current = null;
            if (centeredOnRef.current === null) {
                centeredOnRef.current = "standIn";
                map.easeTo({center: lngLat, zoom: FIRST_FIX_ZOOM, duration: 800});
            }
            return;
        }

        previousFixRef.current = latestFixRef.current;
        latestFixRef.current = {lngLat, heading: position.heading, at: performance.now()};

        if (markerRef.current && !markerRef.current.getElement().isConnected) {
            markerRef.current.setLngLat(lngLat).addTo(map);
        }

        if (!markerRef.current) {
            const element = document.createElement("div");
            element.style.width = "28px";
            element.style.height = "28px";
            element.style.filter = "drop-shadow(0 1px 2px rgba(0, 0, 0, 0.6))";
            element.style.color = "var(--color-blue-60)";

            iconRootRef.current = createRoot(element);
            markerRef.current = new Marker({element, rotationAlignment: "map"}).setLngLat(lngLat).addTo(map);
        }

        iconRootRef.current?.render(<VehicleMarkerIcon kind={vehicleKind} roll={roll} pitch={pitch}/>);

        if (centeredOnRef.current !== "fix") {
            // First real fix: fly in, even if not following, since there's nothing else to look
            // at.
            centeredOnRef.current = "fix";
            setFollowingNow(true);
            recenteringRef.current = true;
            map.once("moveend", () => {
                recenteringRef.current = false;
            });
            map.easeTo({center: lngLat, zoom: FIRST_FIX_ZOOM, duration: 800});
        }
    }, [position, vehicleKind]);

    // Interpolates on its own clock because telemetry arrives in bursts.
    useEffect(() => {
        const map = mapRef.current;
        if (!map) return;

        let frame: number;

        const tick = () => {
            const marker = markerRef.current;
            const latest = latestFixRef.current;

            if (marker && latest) {
                const previous = previousFixRef.current;
                let lngLat = latest.lngLat;
                let heading = latest.heading;

                if (previous) {
                    const interval = clamp(latest.at - previous.at, MIN_INTERPOLATE_MS, MAX_INTERPOLATE_MS);
                    const t = clamp((performance.now() - latest.at) / interval, 0, 1);
                    lngLat = lerpLngLat(previous.lngLat, latest.lngLat, t);
                    heading = lerpAngle(previous.heading, latest.heading, t);
                }

                marker.setLngLat(lngLat);
                marker.setRotation(markerRotation(heading, vehicleKindRef.current));

                if (followingRef.current && !recenteringRef.current) {
                    const target = autoZoomTarget(autoZoomModeRef.current, groundspeedRef.current, altitudeRef.current);
                    // MapLibre checks `"zoom" in options`, so an explicit `undefined` counts as
                    // a request.
                    if (target === null) {
                        map.jumpTo({center: lngLat});
                    } else {
                        map.jumpTo({center: lngLat, zoom: lerp(map.getZoom(), target, AUTO_ZOOM_EASE)});
                    }
                }
            }

            frame = requestAnimationFrame(tick);
        };

        frame = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(frame);
    }, [mapRef]);

    const recenter = () => {
        // No marker at a stand-in, so there's nothing to follow.
        if (position?.source === "gps" || position === null) {
            setFollowingNow(true);
        }
        const map = mapRef.current;
        if (map && position) {
            recenteringRef.current = true;
            map.once("moveend", () => {
                recenteringRef.current = false;
            });
            map.easeTo({center: [position.lon, position.lat], duration: 400});
        }
    };

    return (
        <div className="relative h-full w-full">
            <div ref={containerRef} className="h-full w-full"/>
            <button
                type="button"
                onClick={recenter}
                aria-pressed={following}
                title={following ? "Following vehicle" : "Follow vehicle"}
                className={[
                    "absolute bottom-4 right-4 flex h-control-sm w-control-sm items-center justify-center",
                    "border border-border-subtle shadow-overlay",
                    following
                        ? "bg-blue-60 text-text-on-color"
                        : "bg-layer-01 text-text-secondary hover:bg-layer-hover-01 hover:text-text-primary",
                ].join(" ")}
            >
                <AirportLocation size={18}/>
            </button>
        </div>
    );
}
