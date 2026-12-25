import {DockArea, DOCK_AREAS, PANEL_DEFINITIONS, canDock, panelById} from "./panels.ts";

export interface FloatingWindow {
    panelId: string;
    x: number;
    y: number;
    width: number;
    height: number;
}

export interface FloatingSize {
    width: number;
    height: number;
}

export type Placement =
    | {kind: "dock"; area: DockArea; index: number}
    | {kind: "floating"; x: number; y: number; width: number; height: number};

export interface WorkspaceState {
    /** Panel ids per dock, in tab order. */
    docks: Record<DockArea, string[]>;
    active: Record<DockArea, string | null>;
    sizes: Record<DockArea, number>;
    floating: FloatingWindow[];
    /** Last size per panel, docked or not. Persisted, unlike `floating`. */
    floatingSizes: Record<string, FloatingSize>;
    /** Where each panel was when last closed. Only dock placements are persisted. */
    placements: Record<string, Placement>;
    /** Tells a panel the operator closed from one added after this layout was saved. */
    known: string[];
}

export const DEFAULT_SIZES: Record<DockArea, number> = {left: 320, right: 320, bottom: 260};
export const MIN_SIZES: Record<DockArea, number> = {left: 180, right: 180, bottom: 120};
/**
 * Left/right are capped below `MIN_BOTTOM_WIDTH` so a side dock can't squeeze out the bottom
 * one.
 */
export const MAX_SIZES: Record<DockArea, number> = {left: 480, right: 480, bottom: 520};
/**
 * Enforced by capping left/right's resize. Matches the `@3xl` breakpoint of
 * `ManualPanel`/`TelemetryPanel`, so their side-by-side layout fits.
 */
export const MIN_BOTTOM_WIDTH = 768;
export const FLOATING_SIZE = {width: 380, height: 300};
export const MIN_FLOATING_SIZE = {width: 220, height: 140};

/** Near the panel launcher. */
export const FLOATING_ORIGIN = {x: 16, y: 48};
export const FLOATING_CASCADE = 24;

const STORAGE_KEY = "aetherius.workspace.v1";

function emptyDocks(): Record<DockArea, string[]> {
    return {left: [], right: [], bottom: []};
}

export function defaultState(): WorkspaceState {
    const docks = emptyDocks();
    for (const panel of PANEL_DEFINITIONS) {
        if (panel.openByDefault) {
            docks[panel.defaultDock].push(panel.id);
        }
    }

    return {
        docks,
        active: {
            left: docks.left[0] ?? null,
            right: docks.right[0] ?? null,
            bottom: docks.bottom[0] ?? null,
        },
        sizes: {...DEFAULT_SIZES},
        floating: [],
        floatingSizes: {},
        placements: {},
        known: PANEL_DEFINITIONS.map((panel) => panel.id),
    };
}

/**
 * Drops anything invalid rather than repairing it, so a corrupt entry falls back to the default
 * layout.
 */
function reconcile(raw: unknown): WorkspaceState {
    if (!raw || typeof raw !== "object") {
        return defaultState();
    }

    const saved = raw as Partial<WorkspaceState>;
    const docks = emptyDocks();
    const placed = new Set<string>();

    for (const area of DOCK_AREAS) {
        for (const id of saved.docks?.[area] ?? []) {
            const panel = panelById(id);
            // Allowed docks may have changed since the layout was saved.
            if (panel && !placed.has(id) && canDock(panel, area)) {
                docks[area].push(id);
                placed.add(id);
            }
        }
    }

    // Panels added since then stay closed until the operator opens them.
    const known = (saved.known ?? []).filter((id) => panelById(id));
    for (const panel of PANEL_DEFINITIONS) {
        if (!known.includes(panel.id)) {
            known.push(panel.id);
        }
    }

    const placements: Record<string, Placement> = {};
    for (const [id, placement] of Object.entries(saved.placements ?? {})) {
        const panel = panelById(id);
        if (panel && placement?.kind === "dock" && canDock(panel, placement.area)) {
            placements[id] = placement;
        }
    }

    const floatingSizes: Record<string, FloatingSize> = {};
    for (const [id, size] of Object.entries(saved.floatingSizes ?? {})) {
        if (
            panelById(id) &&
            size &&
            typeof size.width === "number" &&
            typeof size.height === "number" &&
            Number.isFinite(size.width) &&
            Number.isFinite(size.height)
        ) {
            floatingSizes[id] = {
                width: Math.max(MIN_FLOATING_SIZE.width, size.width),
                height: Math.max(MIN_FLOATING_SIZE.height, size.height),
            };
        }
    }

    const active = {} as Record<DockArea, string | null>;
    const sizes = {} as Record<DockArea, number>;
    for (const area of DOCK_AREAS) {
        const savedActive = saved.active?.[area];
        active[area] = savedActive && docks[area].includes(savedActive) ? savedActive : (docks[area][0] ?? null);

        const savedSize = saved.sizes?.[area];
        sizes[area] =
            typeof savedSize === "number" && Number.isFinite(savedSize)
                ? Math.min(MAX_SIZES[area], Math.max(MIN_SIZES[area], savedSize))
                : DEFAULT_SIZES[area];
    }

    // Floating windows are deliberately not restored.
    return {docks, active, sizes, floating: [], floatingSizes, placements, known};
}

export function loadState(): WorkspaceState {
    try {
        const raw = window.localStorage.getItem(STORAGE_KEY);
        return raw ? reconcile(JSON.parse(raw)) : defaultState();
    } catch {
        return defaultState();
    }
}

export function saveState(state: WorkspaceState): void {
    try {
        const {docks, active, sizes, floatingSizes, known} = state;
        const placements = Object.fromEntries(
            Object.entries(state.placements).filter(([, placement]) => placement.kind === "dock"),
        );
        window.localStorage.setItem(
            STORAGE_KEY,
            JSON.stringify({docks, active, sizes, floatingSizes, placements, known}),
        );
    } catch {
        // Full or unavailable storage must not take the workspace down.
    }
}
