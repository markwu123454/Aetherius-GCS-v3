import {ReactElement} from "react";
import {DockArea, PanelDefinition} from "@/lib/workspace/panels.ts";
import ConsolePanel from "./console/ConsolePanel.tsx";
import TelemetryPanel from "./telemetry/TelemetryPanel.tsx";
import PrearmPanel from "./prearm/PrearmPanel.tsx";
import ManualPanel from "./manual/ManualPanel.tsx";
import RcOverridePanel from "./manual/RcOverridePanel.tsx";
import MissionPanel from "./mission/MissionPanel.tsx";
import ServoOutputsPanel from "./servo-outputs/ServoOutputsPanel.tsx";
import ChecklistPanel from "./checklist/ChecklistPanel.tsx";
import CliPanel from "./cli/CliPanel.tsx";

/** Lets panels pick a layout directly instead of inferring it from their size. */
export type PanelArea = DockArea | "floating";

export type PanelComponent = (props: {panel: PanelDefinition; area: PanelArea}) => ReactElement;

function PlaceholderPanel({panel}: {panel: PanelDefinition; area: PanelArea}) {
    return (
        <div className="flex h-full items-center justify-center text-label text-text-helper">
            {panel.title}
        </div>
    );
}

const PANEL_COMPONENTS: Record<string, PanelComponent> = {
    placeholder: PlaceholderPanel,
    console: ConsolePanel,
    telemetry: TelemetryPanel,
    prearm: PrearmPanel,
    manual: ManualPanel,
    "rc-override": RcOverridePanel,
    mission: MissionPanel,
    "servo-outputs": ServoOutputsPanel,
    checklist: ChecklistPanel,
    cli: CliPanel,
};

export function PanelBody({panel, area}: {panel: PanelDefinition; area: PanelArea}) {
    const Component = PANEL_COMPONENTS[panel.component] ?? PlaceholderPanel;
    return <Component panel={panel} area={area}/>;
}
