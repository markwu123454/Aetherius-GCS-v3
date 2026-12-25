import {PointerEvent as ReactPointerEvent, useRef, useState, WheelEvent as ReactWheelEvent} from "react";
import {closestCenter, DndContext, DragEndEvent, PointerSensor, useSensor, useSensors} from "@dnd-kit/core";
import {SortableContext, verticalListSortingStrategy} from "@dnd-kit/sortable";
import {Add} from "@carbon/icons-react";
import {useLogAnalysis} from "@/lib/logs/useLogAnalysis.ts";
import TimelineRow from "./analysis/TimelineRow.tsx";
import ConsoleRow from "./analysis/ConsoleRow.tsx";
import OverviewBar from "./analysis/OverviewBar.tsx";
import AddRowDrawer from "./analysis/AddRowDrawer.tsx";
import {ROW_BUTTON_COL_WIDTH_PX, ROW_LABEL_WIDTH_PX} from "./analysis/draw.ts";

interface LogAnalysisPageProps {
    /** Set by the Logs page's Analyze button. */
    path: string | null;
}

const ZOOM_STEP = 1.15;
/** Less movement than this is a click-to-seek, not a pan. */
const DRAG_THRESHOLD_PX = 3;

/**
 * Rows share one time axis, controlled as in Chrome DevTools' Performance panel: wheel scrolls
 * the rows, Ctrl/Cmd+wheel or pinch zooms, Shift+wheel or a horizontal swipe pans, and
 * Alt+wheel scales row heights. Click seeks; drag pans.
 */
