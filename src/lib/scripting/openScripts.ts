import {useEffect, useLayoutEffect, useSyncExternalStore} from "react";
import * as monaco from "monaco-editor";
import {createStore} from "@/lib/store.ts";
import {draftsVehicle, getFileState, loadDrafts, moveFileStates, removeFileStates, setFileState} from "./drafts.ts";
import {refreshLocalFolders} from "./fileTree.ts";
import {askOverwrite} from "./overwrite.ts";
import {reportProblem, resolveProblems} from "./problems.ts";
import {
    baseName,
    isWithin,
    readLocalFile,
    readVehicleFile,
    Root,
    toScriptError,
    writeLocalFile,
    writeVehicleFile,
} from "./scriptFiles.ts";
import {arrivedText, getTransfers, subscribeArrivedText, subscribeTransfers} from "./transfers.ts";
import {beforeVehicleReady, getVehicleScan, subscribeVehicleScan} from "./vehicleScan.ts";

export interface OpenFile {
    root: Root;
    path: string;
}

export interface OpenScript extends OpenFile {
    /** `arriving` shows what has been downloaded so far, read-only. */
    state: "loading" | "arriving" | "ready" | "failed";
}

/**
 * Stands in for the open script's model until it's all here. Never the entry's own, so that part
 * of a file can't be edited, kept as a draft or saved over the whole one.
 */
interface Preview {
    entry: Entry;
    model: monaco.editor.ITextModel;
    text: string;
}

interface Entry extends OpenFile {
    /** `null` until it has been read. */
    model: monaco.editor.ITextModel | null;
    failed: boolean;
    /** Opened by `reopenLast`, so it's no surprise if it's gone. */
    reopened: boolean;
    /** The vehicle's copy may have changed since it was read. */
    stale: boolean;
    /** The saved copy the model started from, or `null` if there isn't one. */
    base: string | null;
    /** The model's version that matches `base`. Undoing back to it counts as unchanged. */
    savedVersion: number | null;
    /** Where to go once the model is there. */
    line: number | null;
    saving: boolean;
    saveAgain: boolean;
}

const LAST_OPEN_KEY = "aetherius.scripting.open";
const VIEW_SAVE_DELAY = 500;

/**
 * One Monaco model per opened file, kept while the app runs so undo history survives switching
 * files and leaving the page.
 */
let entries: Entry[] = [];
let current: Entry | null = null;
let editor: monaco.editor.IStandaloneCodeEditor | null = null;
let modelCount = 0;
let preview: Preview | null = null;

/** Being renamed or moved, when the old path is already gone but `moveScripts` hasn't run yet. */
const moving = new Set<OpenFile>();

const openStore = createStore<OpenScript | null>(null);

function publish(): void {
    if (!current) return openStore.set(null);
    const {root, path, model, failed} = current;
    openStore.set({root, path, state: model ? "ready" : failed ? "failed" : preview?.entry === current ? "arriving" : "loading"});
}

const find = (root: Root, path: string) => entries.find((entry) => entry.root === root && entry.path === path);

const isChanged = (entry: Entry) => entry.model !== null && entry.model.getAlternativeVersionId() !== entry.savedVersion;

function readSaved({root, path}: OpenFile): Promise<string> {
    return root === "local" ? readLocalFile(path) : readVehicleFile(path);
}

function rememberView(): void {
    const view = editor?.getModel() && editor.getModel() === current?.model ? editor.saveViewState() : null;
    if (current && view) setFileState(current.root, current.path, {view});
}

/** Brings `preview` up to date. Returns one that's no longer needed, to dispose once it's off screen. */
function updatePreview(): Preview | null {
    const entry = current?.root === "vehicle" && !current.model && !current.failed ? current : null;
    const text = entry && arrivedText(entry.path);
    let old: Preview | null = null;
    // `null` keeps it, since the download ends just before the whole file gets here. Text that
    // doesn't continue it is a download starting over.
    if (preview && (preview.entry !== entry || (text !== null && !text.startsWith(preview.text)))) {
        old = preview;
        preview = null;
    }
    if (!entry || !text) return old;
    if (!preview) {
        preview = {entry, model: createModel(entry, text), text};
    } else if (text.length > preview.text.length) {
        const {model} = preview;
        const end = model.getFullModelRange().getEndPosition();
        model.applyEdits([{range: monaco.Range.fromPositions(end), text: text.slice(preview.text.length)}]);
        preview.text = text;
    }
    return old;
}

