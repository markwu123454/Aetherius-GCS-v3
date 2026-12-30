import {useSyncExternalStore} from "react";
import {listen} from "@tauri-apps/api/event";
import {createStore} from "@/lib/store.ts";
import {baseName, retryScriptDownloads, Root, ScriptError} from "./scriptFiles.ts";

export type Attempt =
    | "upload"
    | "download"
    | "save"
    | "open"
    | "create"
    | "rename"
    | "move"
    | "copy"
    | "duplicate"
    | "delete"
    | "load"
    | "scan"
    | "restart"
    | "enable"
    | "reboot"
    | "keepDraft";

export interface Problem {
    what: Attempt;
    root: Root;
    /** `""` when it isn't about one file. */
    path: string;
    error: ScriptError;
    /** Left out once the same cause had stopped an earlier file. */
    notStarted?: boolean;
    retry?: () => Promise<void>;
}

/** Everything that failed for the same reason. */
export interface ProblemGroup {
    id: string;
    error: ScriptError;
    /** Set if the error is about one file. */
    path: string | null;
    problems: Problem[];
}

/** Each follows a file's name or a count of files. */
const FILE_RESULT: Partial<Record<Attempt, string>> = {
    upload: "not uploaded",
    download: "not downloaded",
    save: "not saved",
    open: "not opened",
    create: "not created",
    rename: "not renamed",
    move: "not moved",
    copy: "not copied",
    duplicate: "not duplicated",
    delete: "not deleted",
};

const RESULT: Partial<Record<Attempt, string>> = {
    load: "Local scripts not loaded",
    scan: "Vehicle not scanned",
    restart: "Scripting not restarted",
    enable: "Scripting not turned on",
    reboot: "Vehicle not rebooted",
    keepDraft: "Unsaved changes aren't being kept",
};

function fileResult(problem: Problem): string {
    if (problem.error.unfinished) return "didn't finish uploading";
    if (problem.what === "download" && !problem.notStarted && !problem.error.aboutFile) return "didn't finish downloading";
    return FILE_RESULT[problem.what] ?? "";
}

export interface ResultPart {
    /** Shown as code, before `text`. */
    file: string | null;
    text: string;
}

export function describeResults(group: ProblemGroup): ResultPart[] {
    const parts: ResultPart[] = [];
    const files = new Map<string, Problem[]>();
    for (const problem of group.problems) {
        const whole = RESULT[problem.what];
        if (whole) {
            parts.push({file: null, text: whole});
        } else {
            const text = fileResult(problem);
            files.set(text, [...(files.get(text) ?? []), problem]);
        }
    }
    // The file already cut short comes first.
    const ordered = [...files].sort(([a], [b]) => Number(b.startsWith("didn't")) - Number(a.startsWith("didn't")));
    for (const [text, problems] of ordered) {
        if (group.path !== null) parts.push({file: null, text: text.charAt(0).toUpperCase() + text.slice(1)});
        else if (problems.length === 1) parts.push({file: baseName(problems[0].path), text});
        else parts.push({file: null, text: `${problems.length} files ${text}`});
    }
    return parts;
}

export function groupProblems(problems: Problem[]): ProblemGroup[] {
    const groups = new Map<string, ProblemGroup>();
    for (const problem of problems) {
        const {error, root, path} = problem;
        const id = error.aboutFile ? `${error.code}:${root}:${path}` : error.code;
        const group = groups.get(id);
        if (group) group.problems.push(problem);
        else groups.set(id, {id, error, path: error.aboutFile ? path : null, problems: [problem]});
    }
    return [...groups.values()];
}

const problemStore = createStore<Problem[]>([]);

const isSame = (a: Problem, what: Attempt, root: Root, path: string) => a.what === what && a.root === root && a.path === path;

export function reportProblem(problem: Problem): void {
    problemStore.update((prev) => [...prev.filter((p) => !isSame(p, problem.what, problem.root, problem.path)), problem]);
}

/** Call when the same thing later succeeds. */
export function resolveProblems(what: Attempt, root: Root, path: string): void {
    if (problemStore.getSnapshot().some((p) => isSame(p, what, root, path))) {
        problemStore.update((prev) => prev.filter((p) => !isSame(p, what, root, path)));
    }
}

export function dismissProblems(group: ProblemGroup): void {
    problemStore.update((prev) => prev.filter((p) => !group.problems.includes(p)));
}

export async function retryProblems(group: ProblemGroup): Promise<void> {
    dismissProblems(group);
    // The same function for several problems retries all of them at once.
    await Promise.all([...new Set(group.problems.map((p) => p.retry))].map((retry) => retry?.()));
}

/** Once disconnected, there's nothing left to download from. */
export function forgetVehicleReads(): void {
    problemStore.update((prev) => prev.filter((p) => p.what !== "scan" && p.what !== "download"));
}

/** Mirrors `DownloadFailure` in `scripting/vehicle_cache.rs`. */
interface DownloadFailure {
    path: string;
    skipped: string[];
    error: ScriptError;
}

listen<DownloadFailure>("script-download-failed", (event) => {
    const {path, skipped, error} = event.payload;
    const common = {what: "download", root: "vehicle", error, retry: retryScriptDownloads} as const;
    reportProblem({...common, path});
    for (const other of skipped) reportProblem({...common, path: other, notStarted: true});
}).catch(() => {
    // No Tauri backend.
});

export function useProblems(): Problem[] {
    return useSyncExternalStore(problemStore.subscribe, problemStore.getSnapshot);
}
