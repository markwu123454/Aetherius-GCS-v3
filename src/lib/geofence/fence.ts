export interface FenceVertex {
    id: number;
    lat: number;
    lon: number;
}

export interface FencePolygon {
    id: number;
    vertices: FenceVertex[];
}

/**
 * The radius is always the center-to-edge distance, never stored, so the edge marker can sit at
 * any bearing. Either is `null` until placed, and an incomplete circle can't be uploaded.
 */
export interface FenceCircle {
    id: number;
    center: {lat: number; lon: number} | null;
    edge: {lat: number; lon: number} | null;
}

export interface DownloadedFence {
    polygons: {vertices: {lat: number; lon: number}[]}[];
    circles: {center: {lat: number; lon: number}; radiusM: number}[];
}

const EARTH_RADIUS_M = 6371000;

function toRad(deg: number): number {
    return (deg * Math.PI) / 180;
}

function toDeg(rad: number): number {
    return (rad * 180) / Math.PI;
}

export function distanceMeters(
    a: {lat: number; lon: number},
    b: {lat: number; lon: number},
): number {
    const dLat = toRad(b.lat - a.lat);
    const dLon = toRad(b.lon - a.lon);
    const lat1 = toRad(a.lat);
    const lat2 = toRad(b.lat);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
    return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(Math.min(1, h)));
}

export function destinationPoint(
    origin: {lat: number; lon: number},
    bearingDeg: number,
    distanceM: number,
): {lat: number; lon: number} {
    const angularDistance = distanceM / EARTH_RADIUS_M;
    const bearing = toRad(bearingDeg);
    const lat1 = toRad(origin.lat);
    const lon1 = toRad(origin.lon);

    const lat2 = Math.asin(
        Math.sin(lat1) * Math.cos(angularDistance) +
            Math.cos(lat1) * Math.sin(angularDistance) * Math.cos(bearing),
    );
    const lon2 =
        lon1 +
        Math.atan2(
            Math.sin(bearing) * Math.sin(angularDistance) * Math.cos(lat1),
            Math.cos(angularDistance) - Math.sin(lat1) * Math.sin(lat2),
        );

    return {lat: toDeg(lat2), lon: toDeg(lon2)};
}

/** [lon, lat] pairs, closed (first === last). */
export function circleRingCoords(
    center: {lat: number; lon: number},
    radiusM: number,
    steps = 64,
): [number, number][] {
    const coords: [number, number][] = [];
    for (let i = 0; i <= steps; i++) {
        const pt = destinationPoint(center, (360 * i) / steps, radiusM);
        coords.push([pt.lon, pt.lat]);
    }
    return coords;
}