/** Where the user has gone in the preview of the script that's now complete, if anywhere. */
function previewView(old: Preview | null): monaco.editor.ICodeEditorViewState | null {
    if (!editor || !old || old.entry !== current || !current.model || editor.getModel() !== old.model) return null;
    const moved = editor.getScrollTop() > 0 || !editor.getPosition()?.equals({lineNumber: 1, column: 1});
    return moved ? editor.saveViewState() : null;
}

function show(): void {
    if (!editor) return;
    const old = updatePreview();
    const model = current?.model ?? preview?.model ?? null;
    if (editor.getModel() !== model) {
        const moved = previewView(old);
        editor.setModel(model);
        editor.updateOptions({
            readOnly: model !== null && model === preview?.model,
            readOnlyMessage: {value: "Still downloading"},
        });
        if (current?.model) {
            const view = moved ?? getFileState(current.root, current.path).view;
            if (view) editor.restoreViewState(view);
            goToLine();
        }
    }
    old?.model.dispose();
}

function goToLine(): void {
    if (!current?.model || !editor || current.line === null) return;
    const lineNumber = Math.min(current.line, current.model.getLineCount());
    current.line = null;
    editor.setPosition({lineNumber, column: 1});
    editor.revealLineInCenter(lineNumber);
    editor.focus();
}

function keepDraft(entry: Entry): void {
    if (!entry.model) return;
    const draft = isChanged(entry) ? {text: entry.model.getValue(), base: entry.base} : undefined;
    setFileState(entry.root, entry.path, {draft});
}

function createModel(entry: Entry, text: string): monaco.editor.ITextModel {
    // Numbered, because a renamed file's old name can be opened again. The name is there so
    // Monaco can pick the language.
    const uri = monaco.Uri.from({scheme: "inmemory", path: `/scripts/${++modelCount}/${baseName(entry.path)}`});
    return monaco.editor.createModel(text, undefined, uri);
}

function setModel(entry: Entry, text: string, base: string | null, matchesBase: boolean): void {
    const model = createModel(entry, text);
    entry.model = model;
    entry.base = base;
    entry.savedVersion = matchesBase ? model.getAlternativeVersionId() : null;
    model.onDidChangeContent(() => keepDraft(entry));
}

async function load(entry: Entry): Promise<void> {
    entry.failed = false;
    if (entry === current) publish();
    const {draft} = getFileState(entry.root, entry.path);
    if (draft) {
        setModel(entry, draft.text, draft.base, false);
    } else {
        try {
            const text = await readSaved(entry);
            if (!entries.includes(entry) || entry.model) return;
            setModel(entry, text, text, true);
            resolveProblems("open", entry.root, entry.path);
            resolveProblems("download", entry.root, entry.path);
        } catch (cause) {
            const what = entry.root === "vehicle" ? "download" : "open";
            const error = toScriptError(cause);
            if (entry.reopened && error.code === "missing") return forgetScripts(entry.root, entry.path);
            reportProblem({what, root: entry.root, path: entry.path, error, retry: () => load(entry)});
            entry.failed = true;
            if (entry === current) {
                show();
                publish();
            }
            return;
        }
    }
    if (entry === current) {
        show();
        publish();
    }
}

const isBusy = (entry: Entry) =>
    entry.saving || [...moving].some(({root, path}) => root === entry.root && isWithin(entry.path, path));

