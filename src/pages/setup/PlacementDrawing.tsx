import {ReactNode, useEffect, useRef, useState} from "react";
import type {RotationDeg} from "@/lib/params/rotations.ts";

export type MarkerShape = "board" | "puck" | "sensor";

/** Forward, right, down: ArduPilot's body frame. */
type Vec3 = [number, number, number];

/** Pixels, right and down. */
type Vec2 = [number, number];

export interface PlacementMarker {
    key: string;
    /** The section it belongs to. */
    component: string;
    shape: MarkerShape;
    /** A text color class; the drawing uses `currentColor`. */
    color: string;
    /** Metres from the CG. */
    position: Vec3;
    rotation: RotationDeg | null;
}

const COS30 = Math.sqrt(3) / 2;

/** Isometric, seen from behind, above and to the right: forward runs up and to the right. */
function project([f, r, d]: Vec3): Vec2 {
    return [(f + r) * COS30, (r - f) / 2 + d];
}

/** Positive when pointing out of the page. */
function towardViewer([f, r, d]: Vec3): number {
    return r - f - d;
}

const HEIGHT = 480;
const MARGIN = 14;

/** Components are symbols at a fixed size, since their real sizes aren't known. */
const BOARD = {half: 22, halfHeight: 4};
const PUCK = {radius: 13, halfHeight: 4};
const SENSOR = {half: 8};
/** Clears the largest symbol. */
const SYMBOL_REACH = 34;

const CG_RADIUS = 9;
const LANE = 30;
const FORWARD_ARROW = 60;
/** Pixels; anything shorter is drawn beside its component instead. */
const MIN_DIMENSION = 24;
const MAX_PX_PER_M = 3000;
const LEVEL: RotationDeg = {roll: 0, pitch: 0, yaw: 0};

function rotate([x, y, z]: Vec3, {roll, pitch, yaw}: RotationDeg): Vec3 {
    const [r, p, w] = [roll, pitch, yaw].map((deg) => (deg * Math.PI) / 180);
    const [y1, z1] = [y * Math.cos(r) - z * Math.sin(r), y * Math.sin(r) + z * Math.cos(r)];
    const [x2, z2] = [x * Math.cos(p) + z1 * Math.sin(p), -x * Math.sin(p) + z1 * Math.cos(p)];
    return [x2 * Math.cos(w) - y1 * Math.sin(w), x2 * Math.sin(w) + y1 * Math.cos(w), z2];
}

interface Face {
    normal: Vec3;
    points: Vec3[];
}

function boxFaces(half: Vec3): Face[] {
    return [0, 1, 2].flatMap((axis) =>
        [-1, 1].map((side): Face => {
            const [u, v] = [(axis + 1) % 3, (axis + 2) % 3];
            const normal: Vec3 = [0, 0, 0];
            normal[axis] = side;
            const points = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => {
                const p: Vec3 = [0, 0, 0];
                p[axis] = side * half[axis];
                p[u] = a * half[u];
                p[v] = b * half[v];
                return p;
            });
            return {normal, points};
        }),
    );
}

const SOLIDS: Record<MarkerShape, Face[]> = {
    board: boxFaces([BOARD.half, BOARD.half, BOARD.halfHeight]),
    sensor: boxFaces([SENSOR.half, SENSOR.half, SENSOR.half]),
    // Just the ends; the outline supplies the sides.
    puck: [-1, 1].map((side) => ({
        normal: [0, 0, side],
        points: Array.from({length: 48}, (_, i) => (i * Math.PI) / 24).map(
            (a): Vec3 => [PUCK.radius * Math.cos(a), PUCK.radius * Math.sin(a), side * PUCK.halfHeight],
        ),
    })),
};

/** Lies on the board's top face, pointing at its front edge. */
const BOARD_ARROW = [[-16, -2.5], [4, -2.5], [4, -8], [18, 0], [4, 8], [4, 2.5], [-16, 2.5]].map(
    ([x, y]): Vec3 => [x, y, -BOARD.halfHeight],
);

/** Outline of a convex solid's projection. */
function hull(points: Vec2[]): Vec2[] {
    const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const half = (list: Vec2[]) => {
        const out: Vec2[] = [];
        for (const p of list) {
            while (out.length >= 2) {
                const [a, b] = [out[out.length - 2], out[out.length - 1]];
                if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) > 1e-6) break;
                out.pop();
            }
            out.push(p);
        }
        return out.slice(0, -1);
    };
    return [...half(sorted), ...half(sorted.reverse())];
}

