/**
 * The Scripting page's half of the mock: a vehicle whose transfers take time and can be made to
 * fail. From the browser console:
 *
 *     mockScripts.fail = {code: "noReply", message: "The vehicle stopped answering"}
 *     mockScripts.slow = 5000
 *     mockScripts.connect(false)
 */
import {emit} from "@tauri-apps/api/event";
import type {ScriptError} from "@/lib/scripting/scriptFiles.ts";
import type {ArrivedText, Transfers, TransferMark} from "@/lib/scripting/transfers.ts";

type Args = Record<string, unknown>;

export const mockScripts = {
    /** Every transfer fails like this, halfway through. */
    fail: null as Partial<ScriptError> | null,
    /** Milliseconds a transfer takes. */
    slow: 600,
    /** Milliseconds a scan takes. */
    scan: 600,
    armed: true,
    connected: true,
    vehicle: "mock-vehicle",
    connect(connected: boolean): void {
        mockScripts.connected = connected;
        if (!connected) Object.assign(transfers, {marks: {}, revision: transfers.revision + 1, restartNeeded: false});
        void emit("link-status", connected ? "connected" : "disconnected");
    },
    local: new Map<string, string | null>(),
    vehicleFiles: new Map<string, string | null>(),
    /** The file list or a script changes without the page asking, as when the CLI pushes one. */
    push(path: string, text: string): void {
        mockScripts.vehicleFiles.set(path, text);
        transfers.revision++;
        publish();
    },
};

declare global {
    interface Window {
        mockScripts: typeof mockScripts;
    }
}
window.mockScripts = mockScripts;

const transfers: Transfers = {marks: {}, revision: 0, restartNeeded: false};
const missing = new Set<string>();
let turn: Promise<unknown> = Promise.resolve();

const publish = () => void emit("script-transfers", structuredClone(transfers));
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function fail(error: Partial<ScriptError>): never {
    throw {aboutFile: false, unfinished: false, ...error};
}

const exists = () => fail({code: "exists", message: "already exists there", aboutFile: true});

function mark(path: string, value: TransferMark | null): void {
    if (value) transfers.marks[path] = value;
    else delete transfers.marks[path];
    publish();
}

/** `null` is a folder. */
function list(files: Map<string, string | null>, folder: string) {
    const prefix = folder === "" ? "" : `${folder}/`;
    return [...files]
        .filter(([path]) => path !== "" && path.startsWith(prefix) && !path.slice(prefix.length).includes("/"))
        .map(([path, text]) => ({name: path.slice(prefix.length), isDir: text === null}));
}

function rename(files: Map<string, string | null>, from: string, to: string, overwrite: boolean): void {
    if (files.has(to) && (!overwrite || files.get(to) === null)) exists();
    for (const [path, text] of [...files]) {
        if (path !== from && !path.startsWith(`${from}/`)) continue;
        files.delete(path);
        files.set(to + path.slice(from.length), text);
    }
}

function remove(files: Map<string, string | null>, path: string): void {
    for (const other of [...files.keys()]) {
        if (other === path || other.startsWith(`${path}/`)) files.delete(other);
    }
}

/** As if every character were a byte. */
function sendText(path: string, percent: number): void {
    const text = mockScripts.vehicleFiles.get(path) ?? "";
    const at = (p: number) => Math.floor((text.length * Math.max(0, p)) / 100);
    const [start, end] = [at(percent - 10), at(percent)];
    void emit("script-download-text", {path, start, end, text: text.slice(start, end)} satisfies ArrivedText);
}

async function transfer(path: string, direction: "up" | "down", quick = false): Promise<void> {
    if (!mockScripts.connected) fail({code: "noVehicle", message: "No vehicle connected"});
    mark(path, {direction, phase: "waiting", percent: null});
    const run = async () => {
        for (let percent = 0; percent < 100; percent += 10) {
            mark(path, {direction, phase: "active", percent: quick ? null : percent});
            if (direction === "down") sendText(path, percent);
            await wait(mockScripts.slow / 10);
            if (!mockScripts.connected) fail({code: "linkLost", message: "The vehicle disconnected", unfinished: direction === "up" && !quick});
            if (percent >= 40 && mockScripts.fail) {
                fail({...mockScripts.fail, unfinished: direction === "up" && !quick});
            }
        }
        mark(path, null);
    };
    const own = turn.then(run);
    turn = own.catch(() => {});
    try {
        await own;
    } catch (cause) {
        if (mockScripts.connected) mark(path, quick ? null : {direction, phase: "failed", percent: null});
        throw cause;
    }
}

async function upload(path: string, text: string, overwrite: boolean): Promise<void> {
    const {vehicleFiles} = mockScripts;
    if (vehicleFiles.get(path) === null || (vehicleFiles.has(path) && !overwrite)) exists();
    if (!vehicleFiles.has(path)) {
        vehicleFiles.set(path, "");
        transfers.revision++;
    }
    await transfer(path, "up");
    vehicleFiles.set(path, text);
    missing.delete(path);
    transfers.revision++;
    transfers.restartNeeded = true;
    publish();
}