/** Takes on a changed saved copy, unless there are unsaved edits. */
async function reload(entry: Entry): Promise<void> {
    if (!entry.model || isBusy(entry) || isChanged(entry)) return;
    let text: string;
    try {
        text = await readSaved(entry);
    } catch (cause) {
        // Only when it's truly gone, and nothing was typed meanwhile.
        if (toScriptError(cause).code === "missing" && !isBusy(entry) && !isChanged(entry)) forgetScripts(entry.root, entry.path);
        return;
    }
    if (!entries.includes(entry) || isBusy(entry) || isChanged(entry) || text === entry.base) return;
    const view = entry === current ? editor?.saveViewState() : null;
    // Before the edit, whose event compares against both.
    entry.base = text;
    entry.savedVersion = null;
    entry.model.setValue(text);
    entry.savedVersion = entry.model.getAlternativeVersionId();
    keepDraft(entry);
    if (view) editor?.restoreViewState(view);
}

export function openScript(root: Root, path: string, line: number | null = null, reopened = false): void {
    rememberView();
    let entry = find(root, path);
    if (!entry) {
        entry = {
            root,
            path,
            model: null,
            failed: false,
            reopened,
            stale: false,
            base: null,
            savedVersion: null,
            line: null,
            saving: false,
            saveAgain: false,
        };
        entries.push(entry);
    }
    entry.line = line;
    current = entry;
    localStorage.setItem(LAST_OPEN_KEY, JSON.stringify({root, path, vehicle: root === "vehicle" ? draftsVehicle() : null}));
    show();
    publish();
    goToLine();
    if (entry.model) void reload(entry);
    else void load(entry);
}

/** Whether it's fine to write over the saved copy. */
async function mayReplace(entry: Entry): Promise<boolean> {
    // Its last upload was cut short, so what's there is this file's own leftover.
    if (entry.root === "vehicle" && getTransfers().marks[entry.path]?.phase === "failed") return true;
    let saved: string;
    try {
        saved = await readSaved(entry);
    } catch (cause) {
        const error = toScriptError(cause);
        if (error.code === "missing" || error.code === "notText") return true;
        throw cause;
    }
    return saved === entry.base || saved === entry.model?.getValue() || askOverwrite(entry.root, entry.path);
}

async function save(entry: Entry): Promise<void> {
    if (!entry.model) return;
    if (entry.saving) {
        entry.saveAgain = true;
        return;
    }
    const failed = entry.root === "vehicle" && getTransfers().marks[entry.path]?.phase === "failed";
    if (!isChanged(entry) && !failed) return;
    entry.saving = true;
    const what = entry.root === "vehicle" ? "upload" : "save";
    try {
        if (!(await mayReplace(entry))) return;
        const version = entry.model.getAlternativeVersionId();
        const text = entry.model.getValue();
        if (entry.root === "local") await writeLocalFile(entry.path, text);
        else await writeVehicleFile(entry.path, text, true);
        // Anything typed meanwhile still counts as changed.
        entry.base = text;
        entry.savedVersion = version;
        // Lists it again if it was deleted, before it stops being listed as unsaved.
        if (entry.root === "local") await refreshLocalFolders();
        keepDraft(entry);
        resolveProblems(what, entry.root, entry.path);
    } catch (cause) {
        entry.saveAgain = false;
        reportProblem({what, root: entry.root, path: entry.path, error: toScriptError(cause), retry: () => save(entry)});
    } finally {
        entry.saving = false;
    }
    if (entry.saveAgain) {
        entry.saveAgain = false;
        await save(entry);
    }
}

/** Runs `rename`, and if it returns true, moves what's open along with it. */
export async function moveWith(root: Root, from: string, to: string, rename: () => Promise<boolean>): Promise<boolean> {
    const move = {root, path: from};
    moving.add(move);
    try {
        if (!(await rename())) return false;
        moveScripts(root, from, to);
        return true;
    } finally {
        moving.delete(move);
    }
}

/** Keeps edits and undo history. A file already open at `to` was overwritten. */
function moveScripts(root: Root, from: string, to: string): void {
    rememberView();
    forgetModels(root, to);
    for (const entry of entries) {
        if (entry.root !== root || !isWithin(entry.path, from)) continue;
        const before = entry.path;
        entry.path = to + entry.path.slice(from.length);
        if (entry.model && before.endsWith(".lua") !== entry.path.endsWith(".lua")) {
            monaco.editor.setModelLanguage(entry.model, entry.path.endsWith(".lua") ? "lua" : "plaintext");
        }
    }
    moveFileStates(root, from, to);
    publish();
}