function closed(points: Vec2[]): string {
    return `M${points.join("L")}Z`;
}

function ArrowHead({tip, angle, length = 7, halfWidth = 2.5}: {tip: Vec2; angle: number; length?: number; halfWidth?: number}) {
    return (
        <path
            d={`M0 0L${-length} ${-halfWidth}V${halfWidth}Z`}
            transform={`translate(${tip}) rotate(${(angle * 180) / Math.PI})`}
            fill="currentColor"
            stroke="none"
        />
    );
}

/** SolidWorks' center of mass symbol. */
function CgSymbol() {
    const r = CG_RADIUS;
    return (
        <g>
            <circle r={r} className="fill-gray-10"/>
            <path d={`M0 0V${-r}A${r} ${r} 0 0 1 ${r} 0ZM0 0V${r}A${r} ${r} 0 0 1 ${-r} 0Z`} className="fill-gray-100"/>
            <circle r={r} fill="none" strokeWidth={1.5} className="stroke-gray-10"/>
        </g>
    );
}

function SensorPointer({rotation}: {rotation: RotationDeg}) {
    const tail = project(rotate([SENSOR.half, 0, 0], rotation));
    const tip = project(rotate([30, 0, 0], rotation));
    const [dx, dy] = [tip[0] - tail[0], tip[1] - tail[1]];
    if (Math.hypot(dx, dy) > 6) {
        const angle = Math.atan2(dy, dx);
        const neck: Vec2 = [tip[0] - Math.cos(angle) * 5, tip[1] - Math.sin(angle) * 5];
        return (
            <>
                <path d={`M${tail}L${neck}`} strokeWidth={2}/>
                <ArrowHead tip={tip} angle={angle} length={9} halfWidth={4.5}/>
            </>
        );
    }
    // Drafting's end-on arrow: a dot for its point, a cross for its tail.
    return towardViewer(rotate([1, 0, 0], rotation)) > 0 ? (
        <circle r={2.5} fill="currentColor"/>
    ) : (
        <path d="M-4 -4L4 4M-4 4L4 -4"/>
    );
}

function Marker({marker}: {marker: PlacementMarker}) {
    const rotation = marker.rotation ?? LEVEL;
    const place = (points: Vec3[]) => points.map((p) => project(rotate(p, rotation)));
    const faces = SOLIDS[marker.shape];
    const topHidden = towardViewer(rotate([0, 0, -1], rotation)) < 0;

    return (
        <g className={marker.color} fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinejoin="round">
            <path d={closed(hull(faces.flatMap((face) => place(face.points))))} fill="currentColor" fillOpacity={0.15}/>
            {faces
                .filter((face) => towardViewer(rotate(face.normal, rotation)) > 1e-6)
                .map((face) => (
                    <path key={face.normal.join()} d={closed(place(face.points))}/>
                ))}
            {marker.rotation && marker.shape === "board" && (
                <path
                    d={closed(place(BOARD_ARROW))}
                    fill={topHidden ? "none" : "currentColor"}
                    strokeWidth={1}
                    strokeDasharray={topHidden ? "3 2" : undefined}
                />
            )}
            {marker.rotation && marker.shape === "sensor" && <SensorPointer rotation={rotation}/>}
        </g>
    );
}

interface Dimension {
    key: string;
    /** Pixels along the body axes, from the CG. */
    from: Vec3;
    to: Vec3;
    /** Lines from what's measured out to the dimension. */
    extensions: [Vec3, Vec3][];
    text: string;
    components: string[];
}

function centimetres(metres: number): string {
    return String(Number((Math.abs(metres) * 100).toFixed(1)));
}

/** How far a symbol reaches from its center along a body axis. */
function symbolExtent(marker: PlacementMarker, axis: 0 | 1): number {
    const rotation = marker.rotation ?? LEVEL;
    return Math.max(...SOLIDS[marker.shape].flatMap((face) => face.points.map((p) => Math.abs(rotate(p, rotation)[axis]))));
}

/**
 * Forward and right offsets, in the level plane through the CG. Each runs from the other axis
 * straight to its component, and moves aside only where it would lie on an axis, get lost under
 * the component's symbol, or overlap another.
 */
