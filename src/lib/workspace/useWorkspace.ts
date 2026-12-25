import {useCallback, useEffect, useMemo, useRef, useState} from "react";
import {DockArea, DOCK_AREAS, panelById} from "./panels.ts";
import {
    defaultState,
    FLOATING_CASCADE,
    FLOATING_ORIGIN,
    FLOATING_SIZE,
    FloatingSize,
    FloatingWindow,
    MAX_SIZES,
    MIN_BOTTOM_WIDTH,
    MIN_SIZES,
    Placement,
    WorkspaceState,
    loadState,
    saveState,
} from "./layout.ts";

/** Matches App.css's `.panel-flash`. */
const FLASH_DURATION_MS = 600;

function placementOf(state: WorkspaceState, panelId: string): Placement | null {
    for (const area of DOCK_AREAS) {
        const index = state.docks[area].indexOf(panelId);
        if (index !== -1) {
            return {kind: "dock", area, index};
        }
    }

    const win = state.floating.find((entry) => entry.panelId === panelId);
    return win ? {kind: "floating", x: win.x, y: win.y, width: win.width, height: win.height} : null;
}

function detach(state: WorkspaceState, panelId: string): WorkspaceState {
    const docks = {...state.docks};
    const active = {...state.active};

    for (const area of DOCK_AREAS) {
        if (!docks[area].includes(panelId)) {
            continue;
        }
        docks[area] = docks[area].filter((id) => id !== panelId);
        if (active[area] === panelId) {
            active[area] = docks[area][0] ?? null;
        }
    }

    return {
        ...state,
        docks,
        active,
        floating: state.floating.filter((window) => window.panelId !== panelId),
    };
}

function remember(state: WorkspaceState, panelId: string): WorkspaceState {
    return state.known.includes(panelId) ? state : {...state, known: [...state.known, panelId]};
}

/** Offset each new window so they don't stack exactly. */
function cascadeSlot(state: WorkspaceState) {
    const step = state.floating.length % 6;
    return {
        x: FLOATING_ORIGIN.x + step * FLOATING_CASCADE,
        y: FLOATING_ORIGIN.y + step * FLOATING_CASCADE,
    };
}

function floatingSizeFor(state: WorkspaceState, panelId: string): FloatingSize {
    return state.floatingSizes[panelId] ?? FLOATING_SIZE;
}

export interface WorkspaceActions {
    dock: (panelId: string, area: DockArea, index?: number) => void;
    float: (panelId: string, box: Omit<FloatingWindow, "panelId">) => void;
    close: (panelId: string) => void;
    open: (panelId: string) => void;
    activate: (area: DockArea, panelId: string) => void;
    resizeDock: (area: DockArea, size: number, shellWidth?: number) => void;
    /** Also discards docking, sizing and placement history. */
    resetToDefault: () => void;
}

export interface FlashSignal {
    panelId: string;
    token: number;
}

