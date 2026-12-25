export type DockArea = "left" | "right" | "bottom";

export const DOCK_AREAS: DockArea[] = ["left", "right", "bottom"];

export interface PanelDefinition {
    id: string;
    title: string;
    /** Key into the registry in `panelComponents.tsx`. */
    component: string;
    dockLeft: boolean;
    dockRight: boolean;
    dockBottom: boolean;
    floatable: boolean;
    /** Used on a fresh install, if it starts open. */
    defaultDock: DockArea;
    /** Others stay closed until opened, then float. */
    openByDefault: boolean;
}

/** Also each dock's tab order on a fresh install. */
export const PANEL_DEFINITIONS: PanelDefinition[] = [
    {
        id: "manual",
        title: "Manual",
        component: "manual",
        dockLeft: true,
        dockRight: true,
        dockBottom: true,
        // Layout depends on the dock position.
        floatable: false,
        defaultDock: "bottom",
        openByDefault: true,
    },
    {
        id: "telemetry",
        title: "Telemetry",
        component: "telemetry",
        dockLeft: true,
        dockRight: true,
        dockBottom: true,
        // Side docks stack and the bottom dock goes side by side; floating has no predictable
        // aspect ratio.
        floatable: false,
        defaultDock: "bottom",
        openByDefault: true,
    },
    {
        id: "rc-override",
        title: "RC Override",
        component: "rc-override",
        // Float only: docks unmount inactive tabs, which would leave a live override latched
        // with no visible trace.
        dockLeft: false,
        dockRight: false,
        dockBottom: false,
        floatable: true,
        defaultDock: "bottom",
        openByDefault: false,
    },
    {
        id: "console",
        title: "Console",
        component: "console",
        // Sizes off its container, so any dock works.
        dockLeft: true,
        dockRight: true,
        dockBottom: true,
        floatable: true,
        defaultDock: "left",
        openByDefault: true,
    },
    {
        id: "prearm",
        title: "Prearm",
        component: "prearm",
        dockLeft: true,
        dockRight: true,
        dockBottom: true,
        floatable: true,
        defaultDock: "right",
        openByDefault: true,
    },
    {
        id: "mission",
        title: "Mission",
        component: "mission",
        dockLeft: true,
        dockRight: true,
        dockBottom: false,
        floatable: true,
        defaultDock: "right",
        openByDefault: false,
    },
    {
        id: "servo-outputs",
        title: "Servo Outputs",
        component: "servo-outputs",
        dockLeft: true,
        dockRight: true,
        dockBottom: true,
        floatable: false,
        defaultDock: "right",
        openByDefault: true,
    },
    {
        id: "cli",
        title: "CLI",
        component: "cli",
        // Sizes off its container, so any dock works.
        dockLeft: true,
        dockRight: true,
        dockBottom: true,
        floatable: true,
        defaultDock: "right",
        openByDefault: false,
    },
    {
        id: "checklist",
        title: "Checklist",
        component: "checklist",
        dockLeft: true,
        dockRight: true,
        dockBottom: false,
        floatable: true,
        defaultDock: "right",
        openByDefault: false,
    },
];

export function panelById(id: string): PanelDefinition | undefined {
    return PANEL_DEFINITIONS.find((panel) => panel.id === id);
}

export function canDock(panel: PanelDefinition, area: DockArea): boolean {
    switch (area) {
        case "left":
            return panel.dockLeft;
        case "right":
            return panel.dockRight;
        case "bottom":
            return panel.dockBottom;
    }
}