function planeDimensions(markers: PlacementMarker[], axis: 0 | 1, scale: number): Dimension[] {
    const other = axis === 0 ? 1 : 0;
    const point = (along: number, across: number): Vec3 => (axis === 0 ? [along, across, 0] : [across, along, 0]);
    const millimetres = (metres: number) => Math.round(metres * 1000);

    const groups = new Map<string, PlacementMarker[]>();
    for (const marker of markers) {
        const along = millimetres(marker.position[axis]);
        if (along === 0) continue;
        const key = `${axis}:${along}:${millimetres(marker.position[other])}`;
        groups.set(key, [...(groups.get(key) ?? []), marker]);
    }

    const placed: {at: number; lo: number; hi: number}[] = [];
    return [...groups]
        .sort(([, [a]], [, [b]]) => Math.abs(a.position[axis]) - Math.abs(b.position[axis]))
        .map(([key, members]): Dimension => {
            const along = members[0].position[axis] * scale;
            const across = members[0].position[other] * scale;
            const sign = Math.sign(along);
            const onAxis = millimetres(members[0].position[other]) === 0;
            const outward = onAxis || across < 0 ? -1 : 1;

            // A symbol level with the CG sits on the line's end, so the line stops at its edge.
            const covering = members.filter((m) => Math.abs(m.position[2] * scale) < 12);
            const clearance = Math.max(0, ...covering.map((m) => symbolExtent(m, axis) + 2));
            const tooShort = clearance > 0 && Math.abs(along) - clearance < MIN_DIMENSION;

            let at = onAxis || tooShort ? across + outward * SYMBOL_REACH : across;
            // Short dimensions have their text past the end.
            const end = along + sign * (Math.abs(along) < 60 ? 36 : 0);
            const [lo, hi] = [Math.min(0, end), Math.max(0, end)];
            while (placed.some((o) => Math.abs(o.at - at) < LANE - 4 && o.lo < hi && lo < o.hi)) {
                at += outward * LANE;
            }
            placed.push({at, lo, hi});

            const aside = at !== across;
            const past = at + outward * 4;
            return {
                key,
                from: point(0, at),
                to: point(aside ? along : along - sign * clearance, at),
                extensions: aside
                    ? [
                        [point(0, across), point(0, past)],
                        [point(along, across), point(along, past)],
                    ]
                    : [],
                text: centimetres(members[0].position[axis]),
                components: members.map((m) => m.component),
            };
        });
}

/** Beside each component, from the level plane through the CG. */
function heightDimensions(markers: PlacementMarker[], scale: number): Dimension[] {
    return markers
        .filter((m) => Math.round(m.position[2] * 1000) !== 0)
        .map((m) => {
            const [f, r, d] = m.position.map((v) => v * scale);
            const at = r + SYMBOL_REACH;
            return {
                key: `2:${m.key}`,
                from: [f, at, 0],
                to: [f, at, d],
                extensions: [
                    [[f, r, 0], [f, at + 4, 0]],
                    [[f, r, d], [f, at + 4, d]],
                ],
                text: centimetres(m.position[2]),
                components: [m.component],
            };
        });
}

interface Label {
    center: Vec2;
    width: number;
}

const LABEL_HEIGHT = 14;

/** Tried in order, as fractions of the dimension's length. */
const LABEL_SPOTS = [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8];
/** Half the size of the area around a symbol's center that labels avoid. */
const SYMBOL_KEEP_OUT = 14;

/**
 * In the line when it fits, sliding along it to stay clear of symbols and other labels;
 * otherwise just past its far end.
 */
