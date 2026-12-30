import {getFileState} from "./drafts.ts";
import {getNode, moveFolders, refreshFolder} from "./fileTree.ts";
import {forgetScripts, moveWith, openScript, reloadScripts} from "./openScripts.ts";
import {askIfExists} from "./overwrite.ts";
import {Attempt, reportProblem, resolveProblems} from "./problems.ts";
import {
    baseName,
    createLocalDir,
    createLocalFile,
    createVehicleDir,
    deleteLocal,
    deleteVehicle,
    downloadFromVehicle,
    importLocalFile,
    importVehicleFile,
    joinPath,
    parentPath,
    readLocalFile,
    readVehicleFile,
    renameLocal,
    renameVehicle,
    Root,
    ScriptError,
    toScriptError,
    uploadToVehicle,
} from "./scriptFiles.ts";
import {getVehicleScan, subscribeVehicleScan} from "./vehicleScan.ts";

/** Far above any script, and low enough that a log dropped by mistake can't lock up the app. */
const MAX_IMPORT_MB = 16;

export interface TreeItem {
    root: Root;
    path: string;
    isDir: boolean;
}

type Write = (overwrite: boolean) => Promise<void>;

const known = (root: Root, path: string) => getNode(root, parentPath(path)).children?.find((entry) => entry.name === baseName(path));

/** Has unsaved changes but no saved copy, for example because it was deleted elsewhere. */
export function isDraftOnly(root: Root, path: string): boolean {
    return getNode(root, parentPath(path)).children !== null && !known(root, path);
}

const fileError = (code: string, message: string): ScriptError => ({code, message, aboutFile: true, unfinished: false});

/** Reports what goes wrong. Returns whether it worked. */
async function attempt(what: Attempt, root: Root, path: string, run: () => Promise<boolean | void>, again = run): Promise<boolean> {
    try {
        if ((await run()) === false) return false;
        resolveProblems(what, root, path);
        return true;
    } catch (cause) {
        const retry = () => attempt(what, root, path, again).then(() => {});
        reportProblem({what, root, path, error: toScriptError(cause), retry});
        return false;
    }
}

/** Asks before replacing a file. A folder can't be replaced, so there's nothing to ask. */
async function write(what: Attempt, item: {root: Root; path: string}, to: {root: Root; path: string}, run: Write): Promise<void> {
    const finish = async (writing: Promise<boolean | void>) => {
        if ((await writing) === false) return false;
        void refreshFolder(to.root, parentPath(to.path));
        reloadScripts(to.root);
    };
    await attempt(
        what,
        item.root,
        item.path,
        () => finish(known(to.root, to.path)?.isDir ? run(false) : askIfExists(to.root, to.path, run)),
        // By now it's either been asked, or what's there is a leftover of this same file.
        () => finish(run(true)),
    );
}

const bytesOf = (text: string) => Array.from(new TextEncoder().encode(text));

function importer(root: Root, path: string, bytes: number[]): Write {
    const run = root === "local" ? importLocalFile : importVehicleFile;
    return (overwrite) => run(path, bytes, overwrite);
}

export async function createItem(root: Root, path: string, isDir: boolean): Promise<void> {
    const created = await attempt("create", root, path, () => {
        if (isDir) return root === "local" ? createLocalDir(path) : createVehicleDir(path);
        return root === "local" ? createLocalFile(path) : importVehicleFile(path, [], false);
    });
    if (!created) return;
    void refreshFolder(root, parentPath(path));
    if (!isDir) openScript(root, path);
}

export async function deleteItem({root, path, isDir}: TreeItem): Promise<void> {
    const deleted =
        isDraftOnly(root, path) ||
        (await attempt("delete", root, path, () => (root === "local" ? deleteLocal(path) : deleteVehicle(path, isDir))));
    if (!deleted) return;
    forgetScripts(root, path);
    void refreshFolder(root, parentPath(path));
}

/** "name.ext" -> "name copy.ext", "name copy 2.ext", ... */
function duplicatePath(root: Root, path: string): string {
    const name = baseName(path);
    const dot = name.lastIndexOf(".");
    const base = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : "";
    for (let n = 1; ; n++) {
        const candidate = joinPath(parentPath(path), `${base} copy${n > 1 ? ` ${n}` : ""}${ext}`);
        if (!known(root, candidate) && !getFileState(root, candidate).draft) return candidate;
    }
}