export default function LogAnalysisPage({path}: LogAnalysisPageProps) {
    const analysis = useLogAnalysis(path);
    const [drawerOpen, setDrawerOpen] = useState(false);
    const dragRef = useRef<{lastX: number; moved: boolean} | null>(null);
    // So a plain click on the drag handle doesn't start a reorder.
    const sensors = useSensors(useSensor(PointerSensor, {activationConstraint: {distance: 4}}));

    if (!path) {
        return (
            <div className="flex h-full w-full items-center justify-center text-label text-text-helper">
                No log selected — open one from the Logs page.
            </div>
        );
    }

    if (analysis.opening) {
        return <div className="flex h-full w-full items-center justify-center text-label text-text-helper">Parsing log…</div>;
    }

    if (analysis.openError) {
        return <div className="flex h-full w-full items-center justify-center text-label text-state-danger">{analysis.openError}</div>;
    }

    if (!analysis.summary || !analysis.visibleRange) {
        return null;
    }

    const {summary, visibleRange, rows, seriesByType, playheadUs} = analysis;
    const span = visibleRange.endUs - visibleRange.startUs;

    /** 0–1 across the row's canvas, excluding the label and button columns. */
    function canvasFraction(clientX: number, rect: DOMRect): number {
        const usable = Math.max(1, rect.width - ROW_LABEL_WIDTH_PX - ROW_BUTTON_COL_WIDTH_PX);
        return Math.min(1, Math.max(0, (clientX - rect.left - ROW_LABEL_WIDTH_PX) / usable));
    }

    function handleWheel(e: ReactWheelEvent<HTMLDivElement>) {
        if (!analysis.visibleRange) return;
        const rect = e.currentTarget.getBoundingClientRect();
        const usable = Math.max(1, rect.width - ROW_LABEL_WIDTH_PX - ROW_BUTTON_COL_WIDTH_PX);

        if (e.altKey) {
            e.preventDefault();
            analysis.resizeAllRows(e.deltaY > 0 ? 1 / ZOOM_STEP : ZOOM_STEP);
            return;
        }

        // Browsers report trackpad pinch as a wheel event with ctrlKey set.
        if (e.ctrlKey || e.metaKey) {
            e.preventDefault();
            const fraction = canvasFraction(e.clientX, rect);
            const centerUs = analysis.visibleRange.startUs + fraction * (analysis.visibleRange.endUs - analysis.visibleRange.startUs);
            analysis.zoom(e.deltaY > 0 ? ZOOM_STEP : 1 / ZOOM_STEP, centerUs);
            return;
        }

        // Some platforms turn Shift+wheel into deltaX; use deltaY on those that don't.
        if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
            e.preventDefault();
            const delta = e.deltaX !== 0 ? e.deltaX : e.deltaY;
            const currentSpan = analysis.visibleRange.endUs - analysis.visibleRange.startUs;
            analysis.pan((delta / usable) * currentSpan);
            return;
        }

        // Plain wheel: let the browser scroll the row list.
    }

    function handlePointerDown(e: ReactPointerEvent<HTMLDivElement>) {
        // Capturing the pointer here would steal it from the row's buttons and `Splitter`.
        if ((e.target as HTMLElement).closest('button, [role="separator"]')) {
            return;
        }
        dragRef.current = {lastX: e.clientX, moved: false};
        e.currentTarget.setPointerCapture(e.pointerId);
    }

    function handlePointerMove(e: ReactPointerEvent<HTMLDivElement>) {
        const drag = dragRef.current;
        if (!drag || !analysis.visibleRange) return;
        const dx = e.clientX - drag.lastX;
        if (dx === 0) return;
        if (Math.abs(dx) > DRAG_THRESHOLD_PX) drag.moved = true;
        const rect = e.currentTarget.getBoundingClientRect();
        const usable = Math.max(1, rect.width - ROW_LABEL_WIDTH_PX - ROW_BUTTON_COL_WIDTH_PX);
        const currentSpan = analysis.visibleRange.endUs - analysis.visibleRange.startUs;
        analysis.pan((-dx / usable) * currentSpan);
        drag.lastX = e.clientX;
    }

    function handlePointerUp(e: ReactPointerEvent<HTMLDivElement>) {
        const drag = dragRef.current;
        dragRef.current = null;
        if (!drag || drag.moved || !analysis.visibleRange) return;
        const rect = e.currentTarget.getBoundingClientRect();
        const fraction = canvasFraction(e.clientX, rect);
        analysis.setPlayheadUs(analysis.visibleRange.startUs + fraction * (analysis.visibleRange.endUs - analysis.visibleRange.startUs));
    }

    const addedIds = new Set(rows.map((r) => r.id));

    function handleDragEnd(event: DragEndEvent) {
        const overId = event.over?.id;
        if (overId && overId !== event.active.id) {
            analysis.reorderRows(String(event.active.id), String(overId));
        }
    }

    return (
        <div className="relative flex h-full w-full flex-col">
            <div className="flex items-center justify-between border-b border-border-subtle px-6 py-3">
                <div className="min-w-0">
                    <h2 className="text-heading text-text-primary">Log Analysis</h2>
                    <p className="truncate text-body text-text-secondary" title={path}>
                        {path}
                    </p>
                </div>
                <button
                    type="button"
                    onClick={() => setDrawerOpen(true)}
                    className="flex h-control-sm w-fit shrink-0 items-center gap-1 border border-border-subtle px-3 text-label text-text-primary hover:bg-layer-hover-01"
                >
                    <Add size={16}/>
                    Add row
                </button>
            </div>

            <div
                className="min-h-0 flex-1 touch-none overflow-x-hidden overflow-y-auto select-none"
                onWheel={handleWheel}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerLeave={handlePointerUp}
            >
                {rows.length === 0 ? (
                    <div className="p-6 text-center text-label text-text-helper">No rows yet</div>
                ) : (
                    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
                        <SortableContext items={rows.map((r) => r.id)} strategy={verticalListSortingStrategy}>
                            {rows.map((row, index) => (
                                <TimelineRow
                                    key={row.id}
                                    row={row}
                                    series={seriesByType.get(row.messageType)}
                                    colorIndex={index}
                                    startUs={visibleRange.startUs}
                                    endUs={visibleRange.endUs}
                                    playheadUs={playheadUs}
                                    onToggle={() => analysis.toggleRow(row.id)}
                                    onRemove={() => analysis.removeRow(row.id)}
                                    onResize={(delta) => analysis.resizeRow(row.id, delta)}
                                />
                            ))}
                        </SortableContext>
                    </DndContext>
                )}
            </div>

            <ConsoleRow
                events={analysis.consoleEvents}
                startUs={visibleRange.startUs}
                endUs={visibleRange.endUs}
                playheadUs={playheadUs}
                onSeek={analysis.setPlayheadUs}
            />

            <OverviewBar
                fullStartUs={summary.startUs}
                fullEndUs={summary.endUs}
                visibleStartUs={visibleRange.startUs}
                visibleEndUs={visibleRange.endUs}
                playheadUs={playheadUs}
                onNavigate={(t) => {
                    analysis.setPlayheadUs(t);
                    analysis.pan(t - (visibleRange.startUs + span / 2));
                }}
            />

            {drawerOpen && (
                <AddRowDrawer
                    messageTypes={summary.messageTypes}
                    addedIds={addedIds}
                    onAdd={(messageType, field) => analysis.addRow(messageType, field)}
                    onClose={() => setDrawerOpen(false)}
                />
            )}
        </div>
    );
}