function placeLabels(dimensions: Dimension[], symbols: Vec2[]): Map<string, Label> {
    const labels = new Map<string, Label>();
    const isClear = ([x, y]: Vec2, width: number) =>
        symbols.every(([sx, sy]) => Math.abs(sx - x) >= width / 2 + SYMBOL_KEEP_OUT || Math.abs(sy - y) >= LABEL_HEIGHT / 2 + SYMBOL_KEEP_OUT) &&
        [...labels.values()].every(
            (l) => Math.abs(l.center[0] - x) >= (l.width + width) / 2 || Math.abs(l.center[1] - y) >= LABEL_HEIGHT,
        );

    const measured = dimensions.map((dimension) => {
        const [a, b] = [project(dimension.from), project(dimension.to)];
        const span = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const [ux, uy] = [(b[0] - a[0]) / span, (b[1] - a[1]) / span];
        const width = dimension.text.length * 6.5 + 6;
        // How far the text box reaches along the line from its center.
        const reach = Math.min(width / 2 / Math.max(Math.abs(ux), 1e-6), LABEL_HEIGHT / 2 / Math.max(Math.abs(uy), 1e-6));
        const at = (along: number): Vec2 => [a[0] + ux * along, a[1] + uy * along];
        return {key: dimension.key, span, width, reach, at};
    });
    // Shortest first, since longer ones have more room to move.
    for (const {key, span, width, reach, at} of measured.sort((a, b) => a.span - b.span)) {
        const spots =
            span >= 2 * reach + 20
                ? LABEL_SPOTS.map((t) => t * span).filter((along) => Math.min(along, span - along) >= reach + 10 - 1e-6)
                : [span + reach + 4];
        const centers = spots.map(at);
        labels.set(key, {center: centers.find((c) => isClear(c, width)) ?? centers[0], width});
    }
    return labels;
}

function DimensionLine({dimension, label: {center, width}}: {dimension: Dimension; label: Label}) {
    const [a, b] = [project(dimension.from), project(dimension.to)];
    const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
    return (
        <g>
            <path d={`M${a}L${b}`} fill="none" stroke="currentColor"/>
            {Math.hypot(b[0] - a[0], b[1] - a[1]) >= 16 ? (
                <>
                    <ArrowHead tip={b} angle={angle}/>
                    <ArrowHead tip={a} angle={angle + Math.PI}/>
                </>
            ) : (
                // No room for arrowheads.
                [a, b].map((end, i) => <circle key={i} cx={end[0]} cy={end[1]} r={1.75} fill="currentColor"/>)
            )}
            <rect x={center[0] - width / 2} y={center[1] - LABEL_HEIGHT / 2} width={width} height={LABEL_HEIGHT} className="fill-layer-01"/>
            <text
                x={center[0]}
                y={center[1]}
                textAnchor="middle"
                dominantBaseline="central"
                fill="currentColor"
                className="font-mono text-micro tracking-normal"
            >
                {dimension.text}
            </text>
        </g>
    );
}

interface Layout {
    dimensions: Dimension[];
    labels: Map<string, Label>;
    /** Ends of the center lines; the forward one carries the arrow. */
    axes: [Vec3, Vec3][];
    min: Vec2;
    max: Vec2;
}

function layoutAt(markers: PlacementMarker[], scale: number): Layout {
    const dimensions = [...planeDimensions(markers, 0, scale), ...planeDimensions(markers, 1, scale), ...heightDimensions(markers, scale)];
    const symbols = markers.map((m) => project(m.position.map((v) => v * scale) as Vec3));
    const labels = placeLabels(dimensions, [[0, 0], ...symbols]);
    const reach = (axis: number, pick: (...values: number[]) => number, pad: number) =>
        pick(0, ...markers.map((m) => m.position[axis] * scale), ...dimensions.filter((d) => !d.key.startsWith("2:")).map((d) => d.to[axis])) + pad;
    const axes: [Vec3, Vec3][] = [
        [[reach(0, Math.min, -12), 0, 0], [reach(0, Math.max, FORWARD_ARROW), 0, 0]],
        [[0, reach(1, Math.min, -12), 0], [0, reach(1, Math.max, SYMBOL_REACH), 0]],
        [[0, 0, -SYMBOL_REACH], [0, 0, SYMBOL_REACH]],
    ];

    const boxes: [Vec2, number, number][] = [
        ...axes.flat().map((p): [Vec2, number, number] => [project(p), 4, 4]),
        // The "Forward" label.
        [project(axes[0][1]), 46, 20],
        ...symbols.map((p): [Vec2, number, number] => [p, SYMBOL_REACH, SYMBOL_REACH]),
        ...dimensions.flatMap((d): [Vec2, number, number][] => {
            const {center, width} = labels.get(d.key)!;
            return [[center, width / 2, LABEL_HEIGHT / 2], [project(d.from), 4, 4], [project(d.to), 4, 4]];
        }),
    ];
    return {
        dimensions,
        labels,
        axes,
        min: [Math.min(...boxes.map(([p, w]) => p[0] - w)), Math.min(...boxes.map(([p, , h]) => p[1] - h))],
        max: [Math.max(...boxes.map(([p, w]) => p[0] + w)), Math.max(...boxes.map(([p, , h]) => p[1] + h))],
    };
}