/** Returns the copy's path, or `null` if it failed. */
export async function duplicateFile(root: Root, path: string): Promise<string | null> {
    const copy = duplicatePath(root, path);
    const done = await attempt("duplicate", root, path, async () => {
        const read = root === "local" ? readLocalFile : readVehicleFile;
        const text = isDraftOnly(root, path) ? (getFileState(root, path).draft?.text ?? "") : await read(path);
        await importer(root, copy, bytesOf(text))(false);
    });
    void refreshFolder(root, parentPath(path));
    return done ? copy : null;
}

interface Move extends TreeItem {
    to: string;
}

let undoStack: Move[] = [];
let redoStack: Move[] = [];

// The next vehicle has files of its own.
subscribeVehicleScan(() => {
    if (getVehicleScan().state !== "disconnected") return;
    undoStack = undoStack.filter((move) => move.root !== "vehicle");
    redoStack = redoStack.filter((move) => move.root !== "vehicle");
});

async function rename(what: "rename" | "move", {root, path: from, isDir, to}: Move): Promise<boolean> {
    try {
        const run = root === "local" ? renameLocal : renameVehicle;
        const moved = await moveWith(root, from, to, async () => {
            if (isDraftOnly(root, from)) {
                if (known(root, to)) throw fileError("exists", "already exists there");
                return true;
            }
            if (isDir || known(root, to)?.isDir) {
                await run(from, to, false);
                return true;
            }
            return askIfExists(root, to, (overwrite) => run(from, to, overwrite));
        });
        if (!moved) return false;
        moveFolders(root, from, to);
        resolveProblems(what, root, from);
        return true;
    } catch (cause) {
        const error = toScriptError(cause);
        // These are about the new name.
        const path = ["exists", "badName", "longPath"].includes(error.code) ? to : from;
        reportProblem({what, root, path, error, retry: () => rename(what, {root, path: from, isDir, to}).then(() => {})});
        return false;
    } finally {
        void refreshFolder(root, parentPath(from));
        void refreshFolder(root, parentPath(to));
    }
}

async function renameAndRemember(what: "rename" | "move", move: Move): Promise<void> {
    if (!(await rename(what, move))) return;
    undoStack.push(move);
    redoStack = [];
}

export function renameItem(item: TreeItem, name: string): Promise<void> {
    return renameAndRemember("rename", {...item, to: joinPath(parentPath(item.path), name)});
}

export async function undoMove(): Promise<void> {
    const move = undoStack.pop();
    if (move && (await rename("move", {...move, path: move.to, to: move.path}))) redoStack.push(move);
}

export async function redoMove(): Promise<void> {
    const move = redoStack.pop();
    if (move && (await rename("move", move))) undoStack.push(move);
}

export function canDropItem(item: TreeItem, root: Root, dir: string): boolean {
    if (item.root !== root) return !item.isDir;
    const intoItself = item.isDir && (dir === item.path || dir.startsWith(`${item.path}/`));
    return parentPath(item.path) !== dir && !intoItself;
}

/** Moves within a root. Across roots it copies, leaving the original. */
export async function dropItem(item: TreeItem, root: Root, dir: string): Promise<void> {
    if (!canDropItem(item, root, dir)) return;
    const to = {root, path: joinPath(dir, baseName(item.path))};
    if (item.root === root) return renameAndRemember("move", {...item, to: to.path});
    const text = isDraftOnly(item.root, item.path) ? getFileState(item.root, item.path).draft?.text : undefined;
    if (text !== undefined) return write(root === "vehicle" ? "upload" : "copy", to, to, importer(root, to.path, bytesOf(text)));
    if (root === "vehicle") return write("upload", to, to, (overwrite) => uploadToVehicle(item.path, to.path, overwrite));
    return write("copy", item, to, (overwrite) => downloadFromVehicle(item.path, to.path, overwrite));
}

export interface DroppedFile {
    file: File;
    isDir: boolean;
}

/** All at once, so everything waiting to upload shows it. The backend takes them in turn. */
export async function importFiles(root: Root, dir: string, files: DroppedFile[]): Promise<void> {
    const what = root === "vehicle" ? "upload" : "copy";
    await Promise.all(
        files.map(async ({file, isDir}) => {
            const to = {root, path: joinPath(dir, file.name)};
            const refuse = (error: ScriptError) => reportProblem({what, ...to, error});
            if (isDir) return refuse(fileError("folder", "is a folder"));
            if (file.size > MAX_IMPORT_MB * 1024 * 1024) return refuse(fileError("tooBig", `is larger than ${MAX_IMPORT_MB} MB`));
            let bytes: number[];
            try {
                bytes = Array.from(new Uint8Array(await file.arrayBuffer()));
            } catch {
                return refuse(fileError("unreadable", "couldn't be read"));
            }
            await write(what, to, to, importer(root, to.path, bytes));
        }),
    );
}
