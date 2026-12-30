import {useSyncExternalStore} from "react";
import {listen} from "@tauri-apps/api/event";
import {createStore} from "@/lib/store.ts";
import {setParam} from "@/lib/params/liveParams.ts";
import {subscribeLiveParams} from "@/lib/params/useLiveParams.ts";
import {ConnectionStatus, rebootVehicle} from "@/lib/vehicle/connection.ts";
import {Attempt, reportProblem, resolveProblems} from "./problems.ts";
import {restartScripts, toScriptError} from "./scriptFiles.ts";

export interface LuaError {
    /** Relative to the scripts folder, or `null` if the message doesn't name a file. */
    file: string | null;
    line: number | null;
    message: string;
}

export interface ScriptingStatus {
    restarting: boolean;
    /** `SCR_ENABLE` was just turned on, which takes a reboot. */
    rebootToEnable: boolean;
    /** The firmware refused to restart scripting. */
    cantRestart: boolean;
    luaErrors: LuaError[];
}

const statusStore = createStore<ScriptingStatus>({
    restarting: false,
    rebootToEnable: false,
    cantRestart: false,
    luaErrors: [],
});

function change(changes: Partial<ScriptingStatus>): void {
    statusStore.update((prev) => ({...prev, ...changes}));
}

/** The vehicle's messages are cut to fit, so any part can be missing. */
export function parseLuaError(text: string): LuaError {
    const message = text.replace(/^Lua: (Error: )?/, "");
    const match = /^(?:\S*?scripts\/)?(\S+\.lua)(?::(\d+))?:? (.+)$/.exec(message);
    if (!match) return {file: null, line: null, message};
    return {file: match[1].replace(/^[./]+/, ""), line: match[2] ? Number(match[2]) : null, message: match[3]};
}

listen<{severity: number; text: string}>("statustext", (event) => {
    const {severity, text} = event.payload;
    // Sent before the new scripts start, whoever asked for the restart.
    if (text === "Scripting: restarted") change({luaErrors: []});
    // ArduPilot repeats old errors as debug messages and, cut short, as prearm failures.
    if (!text.startsWith("Lua: ") || severity > 3) return;
    const error = parseLuaError(text);
    statusStore.update((prev) => ({
        ...prev,
        luaErrors: [...prev.luaErrors.filter((e) => e.file !== error.file || (e.file === null && e.message !== error.message)), error],
    }));
}).catch(() => {
    // No Tauri backend.
});

let lastEnabled: number | undefined;

function rebooted(): void {
    lastEnabled = undefined;
    change({rebootToEnable: false, cantRestart: false, luaErrors: []});
}

listen("vehicle-rebooted", rebooted).catch(() => {});
listen<ConnectionStatus>("link-status", (event) => {
    if (!["connecting", "connected", "losing"].includes(event.payload)) rebooted();
}).catch(() => {});

subscribeLiveParams((values) => {
    // Missing while the parameters are being read again.
    const enabled = values.get("SCR_ENABLE")?.value;
    if (enabled === undefined || enabled === lastEnabled) return;
    if (lastEnabled === 0) change({rebootToEnable: true});
    else if (enabled === 0) change({rebootToEnable: false});
    lastEnabled = enabled;
});

async function attempt(what: Attempt, run: () => Promise<unknown>): Promise<boolean> {
    try {
        await run();
        resolveProblems(what, "vehicle", "");
        return true;
    } catch (cause) {
        const error = toScriptError(cause);
        if (error.code === "cantRestart") change({cantRestart: true});
        else reportProblem({what, root: "vehicle", path: "", error, retry: () => attempt(what, run).then(() => {})});
        return false;
    }
}

export async function restartScripting(): Promise<void> {
    change({restarting: true, luaErrors: []});
    await attempt("restart", restartScripts);
    change({restarting: false});
}

export async function enableScripting(): Promise<void> {
    await attempt("enable", () => setParam("SCR_ENABLE", 1));
}

export async function rebootForScripting(): Promise<void> {
    await attempt("reboot", () => rebootVehicle());
}

export function dismissLuaError(error: LuaError): void {
    statusStore.update((prev) => ({...prev, luaErrors: prev.luaErrors.filter((e) => e !== error)}));
}

export function useScriptingStatus(): ScriptingStatus {
    return useSyncExternalStore(statusStore.subscribe, statusStore.getSnapshot);
}
