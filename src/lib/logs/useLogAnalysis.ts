import {useCallback, useEffect, useState} from "react";
import {arrayMove} from "@dnd-kit/sortable";
import {
    AnalysisFileState,
    getLogSeries,
    getLogTextEvents,
    loadAnalysisState,
    LogSummary,
    openLog,
    saveAnalysisState,
    SeriesResponse,
    TextEvent,
} from "./analysis.ts";

export interface AnalysisRow {
    id: string;
    messageType: string;
    field: string;
    label: string;
    /**
     * `"boolean"` colors held segments red (false) / green (true); `"state"` is for many-valued
     * fields such as Mode; `"line"` autoscales.
     */
    kind: "line" | "state" | "boolean";
    visible: boolean;
    /** Pixels. */
    height: number;
}

const DEFAULT_ROW_HEIGHT = 48;
const MIN_ROW_HEIGHT = 28;
const MAX_ROW_HEIGHT = 320;
/** Avoids a disk write per frame while resizing or scrubbing. */
const SAVE_DEBOUNCE_MS = 800;

function rowId(messageType: string, field: string): string {
    return `${messageType}.${field}`;
}

/** Everything else is a `"line"` row labeled `Type.Field`. */
const CUSTOM_ROWS: Record<string, {label: string; kind: "state" | "boolean"}> = {
    [rowId("ARM", "ArmState")]: {label: "Arm state", kind: "boolean"},
    [rowId("MODE", "Mode")]: {label: "Mode", kind: "state"},
};

function labelFor(messageType: string, field: string): string {
    return CUSTOM_ROWS[rowId(messageType, field)]?.label ?? `${messageType}.${field}`;
}

function kindFor(messageType: string, field: string): "line" | "state" | "boolean" {
    return CUSTOM_ROWS[rowId(messageType, field)]?.kind ?? "line";
}

/** Arm state and Mode give context for everything else. Skipped if the log lacks them. */
function defaultRows(summary: LogSummary): AnalysisRow[] {
    const rows: AnalysisRow[] = [];
    for (const id of ["ARM.ArmState", "MODE.Mode"]) {
        const [messageType, field] = id.split(".");
        if (summary.messageTypes.some((m) => m.name === messageType)) {
            rows.push({
                id: rowId(messageType, field),
                messageType,
                field,
                label: labelFor(messageType, field),
                kind: kindFor(messageType, field),
                visible: true,
                height: DEFAULT_ROW_HEIGHT,
            });
        }
    }
    return rows;
}

function rowsFromSaved(state: AnalysisFileState): AnalysisRow[] {
    return state.rows.map((r) => ({
        id: rowId(r.messageType, r.field),
        messageType: r.messageType,
        field: r.field,
        label: labelFor(r.messageType, r.field),
        kind: kindFor(r.messageType, r.field),
        visible: r.visible,
        height: r.height ?? DEFAULT_ROW_HEIGHT,
    }));
}

/** About a wide row's pixel width. */
const MAX_POINTS_PER_ROW = 1200;

export interface VisibleRange {
    startUs: number;
    endUs: number;
}

