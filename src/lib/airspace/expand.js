/**
 * Expands the arc-encoded airspace format (see data/nasr/README.md) into GeoJSON polygons.
 *
 * Plain JavaScript because `scripts/build-airspace.mjs` runs this same file under Node to
 * validate its output; two implementations could drift apart silently.
 *
 * A ring is a start position plus primitives that append points after the cursor:
 * ["a", centreLon, centreLat, radiusMetres, startBearing, sweep] arc
 * ["l", lon, lat] straight
 * ["p", lon, lat, lon, lat, …] polyline
 */
import geographiclib from "geographiclib-geodesic";

const geodesic = geographiclib.Geodesic.WGS84;

/** Max chord-to-arc deviation in metres (~R·dθ²/8), so larger circles get more vertices. */
const DEFAULT_SAGITTA_M = 0.5;

/** Bounds on vertices per arc: small arcs still look curved, huge ones stay manageable. */
const MIN_ARC_STEPS = 8;
const MAX_ARC_STEPS = 720;

function arcSteps(radiusMetres, sweepDegrees, sagittaMetres) {
    // dθ = 2·√(2e/R)
    const step = 2 * Math.sqrt((2 * sagittaMetres) / Math.max(radiusMetres, 1));
    const sweep = Math.abs(sweepDegrees) * (Math.PI / 180);
    return Math.min(MAX_ARC_STEPS, Math.max(MIN_ARC_STEPS, Math.ceil(sweep / step)));
}

/**
 * Skips the first point, which the cursor is already on. The last uses the exact end bearing so
 * full circles close.
 */
function appendArc(out, primitive, sagittaMetres) {
    const [, centreLon, centreLat, radius, startBearing, sweep] = primitive;
    const steps = arcSteps(radius, sweep, sagittaMetres);

    for (let i = 1; i <= steps; i++) {
        const bearing = i === steps ? startBearing + sweep : startBearing + (sweep * i) / steps;
        const point = geodesic.Direct(centreLat, centreLon, bearing, radius);
        out.push([point.lon2, point.lat2]);
    }
}

function appendPolyline(out, primitive) {
    for (let i = 1; i < primitive.length; i += 2) {
        out.push([primitive[i], primitive[i + 1]]);
    }
}

export function expandRing(ring, sagittaMetres = DEFAULT_SAGITTA_M) {
    const out = [ring.s];
    for (const primitive of ring.d) {
        switch (primitive[0]) {
            case "a":
                appendArc(out, primitive, sagittaMetres);
                break;
            case "l":
                out.push([primitive[1], primitive[2]]);
                break;
            case "p":
                appendPolyline(out, primitive);
                break;
            default:
                throw new Error(`unknown airspace primitive "${primitive[0]}"`);
        }
    }

    // Guards against sub-millimetre gaps leaving the ring open.
    const last = out[out.length - 1];
    if (last[0] !== ring.s[0] || last[1] !== ring.s[1]) {
        out.push([ring.s[0], ring.s[1]]);
    }
    return out;
}

export function expandFeature(feature, sagittaMetres = DEFAULT_SAGITTA_M) {
    const polygons = feature.g.map((rings) => rings.map((ring) => expandRing(ring, sagittaMetres)));
    return {
        type: "Feature",
        properties: feature.p,
        geometry: feature.m
            ? {type: "MultiPolygon", coordinates: polygons}
            : {type: "Polygon", coordinates: polygons[0]},
    };
}

export function expandCollection(encoded, sagittaMetres = DEFAULT_SAGITTA_M) {
    return {
        type: "FeatureCollection",
        features: encoded.features.map((feature) => expandFeature(feature, sagittaMetres)),
    };
}
