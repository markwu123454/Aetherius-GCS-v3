import {useSyncExternalStore} from "react";
import {createStore} from "@/lib/store.ts";
import {reportProblem, resolveProblems} from "./problems.ts";
import {FsEntry, isWithin, listLocalDir, listVehicleDir, parentPath, Root, toScriptError} from "./scriptFiles.ts";
import {getTransfers, subscribeTransfers} from "./transfers.ts";
import {getVehicleScan, subscribeVehicleScan} from "./vehicleScan.ts";

export interface TreeNode {
    expanded: boolean;
    /** `null` until the first successful load. */
    children: FsEntry[] | null;
    failed: boolean;
}

export function nodeKey(root: Root, path: string): string {
    return `${root}:${path}`;
}

const NEW_NODE: TreeNode = {expanded: false, children: null, failed: false};
const isRoot = (path: string) => path === "";

const treeStore = createStore<ReadonlyMap<string, TreeNode>>(new Map());

export function getNode(root: Root, path: string): TreeNode {
    // The two roots start open.
    return treeStore.getSnapshot().get(nodeKey(root, path)) ?? {...NEW_NODE, expanded: isRoot(path)};
}

function change(root: Root, path: string, changes: Partial<TreeNode>): void {
    treeStore.update((prev) => new Map(prev).set(nodeKey(root, path), {...getNode(root, path), ...changes}));
}

/** Call after anything that changes the folder's contents. */
export async function refreshFolder(root: Root, path: string): Promise<void> {
    if (root === "vehicle" && getVehicleScan().state !== "ready") return;
    try {
        const children = root === "local" ? await listLocalDir(path) : await listVehicleDir(path);
        children.sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name));
        change(root, path, {children, failed: false});
        resolveProblems("load", root, path);
    } catch (cause) {
        const error = toScriptError(cause);
        if (error.code === "missing" && !isRoot(path)) {
            // Still shown if there are unsaved files in it.
            change(root, path, {children: [], failed: false});
            return refreshFolder(root, parentPath(path));
        }
        change(root, path, {children: null, failed: true});
        reportProblem({what: "load", root, path, error, retry: () => refreshFolder(root, path)});
    }
}

/** For changes that may have been made outside the app. */
export async function refreshLocalFolders(): Promise<void> {
    const keys = [...treeStore.getSnapshot()].filter(([key, node]) => key.startsWith("local:") && node.children).map(([key]) => key);
    await Promise.all(keys.map((key) => refreshFolder("local", key.slice(6))));
}

export function toggleFolder(root: Root, path: string): void {
    const node = getNode(root, path);
    change(root, path, {expanded: !node.expanded});
    if (!node.expanded && !node.children) void refreshFolder(root, path);
}

/** Opens a folder and everything above it. */
export function expandFolder(root: Root, path: string): void {
    for (let folder = path; ; folder = parentPath(folder)) {
        if (!getNode(root, folder).expanded) toggleFolder(root, folder);
        if (isRoot(folder)) return;
    }
}

/** Folders keep whether they're open. */
export function moveFolders(root: Root, from: string, to: string): void {
    treeStore.update((prev) => {
        const next = new Map<string, TreeNode>();
        for (const [key, node] of prev) {
            const path = key.slice(root.length + 1);
            const inside = key.startsWith(`${root}:`) && isWithin(path, from);
            next.set(inside ? nodeKey(root, to + path.slice(from.length)) : key, node);
        }
        return next;
    });
}

void refreshFolder("local", "");
window.addEventListener("focus", () => void refreshLocalFolders());

let seen: {ready: boolean; revision: number} = {ready: false, revision: 0};
function followVehicle(): void {
    const ready = getVehicleScan().state === "ready";
    const {revision} = getTransfers();
    if (ready === seen.ready && revision === seen.revision) return;
    seen = {ready, revision};
    const paths = [...treeStore.getSnapshot().keys()].filter((key) => key.startsWith("vehicle:")).map((key) => key.slice(8));
    if (ready) {
        for (const path of new Set(["", ...paths])) void refreshFolder("vehicle", path);
    } else {
        for (const path of paths) change("vehicle", path, {children: null});
    }
}

subscribeVehicleScan(followVehicle);
subscribeTransfers(followVehicle);

/**
 * Two lazy trees in one node map, keyed by `root:path`. A module store, so it's populated
 * before the page opens.
 */
export function useFileTree(): ReadonlyMap<string, TreeNode> {
    return useSyncExternalStore(treeStore.subscribe, treeStore.getSnapshot);
}