const downloading = new Map<string, Promise<void>>();

/** Joins one that's already going, like the backend. */
async function download(path: string): Promise<void> {
    if (!missing.has(path)) return;
    const own =
        downloading.get(path) ??
        transfer(path, "down")
            .then(() => void missing.delete(path))
            .finally(() => downloading.delete(path));
    downloading.set(path, own);
    await own;
}

async function downloadAll(): Promise<void> {
    for (const path of [...missing]) {
        try {
            await download(path);
        } catch (error) {
            const skipped = [...missing].filter((other) => other !== path);
            for (const other of skipped) mark(other, {direction: "down", phase: "failed", percent: null});
            void emit("script-download-failed", {path, skipped, error});
            return;
        }
    }
}

const COMMANDS: Record<string, (args: Args) => unknown> = {
    script_transfers: () => transfers,
    async scan_vehicle_scripts() {
        await wait(mockScripts.scan);
        if (mockScripts.fail) fail(mockScripts.fail);
        missing.clear();
        for (const [path, text] of mockScripts.vehicleFiles) {
            if (text === null) continue;
            missing.add(path);
            transfers.marks[path] = {direction: "down", phase: "waiting", percent: null};
        }
        transfers.revision++;
        publish();
        void downloadAll();
        return mockScripts.vehicle;
    },
    retry_script_downloads: () => void downloadAll(),
    async restart_scripts() {
        await wait(1500);
        if (mockScripts.fail) fail(mockScripts.fail);
        transfers.restartNeeded = false;
        publish();
        return [];
    },
    load_script_editor_state: ({vehicle}) => JSON.parse(localStorage.getItem(`mock.drafts.${String(vehicle)}`) ?? "{}"),
    save_script_editor_state: ({vehicle, state}) => localStorage.setItem(`mock.drafts.${String(vehicle)}`, JSON.stringify(state)),

    list_local_dir: ({path}) => list(mockScripts.local, path as string),
    read_local_file: ({path}) =>
        mockScripts.local.get(path as string) ?? fail({code: "missing", message: "doesn't exist anymore", aboutFile: true}),
    write_local_file: ({path, content}) => void mockScripts.local.set(path as string, content as string),
    create_local_file: ({path}) => (mockScripts.local.has(path as string) ? exists() : void mockScripts.local.set(path as string, "")),
    create_local_dir: ({path}) => (mockScripts.local.has(path as string) ? exists() : void mockScripts.local.set(path as string, null)),
    import_local_file({path, bytes, overwrite}) {
        if (mockScripts.local.get(path as string) === null || (mockScripts.local.has(path as string) && !overwrite)) exists();
        mockScripts.local.set(path as string, new TextDecoder().decode(new Uint8Array(bytes as number[])));
    },
    delete_local: ({path}) => remove(mockScripts.local, path as string),
    rename_local: ({oldPath, newPath, overwrite}) =>
        rename(mockScripts.local, oldPath as string, newPath as string, overwrite as boolean),

    list_vehicle_dir: ({path}) => list(mockScripts.vehicleFiles, path as string),
    async read_vehicle_file({path}) {
        await download(path as string);
        const text = mockScripts.vehicleFiles.get(path as string);
        return text ?? fail({code: "missing", message: "isn't on the vehicle anymore", aboutFile: true});
    },
    write_vehicle_file: ({path, content, overwrite}) => upload(path as string, content as string, overwrite as boolean),
    import_vehicle_file: ({path, bytes, overwrite}) =>
        upload(path as string, new TextDecoder().decode(new Uint8Array(bytes as number[])), overwrite as boolean),
    upload_to_vehicle: ({localPath, remotePath, overwrite}) =>
        upload(remotePath as string, mockScripts.local.get(localPath as string) ?? "", overwrite as boolean),
    async download_vehicle_file({remotePath, localPath, overwrite}) {
        if (mockScripts.local.has(localPath as string) && !overwrite) exists();
        await download(remotePath as string);
        mockScripts.local.set(localPath as string, mockScripts.vehicleFiles.get(remotePath as string) ?? "");
    },
    async create_vehicle_dir({path}) {
        await transfer(path as string, "up", true);
        mockScripts.vehicleFiles.set(path as string, null);
        transfers.revision++;
        publish();
    },
    async delete_vehicle({path}) {
        await transfer(path as string, "up", true);
        remove(mockScripts.vehicleFiles, path as string);
        transfers.revision++;
        publish();
    },
    async rename_vehicle({oldPath, newPath, overwrite}) {
        if (mockScripts.vehicleFiles.has(newPath as string) && !overwrite) exists();
        await transfer(oldPath as string, "up", true);
        rename(mockScripts.vehicleFiles, oldPath as string, newPath as string, overwrite as boolean);
        transfers.revision++;
        publish();
    },
};

/** `undefined` if it isn't one of the page's commands. */
export function handleScriptCommand(cmd: string, args: Args | undefined): unknown {
    const command = COMMANDS[cmd];
    return command && (command(args ?? {}) ?? null);
}
