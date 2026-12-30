import {Notice} from "@/components/NoticeBar.tsx";
import {useNavigation} from "@/lib/navigation/useNavigation.tsx";
import {useLiveParams} from "@/lib/params/useLiveParams.ts";
import {draftsVehicle} from "@/lib/scripting/drafts.ts";
import {isDraftOnly} from "@/lib/scripting/fileActions.ts";
import {openScript} from "@/lib/scripting/openScripts.ts";
import {describeResults, dismissProblems, groupProblems, ProblemGroup, retryProblems, useProblems} from "@/lib/scripting/problems.ts";
import {baseName} from "@/lib/scripting/scriptFiles.ts";
import {
    dismissLuaError,
    enableScripting,
    LuaError,
    rebootForScripting,
    ScriptingStatus,
    useScriptingStatus,
} from "@/lib/scripting/scriptingStatus.ts";
import {scanVehicle, useVehicleScan} from "@/lib/scripting/vehicleScan.ts";

/** A conservative threshold below which scripts often fail to allocate; not an ArduPilot limit. */
const SCR_HEAP_TOO_SMALL = 40_000;

/** Causes that can go away on their own, so trying again makes sense. */
const PASSING = new Set([
    "noVehicle",
    "linkLost",
    "noReply",
    "inUse",
    "stillOpen",
    "sdBusy",
    "sdFailed",
    "noMemory",
    "tooManyOpen",
    "denied",
    "disk",
]);

const Code = ({children}: {children: string}) => <span className="font-mono">{children}</span>;

const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function problemAction(group: ProblemGroup, vehicleReady: boolean): Notice["action"] {
    const {code} = group.error;
    const onVehicle = group.problems.some((p) => p.root === "vehicle");
    // A failed scan is why the vehicle isn't ready.
    if (onVehicle && !vehicleReady && group.problems.every((p) => p.what !== "scan")) return undefined;
    if (onVehicle && (code === "missing" || code === "missingFolder")) {
        return {
            label: "Rescan",
            run: () => {
                dismissProblems(group);
                void scanVehicle();
            },
        };
    }
    if (!PASSING.has(code) || group.problems.some((p) => !p.retry)) return undefined;
    return {label: "Retry", run: () => void retryProblems(group)};
}

function problemNotice(group: ProblemGroup, vehicleReady: boolean): Notice {
    return {
        id: group.id,
        level: "error",
        title:
            group.path === null ? (
                group.error.message
            ) : (
                <>
                    <Code>{baseName(group.path)}</Code> {group.error.message}
                </>
            ),
        detail: describeResults(group).map(({file, text}, index) => (
            <span key={index}>
                {index > 0 && " · "}
                {file && <Code>{file}</Code>} {text}
            </span>
        )),
        action: problemAction(group, vehicleReady),
        onDismiss: () => dismissProblems(group),
    };
}

function luaNotice(error: LuaError, vehicleReady: boolean): Notice {
    const {file, line, message} = error;
    return {
        id: `lua:${file ?? message}`,
        level: "error",
        title: file ? (
            <>
                <Code>{baseName(file)}</Code> stopped with an error
            </>
        ) : (
            "Scripting reported an error"
        ),
        detail: line ? `Line ${line}: ${message}` : capitalized(message),
        action: file && vehicleReady && !isDraftOnly("vehicle", file) ? {label: "Open", run: () => openScript("vehicle", file, line)} : undefined,
        onDismiss: () => dismissLuaError(error),
    };
}

function settingNotices(status: ScriptingStatus, enabled: number | undefined, heap: number | undefined, openParameters: () => void): Notice[] {
    const notices: Notice[] = [];
    const reboot = {label: "Reboot", busyLabel: "Rebooting", run: rebootForScripting};
    if (enabled === 0) {
        notices.push({
            id: "off",
            level: "warning",
            title: "Scripting is off",
            detail: "SCR_ENABLE is 0",
            action: {label: "Enable", busyLabel: "Enabling", run: enableScripting},
        });
    } else if (status.rebootToEnable) {
        notices.push({
            id: "rebootToEnable",
            level: "warning",
            title: "Scripting turns on after a reboot",
            detail: `SCR_ENABLE is ${enabled ?? 1}`,
            action: reboot,
        });
    } else if (status.cantRestart) {
        notices.push({
            id: "cantRestart",
            level: "warning",
            title: "This firmware can't restart scripting",
            detail: "New scripts run after a reboot",
            action: reboot,
        });
    }
    if (enabled !== 0 && heap !== undefined && heap < SCR_HEAP_TOO_SMALL) {
        notices.push({
            id: "heap",
            level: "warning",
            title: "Scripts may run out of memory",
            detail: `SCR_HEAP_SIZE is ${heap} bytes`,
            action: {label: "Open Parameters", run: openParameters},
        });
    }
    return notices;
}

/** Everything along the bottom of the Scripting page, with warnings first. */
export function useScriptingNotices(): Notice[] {
    const {openPage} = useNavigation();
    const {values} = useLiveParams();
    const problems = useProblems();
    const status = useScriptingStatus();
    const scan = useVehicleScan();
    const ready = scan.state === "ready" && scan.vehicle === draftsVehicle();
    return [
        ...settingNotices(status, values.get("SCR_ENABLE")?.value, values.get("SCR_HEAP_SIZE")?.value, () => openPage("parameters")),
        ...groupProblems(problems).map((group) => problemNotice(group, ready)),
        ...status.luaErrors.map((error) => luaNotice(error, ready)),
    ];
}
