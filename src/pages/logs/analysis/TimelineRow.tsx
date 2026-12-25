import {useEffect, useRef} from "react";
import {useSortable} from "@dnd-kit/sortable";
import {CSS} from "@dnd-kit/utilities";
import {Draggable, TrashCan, View, ViewOff} from "@carbon/icons-react";
import {AnalysisRow} from "@/lib/logs/useLogAnalysis.ts";
import {SeriesResponse} from "@/lib/logs/analysis.ts";
import Splitter from "@/components/Splitter.tsx";
import {cssVar, drawLine, drawPlayhead, drawState, prepareCanvas, rowColorToken} from "./draw.ts";

/**
 * Last sample at or before `timeUs`, not interpolated: only logged values are shown.
 * `undefined` outside the recorded range.
 */
function valueAt(times: number[], values: number[], timeUs: number): number | undefined {
    if (times.length === 0 || timeUs < times[0] || timeUs > times[times.length - 1]) {
        return undefined;
    }
    let lo = 0;
    let hi = times.length - 1;
    while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (times[mid] <= timeUs) lo = mid;
        else hi = mid - 1;
    }
    return values[lo];
}

interface TimelineRowProps {
    row: AnalysisRow;
    /** For the whole message type, which several rows can share. */
    series: SeriesResponse | undefined;
    colorIndex: number;
    startUs: number;
    endUs: number;
    playheadUs: number;
    onToggle: () => void;
    onRemove: () => void;
    onResize: (deltaPx: number) => void;
}

/** Draggable by its handle only. */
export default function TimelineRow({row, series, colorIndex, startUs, endUs, playheadUs, onToggle, onRemove, onResize}: TimelineRowProps) {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const times = series?.timeUs ?? [];
    const values = series?.series[row.field];

    const {attributes, listeners, setNodeRef, transform, transition, isDragging} = useSortable({id: row.id});
    const sortableStyle = {
        transform: CSS.Translate.toString(transform),
        transition,
        // `zIndex` needs a positioned element.
        position: isDragging ? ("relative" as const) : undefined,
        zIndex: isDragging ? 1 : undefined,
    };

    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas || !row.visible) {
            return;
        }
        const ctx = prepareCanvas(canvas);
        if (!ctx) {
            return;
        }
        const width = canvas.clientWidth;
        const height = canvas.clientHeight;
        const scale = {startUs, endUs, width};

        if (values && times.length > 0) {
            const neutral = cssVar(canvas, "--color-gray-60", "#6f6f6f");
            if (row.kind === "boolean") {
                const trueColor = cssVar(canvas, "--color-state-ok", "#42be65");
                const falseColor = cssVar(canvas, "--color-state-danger", "#fa4d56");
                drawState(ctx, scale, height, times, values, (v) => (v !== 0 ? trueColor : falseColor), neutral);
            } else if (row.kind === "state") {
                const okColor = cssVar(canvas, "--color-state-ok", "#42be65");
                drawState(ctx, scale, height, times, values, () => okColor, neutral);
            } else {
                const color = cssVar(canvas, rowColorToken(colorIndex), "#4589ff");
                drawLine(ctx, scale, height, times, values, color, neutral);
            }
        }

        drawPlayhead(ctx, scale, height, playheadUs, cssVar(canvas, "--color-border-strong", "#6f6f6f"));
        // `row.height` isn't read here, but the canvas must redraw when it changes.
    }, [row.kind, row.visible, row.height, times, values, colorIndex, startUs, endUs, playheadUs]);

    if (!row.visible) {
        return (
            <div ref={setNodeRef} style={sortableStyle} className="flex items-center gap-2 border-b border-border-subtle bg-background px-2 py-1">
                <button
                    type="button"
                    {...attributes}
                    {...listeners}
                    className="cursor-grab text-text-secondary hover:text-text-primary active:cursor-grabbing"
                    aria-label="Drag to reorder"
                >
                    <Draggable size={14}/>
                </button>
                <button type="button" onClick={onToggle} className="text-text-secondary hover:text-text-primary" aria-label="Show row" title="Show row">
                    <ViewOff size={14}/>
                </button>
                <span className="truncate text-micro text-text-helper">{row.label}</span>
                <button
                    type="button"
                    onClick={onRemove}
                    className="ml-auto text-text-secondary hover:text-state-danger"
                    aria-label="Remove row"
                    title="Remove row"
                >
                    <TrashCan size={14}/>
                </button>
            </div>
        );
    }

    const readout = values ? valueAt(times, values, playheadUs) : undefined;
    const readoutText =
        readout === undefined ? "—" : row.kind === "boolean" ? (readout !== 0 ? "True" : "False") : readout.toFixed(2);
    const readoutClass =
        row.kind === "boolean" && readout !== undefined ? (readout !== 0 ? "text-state-ok" : "text-state-danger") : "text-text-helper";

    return (
        <div ref={setNodeRef} style={sortableStyle} className="flex flex-col bg-background">
            {/* No `border-b`: the `Splitter` below already draws the line. */}
            <div className="flex" style={{height: row.height}}>
                <div className="flex w-40 shrink-0 items-stretch gap-1 border-r border-border-subtle px-1 py-1">
                    <button
                        type="button"
                        {...attributes}
                        {...listeners}
                        className="flex shrink-0 cursor-grab items-center text-text-secondary hover:text-text-primary active:cursor-grabbing"
                        aria-label="Drag to reorder"
                    >
                        <Draggable size={14}/>
                    </button>
                    <div className="flex min-w-0 flex-1 flex-col justify-center gap-0.5">
                        <span className="truncate text-label text-text-primary" title={row.label}>
                            {row.label}
                        </span>
                        <span className={`text-micro ${readoutClass}`}>{readoutText}</span>
                    </div>
                </div>
                <canvas ref={canvasRef} className="min-w-0 flex-1"/>
                <div className="flex w-8 shrink-0 flex-col items-center justify-center gap-1 border-l border-border-subtle">
                    <button type="button" onClick={onToggle} className="text-text-secondary hover:text-text-primary" aria-label="Hide row" title="Hide row">
                        <View size={14}/>
                    </button>
                    <button
                        type="button"
                        onClick={onRemove}
                        className="text-text-secondary hover:text-state-danger"
                        aria-label="Remove row"
                        title="Remove row"
                    >
                        <TrashCan size={14}/>
                    </button>
                </div>
            </div>
            <Splitter orientation="horizontal" onResize={onResize}/>
        </div>
    );
}
