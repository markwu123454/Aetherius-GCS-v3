/**
 * ArduPilot's compass coverage sphere (`AP_GeodesicGrid`): an icosahedron with each of its 20
 * faces split in 4, giving the 80 sections of `MAG_CAL_PROGRESS.completion_mask`.
 *
 * Vertices and triangles are ported from
 * `libraries/AP_Math/tools/geodesic_grid/icosahedron.py`. The 4-way split is the standard
 * scheme, UNVERIFIED against `_subtriangle_index()`, so a section could land in a neighboring
 * quadrant.
 */

export interface Vec3 {
    x: number;
    y: number;
    z: number;
}

export interface CompassCalSection {
    /** Bit index into `MAG_CAL_PROGRESS.completion_mask`. */
    index: number;
    /** Unit vector in body frame. */
    direction: Vec3;
}

function normalize(v: Vec3): Vec3 {
    const len = Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
    return {x: v.x / len, y: v.y / len, z: v.z / len};
}

function midpoint(a: Vec3, b: Vec3): Vec3 {
    return normalize({x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2});
}

function centroid(a: Vec3, b: Vec3, c: Vec3): Vec3 {
    return normalize({x: (a.x + b.x + c.x) / 3, y: (a.y + b.y + c.y) / 3, z: (a.z + b.z + c.z) / 3});
}

const GOLDEN_RATIO = (1 + Math.sqrt(5)) / 2;

// prettier-ignore
const VERTICES: Vec3[] = [
    {x: GOLDEN_RATIO, y: 1, z: 0}, {x: GOLDEN_RATIO, y: -1, z: 0}, {x: -GOLDEN_RATIO, y: 1, z: 0}, {x: -GOLDEN_RATIO, y: -1, z: 0},
    {x: 1, y: 0, z: GOLDEN_RATIO}, {x: -1, y: 0, z: GOLDEN_RATIO}, {x: 1, y: 0, z: -GOLDEN_RATIO}, {x: -1, y: 0, z: -GOLDEN_RATIO},
    {x: 0, y: GOLDEN_RATIO, z: 1}, {x: 0, y: GOLDEN_RATIO, z: -1}, {x: 0, y: -GOLDEN_RATIO, z: 1}, {x: 0, y: -GOLDEN_RATIO, z: -1},
].map(normalize);

/** Index of each vertex's negation, used to build the second 10 triangles from the first. */
const ANTIPODE = [3, 2, 1, 0, 7, 6, 5, 4, 11, 10, 9, 8];

// `icosahedron.py`'s `_first_half`, as indices into `VERTICES`.
const FIRST_HALF_TRIANGLES: [number, number, number][] = [
    [2, 7, 3],
    [7, 3, 11],
    [3, 11, 10],
    [7, 11, 6],
    [11, 10, 1],
    [11, 6, 1],
    [1, 6, 0],
    [6, 0, 9],
    [6, 9, 7],
    [9, 2, 7],
];

const TRIANGLES: [number, number, number][] = [
    ...FIRST_HALF_TRIANGLES,
    ...FIRST_HALF_TRIANGLES.map(
        ([a, b, c]): [number, number, number] => [ANTIPODE[a], ANTIPODE[b], ANTIPODE[c]],
    ),
];

export const COMPASS_CAL_SECTION_COUNT = 80;

export interface CompassCalFace {
    index: number;
    v0: Vec3;
    v1: Vec3;
    v2: Vec3;
}

/** In `completion_mask` bit order. */
export const COMPASS_CAL_SECTIONS: CompassCalSection[] = TRIANGLES.flatMap(([ia, ib, ic], triangleIndex) => {
    const a = VERTICES[ia];
    const b = VERTICES[ib];
    const c = VERTICES[ic];
    const midAB = midpoint(a, b);
    const midBC = midpoint(b, c);
    const midCA = midpoint(c, a);

    // Corner sub-triangles, then the center; the array position is the section index within the
    // triangle.
    const subDirections = [
        centroid(a, midAB, midCA),
        centroid(midAB, b, midBC),
        centroid(midCA, midBC, c),
        centroid(midAB, midBC, midCA),
    ];

    return subDirections.map((direction, j) => ({index: triangleIndex * 4 + j, direction}));
});

/** Same order as `COMPASS_CAL_SECTIONS`. */
export const COMPASS_CAL_FACES: CompassCalFace[] = TRIANGLES.flatMap(([ia, ib, ic], triangleIndex) => {
    const a = VERTICES[ia];
    const b = VERTICES[ib];
    const c = VERTICES[ic];
    const midAB = midpoint(a, b);
    const midBC = midpoint(b, c);
    const midCA = midpoint(c, a);
    return [
        {index: triangleIndex * 4 + 0, v0: a,     v1: midAB, v2: midCA},
        {index: triangleIndex * 4 + 1, v0: midAB, v1: b,     v2: midBC},
        {index: triangleIndex * 4 + 2, v0: midCA, v1: midBC, v2: c    },
        {index: triangleIndex * 4 + 3, v0: midAB, v1: midBC, v2: midCA},
    ];
});

/** Packed as in ArduPilot's `CompassCalibrator::update_completion_mask`. */
export function sectionCovered(mask: number[], section: number): boolean {
    const byte = mask[Math.floor(section / 8)] ?? 0;
    return (byte & (1 << section % 8)) !== 0;
}
