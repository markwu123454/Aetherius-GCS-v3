import {useEffect, useMemo, useRef, useState} from "react";
import {useVehicle} from "@/lib/vehicle/useVehicle.ts";
import {useConnection} from "@/lib/vehicle/useConnection.ts";
import {isLinkIdle} from "@/lib/vehicle/connection.ts";

/** 2 hours at 1 Hz. */
const MAX_POINTS = 7200;
const SAMPLE_MS = 1000;

interface TrackPoint {
    lon: number;
    lat: number;
    armed: boolean;
}

export interface TrackFeature {
    type: "Feature";
    properties: Record<string, never>;
    geometry: {type: "MultiLineString"; coordinates: [number, number][][]};
}

export interface VehicleTrack {
    disarmed: TrackFeature;
    armed: TrackFeature;
}

function emptyFeature(): TrackFeature {
    return {type: "Feature", properties: {}, geometry: {type: "MultiLineString", coordinates: []}};
}

function buildTrack(points: TrackPoint[]): VehicleTrack {
    if (points.length === 0) return {disarmed: emptyFeature(), armed: emptyFeature()};

    const disarmedSegments: [number, number][][] = [];
    const armedSegments: [number, number][][] = [];

    let current: [number, number][] = [];
    let currentArmed = points[0].armed;

    for (const pt of points) {
        if (pt.armed !== currentArmed) {
            if (current.length >= 2) (currentArmed ? armedSegments : disarmedSegments).push(current);
            current = [];
            currentArmed = pt.armed;
        }
        current.push([pt.lon, pt.lat]);
    }
    if (current.length >= 2) (currentArmed ? armedSegments : disarmedSegments).push(current);

    return {
        disarmed: {type: "Feature", properties: {}, geometry: {type: "MultiLineString", coordinates: disarmedSegments}},
        armed:    {type: "Feature", properties: {}, geometry: {type: "MultiLineString", coordinates: armedSegments}},
    };
}

/**
 * This connection's track at 1 Hz, split into disarmed and armed segments. Skips stand-in
 * positions, so no line is drawn from them to the first real fix.
 */
export function useVehicleTrack(): VehicleTrack {
    const vehicle = useVehicle();
    const connection = useConnection();

    const positionRef = useRef(vehicle.position);
    const armedRef = useRef(vehicle.armed);
    useEffect(() => { positionRef.current = vehicle.position; }, [vehicle.position]);
    useEffect(() => { armedRef.current = vehicle.armed; }, [vehicle.armed]);

    const [points, setPoints] = useState<TrackPoint[]>([]);

    const idle = isLinkIdle(connection.status);
    useEffect(() => {
        if (idle) setPoints([]);
    }, [idle]);

    useEffect(() => {
        const id = setInterval(() => {
            const pos = positionRef.current;
            if (!pos) return;
            if (pos.source !== "gps") return;

            setPoints(prev => {
                const next = [...prev, {lon: pos.lon, lat: pos.lat, armed: armedRef.current}];
                return next.length > MAX_POINTS ? next.slice(1) : next;
            });
        }, SAMPLE_MS);
        return () => clearInterval(id);
    }, []);

    return useMemo(() => buildTrack(points), [points]);
}