/** Searched for, since symbols, lanes and text keep their size while the offsets scale. */
function fitScale(markers: PlacementMarker[], width: number): number {
    let [lo, hi] = [0, MAX_PX_PER_M];
    for (let i = 0; i < 24; i++) {
        const mid = (lo + hi) / 2;
        const {min, max} = layoutAt(markers, mid);
        if (max[0] - min[0] <= width - 2 * MARGIN && max[1] - min[1] <= HEIGHT - 2 * MARGIN) lo = mid;
        else hi = mid;
    }
    // Never zero, which would leave the dimensions without a direction.
    return Math.max(lo, 1);
}

interface PlacementDrawingProps {
    markers: PlacementMarker[];
    /** The component to pick out, fading the rest. */
    active: string | null;
    onActive: (component: string | null) => void;
}

/** Offsets are to scale. */
export default function PlacementDrawing({markers, active, onActive}: PlacementDrawingProps) {
    const ref = useRef<HTMLDivElement>(null);
    const [width, setWidth] = useState(0);

    useEffect(() => {
        const el = ref.current;
        if (!el) return;
        const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
        observer.observe(el);
        return () => observer.disconnect();
    }, []);

    const faded = (components: string[]) => (active !== null && !components.includes(active) ? "opacity-30" : "");

    let drawing: ReactNode = null;
    if (width > 0) {
        const scale = fitScale(markers, width);
        const {dimensions, labels, axes, min, max} = layoutAt(markers, scale);
        const at = (m: PlacementMarker) => m.position.map((v) => v * scale) as Vec3;
        const line = ([a, b]: [Vec3, Vec3]) => `M${project(a)}L${project(b)}`;
        const nose = project(axes[0][1]);
        const origin: Vec2 = [(width - min[0] - max[0]) / 2, (HEIGHT - min[1] - max[1]) / 2];
        const backToFront = [...markers].sort((a, b) => towardViewer(a.position) - towardViewer(b.position));

        drawing = (
            <svg width={width} height={HEIGHT} viewBox={`0 0 ${width} ${HEIGHT}`} role="img" aria-label="Component placement" className="block">
                <g transform={`translate(${origin})`}>
                    <g className="stroke-border-strong" strokeDasharray="10 3 2 3">
                        {axes.map((axis, i) => <path key={i} d={line(axis)}/>)}
                    </g>
                    <g className="text-text-primary">
                        <ArrowHead tip={nose} angle={-Math.PI / 6} length={14} halfWidth={5}/>
                        <text x={nose[0]} y={nose[1] - 12} textAnchor="middle" fill="currentColor" className="text-micro">Forward</text>
                    </g>

                    <g className="stroke-border-subtle">
                        {dimensions.map((d) => (
                            <path key={d.key} d={d.extensions.map(line).join("")} className={faded(d.components)}/>
                        ))}
                    </g>
                    {/* Drops each component onto the plane its other offsets are measured in. */}
                    <g className="stroke-border-strong" strokeDasharray="3 3">
                        {markers.map((m) => {
                            const [f, r, d] = at(m);
                            return <path key={m.key} d={line([[f, r, 0], [f, r, d]])} className={faded([m.component])}/>;
                        })}
                    </g>

                    {backToFront.map((marker) => (
                        <g
                            key={marker.key}
                            transform={`translate(${project(at(marker))})`}
                            className={faded([marker.component])}
                            onMouseEnter={() => onActive(marker.component)}
                            onMouseLeave={() => onActive(null)}
                        >
                            <Marker marker={marker}/>
                        </g>
                    ))}

                    {/* Over the components, since a board is often mounted right on it. */}
                    <g className="pointer-events-none">
                        <CgSymbol/>
                    </g>

                    <g className="text-text-secondary">
                        {dimensions.map((d) => (
                            <g key={d.key} className={faded(d.components)}>
                                <DimensionLine dimension={d} label={labels.get(d.key)!}/>
                            </g>
                        ))}
                    </g>
                </g>
            </svg>
        );
    }

    return (
        <div className="relative border border-border-subtle bg-layer-01">
            <span className="absolute right-3 top-2 text-label text-text-helper">cm</span>
            <div ref={ref} className="min-w-0 overflow-hidden" style={{minHeight: HEIGHT}}>
                {drawing}
            </div>
        </div>
    );
}
