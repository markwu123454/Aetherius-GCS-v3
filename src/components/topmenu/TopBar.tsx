import {openFeedback} from "@/lib/feedback/feedbackDialog.ts";
import {useEffect, useMemo, useRef, useState} from "react";
import {ArrowLeft} from "@carbon/icons-react";
import AppMenu, {Menu} from "./AppMenu.tsx";import StatusChip, {Tone} from "./StatusChip.tsx";
import ConnectControl from "./ConnectControl.tsx";
import ArmControl from "./ArmControl.tsx";
import ModeControl from "./ModeControl.tsx";
import TopBarStatus from "./TopBarStatus.tsx";
import {useNow} from "@/lib/vehicle/useMockVehicle.ts";
import {alertLevel, fixLabel, VehicleState, worst} from "@/lib/vehicle/vehicle.ts";
import {isLinkFailing, isLinkIdle, linkSeverity} from "@/lib/vehicle/connection.ts";
import {PANEL_DEFINITIONS} from "@/lib/workspace/panels.ts";
import {useConnection} from "@/lib/vehicle/useConnection.ts";
import {useSdCard} from "@/lib/sdcard/useSdCard.ts";
import {SettingsApi} from "@/lib/settings/useSettings.ts";
import {useNavigation} from "@/lib/navigation/useNavigation.tsx";
import {PAGE_TITLES, PageId} from "@/lib/navigation/navigation.ts";
import type {MissionApi} from "@/lib/mission/useMission.ts";

interface TopBarProps {
    vehicle: VehicleState;
    settings: SettingsApi;
    openIds: Set<string>;
    /** The open full-screen page, or `null` for the workspace. */
    page: PageId | null;
    mission: MissionApi;
    onResetWorkspace: () => void;
}

