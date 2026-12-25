import {useEffect, useRef} from "react";
import {GeoJSONSource, LngLatLike, MapMouseEvent, Marker} from "maplibre-gl";
import {useBaseMap} from "@/lib/map/useBaseMap.ts";
import {resolveToken} from "@/lib/airspace/airspace.ts";
import {useVehicle} from "@/lib/vehicle/useVehicle.ts";
import type {MissionApi} from "@/lib/mission/useMission.ts";

const ROUTE_SOURCE_ID = "mission-route";
const ROUTE_LAYER_ID = "mission-route-line";
const VEHICLE_ZOOM = 15;

interface MissionMapProps {
    mission: MissionApi;
}

/** Separate from the docked `MapView`, so editing doesn't fight its follow camera. */
export default function MissionMap({mission}: MissionMapProps) {
    const {containerRef, mapRef, styleReady} = useBaseMap();
    const markersRef = useRef<Map<number, Marker>>(new Map());
    const vehicleMarkerRef = useRef<Marker | null>(null);
    const centeredOnRef = useRef<"standIn" | "fix" | null>(null);
    const vehicle = useVehicle();

    // Marker handlers are registered once, so they read the current mission through a ref.
    const missionRef = useRef(mission);
    useEffect(() => {
        missionRef.current = mission;
    }, [mission]);

    // Marker clicks don't reach this, since markers are DOM overlays outside the canvas.
    useEffect(() => {
        const map = mapRef.current;
        if (!map) return;

        const onClick = (event: MapMouseEvent) => {
            missionRef.current.addWaypoint(event.lngLat.lat, event.lngLat.lng);
        };
        map.on("click", onClick);
        return () => {
            map.off("click", onClick);
        };
    }, [mapRef]);

    useEffect(() => {
        const map = mapRef.current;
        if (!map || !styleReady) return;

        if (!map.getSource(ROUTE_SOURCE_ID)) {
            map.addSource(ROUTE_SOURCE_ID, {
                type: "geojson",
                data: {type: "Feature", properties: {}, geometry: {type: "LineString", coordinates: []}},
            });
            map.addLayer({
                id: ROUTE_LAYER_ID,
                type: "line",
                source: ROUTE_SOURCE_ID,
                paint: {"line-color": resolveToken("--color-blue-60"), "line-width": 2},
            });
        }
    }, [styleReady]);

    useEffect(() => {
        const map = mapRef.current;
        if (!map || !styleReady) return;

        const source = map.getSource(ROUTE_SOURCE_ID) as GeoJSONSource | undefined;
        source?.setData({
            type: "Feature",
            properties: {},
            geometry: {
                type: "LineString",
                coordinates: mission.waypoints.map((waypoint) => [waypoint.lon, waypoint.lat]),
            },
        });
    }, [mapRef, styleReady, mission.waypoints]);

    // The list is short enough for a full pass each time.
    useEffect(() => {
        const map = mapRef.current;
        if (!map || !styleReady) return;

        const markers = markersRef.current;
        const seen = new Set<number>();

        for (const waypoint of mission.waypoints) {
            seen.add(waypoint.id);
            const lngLat: LngLatLike = [waypoint.lon, waypoint.lat];
            const existing = markers.get(waypoint.id);

            if (existing) {
                existing.setLngLat(lngLat);
                continue;
            }

            const element = document.createElement("div");
            element.style.width = "18px";
            element.style.height = "18px";
            element.style.borderRadius = "50%";
            element.style.background = resolveToken("--color-blue-60");
            element.style.border = "2px solid white";
            element.style.boxShadow = "0 1px 2px rgba(0, 0, 0, 0.6)";
            element.style.cursor = "pointer";

            const marker = new Marker({element, draggable: true}).setLngLat(lngLat).addTo(map);
            const id = waypoint.id;

            marker.on("dragend", () => {
                const at = marker.getLngLat();
                missionRef.current.moveWaypoint(id, at.lat, at.lng);
            });
            element.addEventListener("click", (event) => {
                event.stopPropagation();
                missionRef.current.removeWaypoint(id);
            });

            markers.set(id, marker);
        }

        for (const [id, marker] of markers) {
            if (!seen.has(id)) {
                marker.remove();
                markers.delete(id);
            }
        }
    }, [mapRef, styleReady, mission.waypoints]);

    // A stand-in position (the vehicle reporting 0,0) places the camera but gets no dot. The
    // camera flies in once, and again on the first real fix after a stand-in.
    useEffect(() => {
        const map = mapRef.current;
        if (!map || !styleReady || !vehicle.position) return;

        const lngLat: LngLatLike = [vehicle.position.lon, vehicle.position.lat];
        const isFix = vehicle.position.source === "gps";

        if (!isFix) {
            vehicleMarkerRef.current?.remove();
            vehicleMarkerRef.current = null;
        } else if (!vehicleMarkerRef.current) {
            const el = document.createElement("div");
            el.style.width = "14px";
            el.style.height = "14px";
            el.style.borderRadius = "50%";
            el.style.background = resolveToken("--color-green-40");
            el.style.border = "2px solid rgba(255,255,255,0.85)";
            el.style.boxShadow = "0 1px 3px rgba(0,0,0,0.55)";
            el.style.pointerEvents = "none";
            vehicleMarkerRef.current = new Marker({element: el}).setLngLat(lngLat).addTo(map);
        } else {
            vehicleMarkerRef.current.setLngLat(lngLat);
        }

        if (centeredOnRef.current === null || (centeredOnRef.current === "standIn" && isFix)) {
            centeredOnRef.current = isFix ? "fix" : "standIn";
            map.easeTo({center: lngLat, zoom: VEHICLE_ZOOM, duration: 800});
        }
    }, [mapRef, styleReady, vehicle.position]);

    // `useBaseMap` tears down the map but doesn't know about these.
    useEffect(() => {
        return () => {
            for (const marker of markersRef.current.values()) {
                marker.remove();
            }
            markersRef.current.clear();
            vehicleMarkerRef.current?.remove();
            vehicleMarkerRef.current = null;
        };
    }, []);

    return <div ref={containerRef} className="h-full w-full"/>;
}
