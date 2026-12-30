import {useSyncExternalStore} from "react";
import {invoke} from "@tauri-apps/api/core";
import type * as monaco from "monaco-editor";
import {createStore} from "@/lib/store.ts";
import {requireBackend} from "@/lib/vehicle/connection.ts";
import {reportProblem, resolveProblems} from "./problems.ts";
import {isWithin, Root, toScriptError} from "./scriptFiles.ts";

export interface Draft {
    text: string;
    /** The saved copy it was started from, or `null` if there was none. */
    base: string | null;
}

interface FileState {
    draft?: Draft;
    /** Cursor, selection, scroll and folding. */
    view?: monaco.editor.ICodeEditorViewState;
}

interface Owner {
    /** `null` for this computer's scripts. `undefined` until loaded, when nothing may be saved. */
    vehicle: string | null | undefined;
    files: Map<string, FileState>;
    timer: number | null;
    /** Writes go one after another, so an older one can't land last. */
    writing: Promise<void>;
}

const SAVE_DELAY = 300;

const owners: Record<Root, Owner> = {
    local: {vehicle: undefined, files: new Map(), timer: null, writing: Promise.resolve()},
    vehicle: {vehicle: undefined, files: new Map(), timer: null, writing: Promise.resolve()},
};

/** Paths with unsaved changes. Replaced only when that changes, not on every keystroke. */
const draftPaths = createStore<Record<Root, ReadonlySet<string>>>({local: new Set(), vehicle: new Set()});

function updatePaths(root: Root): void {
    const next = new Set([...owners[root].files].filter(([, state]) => state.draft).map(([path]) => path));
    const before = draftPaths.getSnapshot()[root];
    if (next.size !== before.size || [...next].some((path) => !before.has(path))) {
        draftPaths.update((prev) => ({...prev, [root]: next}));
    }
}

function flush(root: Root): Promise<void> {
    const owner = owners[root];
    if (owner.timer === null) return owner.writing;
    window.clearTimeout(owner.timer);
    owner.timer = null;
    const {vehicle} = owner;
    if (vehicle === undefined) return owner.writing;
    const state = Object.fromEntries(owner.files);
    owner.writing = owner.writing.then(async () => {
        try {
            requireBackend();
            await invoke<void>("save_script_editor_state", {vehicle, state});
            resolveProblems("keepDraft", root, "");
        } catch (cause) {
            reportProblem({what: "keepDraft", root, path: "", error: toScriptError(cause)});
        }
    });
    return owner.writing;
}

function changed(root: Root): void {
    const owner = owners[root];
    updatePaths(root);
    if (owner.vehicle !== undefined && owner.timer === null) {
        owner.timer = window.setTimeout(() => void flush(root), SAVE_DELAY);
    }
}

for (const event of ["pagehide", "blur"]) {
    window.addEventListener(event, () => {
        void flush("local");
        void flush("vehicle");
    });
}

/** Swaps in the drafts of `vehicle`, or of this computer for `null`. */
export async function loadDrafts(root: Root, vehicle: string | null): Promise<void> {
    const owner = owners[root];
    await flush(root);
    owner.vehicle = undefined;
    owner.files = new Map();
    try {
        requireBackend();
        const state = await invoke<Record<string, FileState> | null>("load_script_editor_state", {vehicle});
        owner.files = new Map([...Object.entries(state ?? {}), ...owner.files]);
        owner.vehicle = vehicle;
    } catch (cause) {
        // Left unloaded, so what's on disk isn't replaced.
        reportProblem({what: "keepDraft", root, path: "", error: toScriptError(cause)});
    }
    updatePaths(root);
}

/** The vehicle whose drafts are loaded, which stays after it disconnects. */
export function draftsVehicle(): string | null | undefined {
    return owners.vehicle.vehicle;
}

export function getFileState(root: Root, path: string): FileState {
    return owners[root].files.get(path) ?? {};
}

export function setFileState(root: Root, path: string, change: FileState): void {
    const {files} = owners[root];
    const next = {...files.get(path), ...change};
    if (next.draft || next.view) files.set(path, next);
    else files.delete(path);
    changed(root);
}

export function moveFileStates(root: Root, from: string, to: string): void {
    const {files} = owners[root];
    removeFileStates(root, to);
    for (const [path, state] of [...files]) {
        if (!isWithin(path, from)) continue;
        files.delete(path);
        files.set(to + path.slice(from.length), state);
    }
    changed(root);
}

export function removeFileStates(root: Root, path: string): void {
    const {files} = owners[root];
    for (const other of [...files.keys()]) {
        if (isWithin(other, path)) files.delete(other);
    }
    changed(root);
}

export function useDraftPaths(): Record<Root, ReadonlySet<string>> {
    return useSyncExternalStore(draftPaths.subscribe, draftPaths.getSnapshot);
}
