import FeedbackDialog from "@/components/FeedbackDialog.tsx";
import {useEffect, useMemo, useState} from "react";
import {invoke} from "@tauri-apps/api/core";
import TopBar from "@/components/topmenu/TopBar.tsx";
import Workspace from "@/components/workspace/Workspace.tsx";
import UpdatePromptModal from "@/components/UpdatePromptModal.tsx";
import FullScreenPage from "@/pages/FullScreenPage.tsx";
import SettingsPage from "@/pages/settings/SettingsPage.tsx";
import ParametersPage from "@/pages/parameters/ParametersPage.tsx";
import MissionPage from "@/pages/mission/MissionPage.tsx";
import GeofencePage from "@/pages/geofence/GeofencePage.tsx";
import RallyPage from "@/pages/rally/RallyPage.tsx";
import InspectorPage from "@/pages/inspector/InspectorPage.tsx";
import ScriptingPage from "@/pages/scripting/ScriptingPage.tsx";
import CalibrationPage from "@/pages/calibration/CalibrationPage.tsx";
import SetupPage from "@/pages/setup/SetupPage.tsx";
import FirmwarePage from "@/pages/firmware/FirmwarePage.tsx";
import LogsPage from "@/pages/logs/LogsPage.tsx";
import LogAnalysisPage from "@/pages/logs/LogAnalysisPage.tsx";
import AboutPage from "@/pages/about/AboutPage.tsx";
import SdCardLogsPage from "@/pages/sdcard/SdCardLogsPage.tsx";
import SdCardScriptingPage from "@/pages/sdcard/SdCardScriptingPage.tsx";
import {useWorkspace} from "@/lib/workspace/useWorkspace.ts";
import {useAirspace} from "@/lib/airspace/useAirspace.ts";
import {useConsoleEvents} from "@/lib/console/useConsoleEvents.ts";
import {useVehicle} from "@/lib/vehicle/useVehicle.ts";
import {useMission} from "@/lib/mission/useMission.ts";
import {useSettings} from "@/lib/settings/useSettings.ts";
import {useApplyDisplayMode} from "@/lib/settings/useApplyDisplayMode.ts";
import {useApplyConsoleSettings} from "@/lib/settings/useApplyConsoleSettings.ts";
import {useApplyTelemetrySettings} from "@/lib/settings/useApplyTelemetrySettings.ts";
import {useApplyCliSettings} from "@/lib/settings/useApplyCliSettings.ts";
import {useUpdateCheck} from "@/lib/update/useUpdateCheck.ts";
import {NavigationApi, NavigationProvider} from "@/lib/navigation/useNavigation.tsx";
import {PAGE_BACK_TARGET, PageId} from "@/lib/navigation/navigation.ts";
import "./App.css";

function App() {
    useEffect(() => {
        invoke("close_splash").catch(() => {});
    }, []);

    // State shared across pages, panels and the top bar is owned here.
    const workspace = useWorkspace();
    const vehicle = useVehicle();
    // `TopBar`'s "Upload to Vehicle" needs the draft even when the page is closed.
    const mission = useMission();
    const settings = useSettings();
    const airspace = useAirspace(settings);
    // Subscribed here because the console panel is closed by default and must still record.
    useConsoleEvents(settings.clearConsoleOnDisconnect);
    useApplyDisplayMode(settings.displayMode);
    useApplyConsoleSettings(settings.consoleCollapseThreshold);
    useApplyTelemetrySettings(settings.telemetrySparklines);
    useApplyCliSettings(settings.cliEnabled, settings.cliPermissions, settings.cliHistoryDays);
    const update = useUpdateCheck();
    useEffect(() => {
        void update.checkNow();
        // Launch only.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    // Sticky, so the prompt stays up while `status` moves through "downloading" / "ready" /
    // "error".
    const [updatePromptOpen, setUpdatePromptOpen] = useState(false);
    useEffect(() => {
        if (update.status === "available") {
            setUpdatePromptOpen(true);
        }
    }, [update.status]);
    // Deliberately not persisted: the prompt returns on the next launch.
    const [updatePromptDismissed, setUpdatePromptDismissed] = useState(false);
    // `null` is the bare workspace. Pages lay over it rather than replace it: unmounting
    // `MapView` would drop its WebGL context, tile cache and position.
    const [page, setPage] = useState<PageId | null>(null);
    // Set by the Logs pages, whether or not Log Analysis is mounted.
    const [analysisLogPath, setAnalysisLogPath] = useState<string | null>(null);
    // Log Analysis opens from two pages, which `PAGE_BACK_TARGET` can't express.
    const [analysisReturnPage, setAnalysisReturnPage] = useState<PageId>("logs");

    const navigation = useMemo<NavigationApi>(
        () => ({
            openPanel: workspace.actions.open,
            closePanel: workspace.actions.close,
            openPage: setPage,
            closePage: () =>
                setPage((prev) => (prev === "logAnalysis" ? analysisReturnPage : (prev && PAGE_BACK_TARGET[prev]) ?? null)),
        }),
        [workspace.actions, analysisReturnPage],
    );

    const openAnalysis = (path: string, from: PageId) => {
        setAnalysisLogPath(path);
        setAnalysisReturnPage(from);
        navigation.openPage("logAnalysis");
    };

    return (
        <NavigationProvider value={navigation}>
            <main className="flex h-full w-full flex-col overflow-hidden">
                <TopBar
                    vehicle={vehicle}
                    settings={settings}
                    openIds={workspace.openIds}
                    page={page}
                    mission={mission}
                    onResetWorkspace={workspace.actions.resetToDefault}
                />
                <div className="relative min-h-0 flex-1">
                    {/* Keeps Tab from reaching the workspace hidden behind a page. */}
                    <div className="h-full w-full" inert={page !== null}>
                        <Workspace
                            workspace={workspace}
                            vehiclePosition={vehicle.position}
                            vehicleKind={vehicle.vehicleKind}
                            airspace={airspace}
                        />
                    </div>
                    {page !== null && (
                        <FullScreenPage>
                            {page === "settings" && <SettingsPage settings={settings}/>}
                            {page === "parameters" && <ParametersPage/>}
                            {page === "mission" && <MissionPage mission={mission}/>}
                            {page === "geofence" && <GeofencePage/>}
                            {page === "rally" && <RallyPage/>}
                            {page === "inspector" && <InspectorPage/>}
                            {page === "scripting" && <ScriptingPage/>}
                            {page === "calibration" && <CalibrationPage/>}
                            {page === "setup" && <SetupPage/>}
                            {page === "firmware" && <FirmwarePage/>}
                            {page === "logs" && <LogsPage onAnalyze={(path) => openAnalysis(path, "logs")}/>}
                            {page === "logAnalysis" && <LogAnalysisPage path={analysisLogPath}/>}
                            {page === "about" && <AboutPage update={update}/>}
                            {page === "sdcardLogs" && <SdCardLogsPage onAnalyze={(path) => openAnalysis(path, "sdcardLogs")}/>}
                            {page === "sdcardScripting" && <SdCardScriptingPage/>}
                        </FullScreenPage>
                    )}
                </div>
                <FeedbackDialog/>
                {updatePromptOpen && !updatePromptDismissed && (
                    <UpdatePromptModal update={update} onDismiss={() => setUpdatePromptDismissed(true)}/>
                )}
            </main>
        </NavigationProvider>
    );
}

export default App;