function forgetModels(root: Root, path: string): void {
    const gone = entries.filter((entry) => entry.root === root && isWithin(entry.path, path));
    entries = entries.filter((entry) => !gone.includes(entry));
    if (current && gone.includes(current)) {
        current = null;
        localStorage.removeItem(LAST_OPEN_KEY);
        show();
        publish();
    }
    for (const entry of gone) entry.model?.dispose();
}

/** For deleted files. Their unsaved changes go too. */
export function forgetScripts(root: Root, path: string): void {
    forgetModels(root, path);
    removeFileStates(root, path);
}

/** Call after something else may have written to a file. */
export function reloadScripts(root: Root): void {
    for (const entry of entries) {
        if (entry.root === root) void reload(entry);
    }
}

function reopenLast(root: Root): void {
    if (current) return;
    try {
        const last = JSON.parse(localStorage.getItem(LAST_OPEN_KEY) ?? "null") as (OpenFile & {vehicle: string | null}) | null;
        if (last?.root === root && last.vehicle === (root === "vehicle" ? draftsVehicle() : null)) openScript(root, last.path, null, true);
    } catch {
        // Not worth reporting.
    }
}

void loadDrafts("local", null).then(() => reopenLast("local"));

beforeVehicleReady(async (vehicle) => {
    if (vehicle === draftsVehicle()) return;
    rememberView();
    forgetModels("vehicle", "");
    await loadDrafts("vehicle", vehicle);
});

let lastRevision = 0;
function followVehicle(): void {
    const {revision, marks} = getTransfers();
    if (getVehicleScan().state !== "ready") return;
    for (const entry of entries) {
        if (entry.root !== "vehicle") continue;
        if (revision !== lastRevision) entry.stale = true;
        // Until it has been downloaded.
        if (marks[entry.path]) continue;
        if (entry.failed && entry === current) void load(entry);
        else if (entry.stale) void reload(entry);
        entry.stale = false;
    }
    lastRevision = revision;
}

subscribeTransfers(followVehicle);
subscribeArrivedText(() => {
    const before = preview;
    show();
    if (preview !== before) publish();
});
subscribeVehicleScan(() => {
    if (getVehicleScan().state !== "ready") return;
    followVehicle();
    reopenLast("vehicle");
});

window.addEventListener("focus", () => reloadScripts("local"));

/** Shows the open script in `instance` while the page is mounted. */
export function useOpenScript(instance: monaco.editor.IStandaloneCodeEditor | null): OpenScript | null {
    useEffect(() => {
        if (!instance) return;
        editor = instance;
        // A new editor starts with an empty model of its own.
        instance.setModel(null);
        const before = preview;
        show();
        if (preview !== before) publish();

        let timer: number | null = null;
        const viewChanged = () => {
            if (timer !== null) window.clearTimeout(timer);
            timer = window.setTimeout(rememberView, VIEW_SAVE_DELAY);
        };
        // `addAction` also puts "Save" in Monaco's right-click menu; there's no toolbar button.
        const disposables = [
            instance.addAction({
                id: "aetherius.save",
                label: "Save",
                keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS],
                contextMenuGroupId: "9_aetherius",
                contextMenuOrder: 1,
                run: () => {
                    if (current) void save(current);
                },
            }),
            instance.onDidChangeCursorSelection(viewChanged),
            instance.onDidScrollChange(viewChanged),
            instance.onDidChangeHiddenAreas(viewChanged),
        ];
        return () => {
            if (timer !== null) window.clearTimeout(timer);
            disposables.forEach((disposable) => disposable.dispose());
            editor = null;
        };
    }, [instance]);

    // A layout effect, because the editor is already disposed by the time other cleanups run.
    useLayoutEffect(() => rememberView, []);

    return useSyncExternalStore(openStore.subscribe, openStore.getSnapshot);
}