export function useWorkspace() {
    const [state, setState] = useState<WorkspaceState>(loadState);

    useEffect(() => {
        saveState(state);
    }, [state]);

    // Points out an already-open panel. A token, not a boolean, so flashing twice restarts the
    // animation.
    const [flashSignal, setFlashSignal] = useState<FlashSignal | null>(null);
    const flashTokenRef = useRef(0);
    const flash = useCallback((panelId: string) => {
        flashTokenRef.current += 1;
        setFlashSignal({panelId, token: flashTokenRef.current});
    }, []);

    useEffect(() => {
        if (!flashSignal) {
            return;
        }
        const timer = setTimeout(() => {
            setFlashSignal((current) => (current?.token === flashSignal.token ? null : current));
        }, FLASH_DURATION_MS);
        return () => clearTimeout(timer);
    }, [flashSignal]);

    const dock = useCallback((panelId: string, area: DockArea, index?: number) => {
        setState((current) => {
            const next = detach(current, panelId);
            const ids = [...next.docks[area]];
            ids.splice(index ?? ids.length, 0, panelId);

            return remember(
                {
                    ...next,
                    docks: {...next.docks, [area]: ids},
                    active: {...next.active, [area]: panelId},
                },
                panelId,
            );
        });
    }, []);

    const float = useCallback((panelId: string, box: Omit<FloatingWindow, "panelId">) => {
        setState((current) => {
            const next = detach(current, panelId);
            return remember(
                {
                    ...next,
                    floating: [...next.floating, {panelId, ...box}],
                    floatingSizes: {...next.floatingSizes, [panelId]: {width: box.width, height: box.height}},
                },
                panelId,
            );
        });
    }, []);

    const close = useCallback((panelId: string) => {
        setState((current) => {
            const placement = placementOf(current, panelId);
            const next = remember(detach(current, panelId), panelId);

            return placement ? {...next, placements: {...next.placements, [panelId]: placement}} : next;
        });
    }, []);

    const open = useCallback((panelId: string) => {
        const panel = panelById(panelId);
        if (!panel) {
            return;
        }

        // Already on screen: bring its tab forward and flash it, without moving it.
        const dockedArea = DOCK_AREAS.find((area) => state.docks[area].includes(panelId));
        const isFloating = state.floating.some((win) => win.panelId === panelId);
        if (dockedArea || isFloating) {
            flash(panelId);
            if (dockedArea && state.active[dockedArea] !== panelId) {
                setState((current) => ({...current, active: {...current.active, [dockedArea]: panelId}}));
            }
            return;
        }

        setState((current) => {
            const placement = current.placements[panelId];
            const size = floatingSizeFor(current, panelId);

            if (placement?.kind === "dock") {
                const next = detach(current, panelId);
                const ids = [...next.docks[placement.area]];
                ids.splice(Math.min(placement.index, ids.length), 0, panelId);

                return remember(
                    {
                        ...next,
                        docks: {...next.docks, [placement.area]: ids},
                        active: {...next.active, [placement.area]: panelId},
                    },
                    panelId,
                );
            }

            // Fall back to the default dock.
            if (!panel.floatable) {
                const next = detach(current, panelId);
                const ids = [...next.docks[panel.defaultDock], panelId];
                return remember(
                    {
                        ...next,
                        docks: {...next.docks, [panel.defaultDock]: ids},
                        active: {...next.active, [panel.defaultDock]: panelId},
                    },
                    panelId,
                );
            }

            // No remembered dock: float where it last closed, or in a cascade slot.
            const origin = placement?.kind === "floating" ? {x: placement.x, y: placement.y} : cascadeSlot(current);
            const next = detach(current, panelId);

            return remember({...next, floating: [...next.floating, {panelId, ...origin, ...size}]}, panelId);
        });
    }, [state, flash]);

    const activate = useCallback((area: DockArea, panelId: string) => {
        setState((current) => ({...current, active: {...current.active, [area]: panelId}}));
    }, []);

    const resizeDock = useCallback((area: DockArea, size: number, shellWidth?: number) => {
        setState((current) => {
            const floor = MIN_SIZES[area];
            let ceiling = MAX_SIZES[area];

            // Left/right may not eat into the bottom dock's minimum width. If the window is too
            // narrow for everything, this dock's own floor wins.
            if (area !== "bottom" && shellWidth !== undefined && current.docks.bottom.length > 0) {
                const other: DockArea = area === "left" ? "right" : "left";
                const otherWidth = current.docks[other].length > 0 ? current.sizes[other] : 0;
                ceiling = Math.min(ceiling, shellWidth - otherWidth - MIN_BOTTOM_WIDTH);
            }

            const clamped = Math.round(Math.min(Math.max(floor, ceiling), Math.max(floor, size)));
            return {...current, sizes: {...current.sizes, [area]: clamped}};
        });
    }, []);

    const resetToDefault = useCallback(() => {
        setState(defaultState());
    }, []);

    const actions = useMemo<WorkspaceActions>(
        () => ({dock, float, close, open, activate, resizeDock, resetToDefault}),
        [dock, float, close, open, activate, resizeDock, resetToDefault],
    );

    const visible = useMemo(
        () =>
            DOCK_AREAS.reduce(
                (acc, area) => ({...acc, [area]: state.docks[area].length > 0}),
                {} as Record<DockArea, boolean>,
            ),
        [state.docks],
    );

    const openIds = useMemo(
        () =>
            new Set([
                ...DOCK_AREAS.flatMap((area) => state.docks[area]),
                ...state.floating.map((window) => window.panelId),
            ]),
        [state.docks, state.floating],
    );

    return {state, actions, visible, openIds, flashSignal};
}