/** Series requests are grouped by message type, so rows from the same type share one call. */
export function useLogAnalysis(path: string | null) {
    const [summary, setSummary] = useState<LogSummary | null>(null);
    const [opening, setOpening] = useState(false);
    const [openError, setOpenError] = useState<string | null>(null);
    // Keeps auto-save from overwriting the sidecar with defaults before it has loaded.
    const [hydrated, setHydrated] = useState(false);

    const [rows, setRows] = useState<AnalysisRow[]>([]);
    const [seriesByType, setSeriesByType] = useState<Map<string, SeriesResponse>>(new Map());
    const [consoleEvents, setConsoleEvents] = useState<TextEvent[]>([]);

    const [visibleRange, setVisibleRange] = useState<VisibleRange | null>(null);
    const [playheadUs, setPlayheadUs] = useState(0);

    useEffect(() => {
        setSummary(null);
        setRows([]);
        setSeriesByType(new Map());
        setConsoleEvents([]);
        setVisibleRange(null);
        setPlayheadUs(0);
        setOpenError(null);
        setHydrated(false);
        if (!path) {
            return;
        }
        let cancelled = false;
        setOpening(true);

        (async () => {
            const result = await openLog(path);
            if (cancelled) return;
            setSummary(result);

            const saved = await loadAnalysisState(path).catch(() => null);
            if (cancelled) return;

            setRows(saved && saved.rows.length > 0 ? rowsFromSaved(saved) : defaultRows(result));
            const startUs = saved?.startUs ?? result.startUs;
            const endUs = saved?.endUs ?? result.endUs;
            setVisibleRange({startUs, endUs});
            setPlayheadUs(startUs);
        })()
            .catch((err) => {
                if (!cancelled) setOpenError(err instanceof Error ? err.message : String(err));
            })
            .finally(() => {
                if (!cancelled) {
                    setOpening(false);
                    setHydrated(true);
                }
            });
        return () => {
            cancelled = true;
        };
    }, [path]);

    useEffect(() => {
        if (!path || !visibleRange) {
            return;
        }
        const byType = new Map<string, string[]>();
        for (const row of rows) {
            if (!row.visible) continue;
            const fields = byType.get(row.messageType) ?? [];
            if (!fields.includes(row.field)) fields.push(row.field);
            byType.set(row.messageType, fields);
        }
        if (byType.size === 0) {
            setSeriesByType(new Map());
            return;
        }
        let cancelled = false;
        Promise.all(
            Array.from(byType.entries()).map(([messageType, fields]) =>
                getLogSeries(path, messageType, fields, {
                    startUs: visibleRange.startUs,
                    endUs: visibleRange.endUs,
                    maxPoints: MAX_POINTS_PER_ROW,
                }).then((response) => [messageType, response] as const),
            ),
        )
            .then((results) => {
                if (!cancelled) setSeriesByType(new Map(results));
            })
            .catch(() => {
                // Keep the old data; the next successful fetch replaces it.
            });
        return () => {
            cancelled = true;
        };
        // `rows` also changes for label/height, but re-deriving `byType` is cheap.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [path, rows, visibleRange]);

    // Not decimated, so fetched once per log and filtered to the visible range at render.
    useEffect(() => {
        if (!path || !summary || !summary.messageTypes.some((m) => m.name === "MSG")) {
            return;
        }
        let cancelled = false;
        getLogTextEvents(path, "MSG", "Message")
            .then((events) => {
                if (!cancelled) setConsoleEvents(events);
            })
            .catch(() => {});
        return () => {
            cancelled = true;
        };
    }, [path, summary]);

    useEffect(() => {
        if (!path || !hydrated || !visibleRange) {
            return;
        }
        const handle = setTimeout(() => {
            const state: AnalysisFileState = {
                rows: rows.map((r) => ({messageType: r.messageType, field: r.field, visible: r.visible, height: r.height})),
                startUs: visibleRange.startUs,
                endUs: visibleRange.endUs,
            };
            void saveAnalysisState(path, state).catch(() => {});
        }, SAVE_DEBOUNCE_MS);
        return () => clearTimeout(handle);
    }, [path, hydrated, rows, visibleRange]);

    const addRow = useCallback((messageType: string, field: string) => {
        setRows((prev) => {
            const id = rowId(messageType, field);
            if (prev.some((r) => r.id === id)) {
                return prev;
            }
            return [
                ...prev,
                {id, messageType, field, label: labelFor(messageType, field), kind: kindFor(messageType, field), visible: true, height: DEFAULT_ROW_HEIGHT},
            ];
        });
    }, []);

    const removeRow = useCallback((id: string) => {
        setRows((prev) => prev.filter((r) => r.id !== id));
    }, []);

    const toggleRow = useCallback((id: string) => {
        setRows((prev) => prev.map((r) => (r.id === id ? {...r, visible: !r.visible} : r)));
    }, []);

    const resizeRow = useCallback((id: string, deltaPx: number) => {
        setRows((prev) =>
            prev.map((r) => (r.id === id ? {...r, height: Math.min(MAX_ROW_HEIGHT, Math.max(MIN_ROW_HEIGHT, r.height + deltaPx))} : r)),
        );
    }, []);

    /** Proportional; rows at the min/max clamp stop scaling first. */
    const resizeAllRows = useCallback((factor: number) => {
        setRows((prev) =>
            prev.map((r) => ({...r, height: Math.min(MAX_ROW_HEIGHT, Math.max(MIN_ROW_HEIGHT, Math.round(r.height * factor)))})),
        );
    }, []);

    const reorderRows = useCallback((activeId: string, overId: string) => {
        setRows((prev) => {
            const fromIndex = prev.findIndex((r) => r.id === activeId);
            const toIndex = prev.findIndex((r) => r.id === overId);
            if (fromIndex === -1 || toIndex === -1 || fromIndex === toIndex) {
                return prev;
            }
            return arrayMove(prev, fromIndex, toIndex);
        });
    }, []);

    // <1 zooms in, >1 zooms out; clamped to the log's range.
    const zoom = useCallback(
        (factor: number, centerUs: number) => {
            setVisibleRange((prev) => {
                if (!prev || !summary) return prev;
                const fullWidth = summary.endUs - summary.startUs || 1;
                const width = prev.endUs - prev.startUs;
                const newWidth = Math.max(1000, Math.min(fullWidth, width * factor));
                const ratio = (centerUs - prev.startUs) / (width || 1);
                let start = centerUs - newWidth * ratio;
                let end = start + newWidth;
                if (start < summary.startUs) {
                    end += summary.startUs - start;
                    start = summary.startUs;
                }
                if (end > summary.endUs) {
                    start -= end - summary.endUs;
                    end = summary.endUs;
                }
                return {startUs: Math.max(summary.startUs, start), endUs: Math.min(summary.endUs, end)};
            });
        },
        [summary],
    );

    const pan = useCallback(
        (deltaUs: number) => {
            setVisibleRange((prev) => {
                if (!prev || !summary) return prev;
                const width = prev.endUs - prev.startUs;
                let start = prev.startUs + deltaUs;
                let end = prev.endUs + deltaUs;
                if (start < summary.startUs) {
                    start = summary.startUs;
                    end = start + width;
                }
                if (end > summary.endUs) {
                    end = summary.endUs;
                    start = end - width;
                }
                return {startUs: start, endUs: end};
            });
        },
        [summary],
    );

    return {
        summary,
        opening,
        openError,
        rows,
        addRow,
        removeRow,
        toggleRow,
        resizeRow,
        resizeAllRows,
        reorderRows,
        seriesByType,
        consoleEvents,
        visibleRange,
        playheadUs,
        setPlayheadUs,
        zoom,
        pan,
    };
}

export type UseLogAnalysis = ReturnType<typeof useLogAnalysis>;