export default function TopBar({vehicle, settings, openIds, page, mission, onResetWorkspace}: TopBarProps) {
    const now = useNow();

    const connection = useConnection();
    const navigation = useNavigation();
    const sdCard = useSdCard();

    // Null until a packet arrives; an age from a zero timestamp would be nonsense.
    const packetAge = vehicle.updatedAt === 0 ? null : now - vehicle.updatedAt;
    const [menuExpanded, setMenuExpanded] = useState(false);

    const level = worst(alertLevel(vehicle), linkSeverity(connection.status, packetAge));

    // An idle link has nothing to be stale about.
    const stale = isLinkFailing(connection.status);
    const unknown = isLinkIdle(connection.status);
    const staleFor = stale && packetAge !== null ? Math.round(packetAge / 1000) : null;
    // A couple of seconds of silence is ordinary on a radio link.
    const severe = linkSeverity(connection.status, packetAge) === "danger";

    // Going into danger closes the menu, so the operator isn't left in a compact strip.
    const previousLevel = useRef(level);
    useEffect(() => {
        if (level === "danger" && previousLevel.current !== "danger") {
            setMenuExpanded(false);
        }
        previousLevel.current = level;
    }, [level]);

    // Pulses only after a second of silence, ignoring brief radio hiccups.
    const [pulseWarn, setPulseWarn] = useState(false);
    useEffect(() => {
        if (connection.status !== "losing") {
            setPulseWarn(false);
            return;
        }
        const timer = window.setTimeout(() => setPulseWarn(true), 1000);
        return () => window.clearTimeout(timer);
    }, [connection.status]);

    // Flashes, then holds steady: fading back to normal would read as resolved.
    const [lostStage, setLostStage] = useState<"flash" | "steady" | null>(null);
    useEffect(() => {
        if (connection.status !== "lost") {
            setLostStage(null);
            return;
        }
        setLostStage("flash");
        const timer = window.setTimeout(() => setLostStage("steady"), 2400);
        return () => window.clearTimeout(timer);
    }, [connection.status]);

    const headerAnimClass =
        lostStage === "flash"
            ? "topbar-flash-danger"
            : lostStage === "steady"
              ? "topbar-steady-danger"
              : pulseWarn
                ? "topbar-pulse-warn"
                : "bg-layer-01";

    const menus = useMemo<Menu[]>(
        () => [
            {
                label: "Vehicle",
                items: [
                    {label: "Firmware", action: () => navigation.openPage("firmware")},
                    {label: "Calibration", action: () => navigation.openPage("calibration")},
                    {label: "Setup", action: () => navigation.openPage("setup")},
                    {label: "Parameters", action: () => navigation.openPage("parameters")},
                    {label: "Scripting", action: () => navigation.openPage("scripting")},
                    {label: "Logs", action: () => navigation.openPage("logs")},
                ],
            },
            {
                label: "SD Card",
                items: [
                    {label: "Logs", action: () => navigation.openPage("sdcardLogs")},
                    {label: "Scripts", action: () => navigation.openPage("sdcardScripting")},
                    // No Parameters page: ArduPilot only writes an opaque EEPROM backup
                    // (`APM/STRG_BAK`) to the card.
                    {label: "Choose Folder…", action: sdCard.chooseFolder, separatorBefore: true},
                ],
            },
            {
                label: "Mission",
                items: [
                    {label: "Edit Mission…", action: () => navigation.openPage("mission")},
                    {
                        label: "Upload to Vehicle",
                        action: () => void mission.upload().catch(() => {}),
                        disabled: mission.waypoints.length === 0 || mission.uploading,
                    },
                    {
                        label: "Start Mission",
                        action: () => void mission.start().catch(() => {}),
                        disabled: mission.starting,
                        title: mission.starting ? "Already starting" : undefined,
                    },
                    {label: "Edit Geofence…", action: () => navigation.openPage("geofence"), separatorBefore: true},
                    {label: "Edit Rally Points…", action: () => navigation.openPage("rally")},
                ],
            },
            {
                label: "View",
                items: [
                    ...PANEL_DEFINITIONS.map((panel) => ({
                        label: panel.title,
                        checked: openIds.has(panel.id),
                        action: () =>
                            openIds.has(panel.id)
                                ? navigation.closePanel(panel.id)
                                : navigation.openPanel(panel.id),
                    })),
                    {label: "Reset Workspace", separatorBefore: true, action: onResetWorkspace},
                ],
            },
            {
                label: "Help",
                items: [
                    {label: "Preferences…", action: () => navigation.openPage("settings")},
                    {label: "MAVLink Inspector…", action: () => navigation.openPage("inspector")},
                    {label: "Report a Bug…", action: () => openFeedback("bug"), separatorBefore: true},
                    {label: "Request a Feature…", action: () => openFeedback("feature")},
                    {label: "About", action: () => navigation.openPage("about"), separatorBefore: true},
                ],
            },
        ],
        [openIds, navigation, mission, onResetWorkspace, sdCard.chooseFolder],
    );

    const compact = menuExpanded;
    const battery = vehicle.battery;

    const batteryTone: Tone = battery.percent <= 15 ? "danger" : battery.percent <= 25 ? "warn" : "ok";
    const gpsTone: Tone =
        vehicle.gps.fix === "none" ? "danger" : vehicle.gps.fix === "2d" ? "warn" : "ok";
    const linkTone: Tone = vehicle.link.lossPercent > 5 ? "warn" : "ok";

    return (
        <header
            className={`flex h-control-sm shrink-0 items-stretch border-b border-border-subtle text-text-primary ${headerAnimClass}`}
        >
            <AppMenu menus={menus} expanded={menuExpanded} onExpandedChange={setMenuExpanded}/>

            {page !== null && (
                <div className="flex items-stretch border-l border-border-subtle">
                    <button
                        type="button"
                        onClick={navigation.closePage}
                        aria-label="Back"
                        className="flex w-8 items-center justify-center text-text-secondary hover:bg-layer-hover-01 hover:text-text-primary"
                    >
                        <ArrowLeft size={16}/>
                    </button>
                    <span className="flex items-center px-2 text-label whitespace-nowrap text-text-primary">
                        {PAGE_TITLES[page]}
                    </span>
                </div>
            )}

            {/* Gives way first when the menu expands. */}
            <TopBarStatus/>

            {/* Anchored right so expanding the menu never pushes the readings. */}
            <div className="ml-auto flex items-stretch">
                <ModeControl
                    vehicleKind={vehicle.vehicleKind}
                    customMode={vehicle.customMode}
                    label={vehicle.mode}
                    stale={stale}
                    staleFor={staleFor}
                    unknown={unknown}
                    severe={severe}
                />
                <ArmControl
                    armed={vehicle.armed}
                    stale={stale}
                    staleFor={staleFor}
                    unknown={unknown}
                    severe={severe}
                />
                <StatusChip
                    label="Prearm"
                    value={vehicle.prearmPass ? "PASS" : "FAIL"}
                    tone={vehicle.prearmPass ? "ok" : "warn"}
                    stale={stale}
                    staleFor={staleFor}
                    unknown={unknown || vehicle.prearmPass === null}
                    severe={severe}
                    onClick={() => navigation.openPanel("prearm")}
                />
                <StatusChip
                    label="Batt"
                    value={`${battery.voltage.toFixed(1)}V ${battery.current.toFixed(1)}A ${Math.round(battery.consumed)}mAh ${Math.round(battery.percent)}%`}
                    compactValue={`${Math.round(battery.percent)}%`}
                    compact={compact}
                    tone={batteryTone}
                    stale={stale}
                    staleFor={staleFor}
                    unknown={unknown}
                    severe={severe}
                    onClick={() => navigation.openPanel("telemetry")}
                />
                <StatusChip
                    label="GPS"
                    value={`${fixLabel(vehicle.gps.fix)} ${vehicle.gps.satellites} sats ${vehicle.gps.hdop.toFixed(1)}`}
                    compactValue={`${fixLabel(vehicle.gps.fix)} ${vehicle.gps.satellites}`}
                    compact={compact}
                    tone={gpsTone}
                    stale={stale}
                    staleFor={staleFor}
                    unknown={unknown}
                    severe={severe}
                    onClick={() => navigation.openPanel("telemetry")}
                />
                <StatusChip
                    label="Link"
                    value={`${vehicle.link.rssi} · ${vehicle.link.lossPercent.toFixed(1)}%`}
                    compactValue={`${vehicle.link.rssi}`}
                    compact={compact}
                    tone={linkTone}
                    stale={stale}
                    staleFor={staleFor}
                    unknown={unknown}
                    severe={severe}
                />
                <StatusChip
                    label="Vibe"
                    value={`${Math.round(vehicle.ekf.vibe)} ${vehicle.ekf.ok ? "EKF OK" : "EKF BAD"}`}
                    compactValue={`${Math.round(vehicle.ekf.vibe)}`}
                    compact={compact}
                    tone={vehicle.ekf.ok ? "ok" : "danger"}
                    stale={stale}
                    staleFor={staleFor}
                    unknown={unknown}
                    severe={severe}
                />
                {/* Last on the strip, beside the readings that go stale when the link
                    drops. */}
                <ConnectControl
                    connection={connection}
                    armed={vehicle.armed}
                    confirmDisconnectWhenArmed={settings.confirmDisconnectWhenArmed}
                />
            </div>
        </header>
    );
}
