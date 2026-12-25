import {useSyncExternalStore} from "react";
import {createStore} from "@/lib/store.ts";
import {FsEntry, listLocalDir, listVehicleDir, Root} from "./scriptFiles.ts";
import {getVehicleScriptSync, subscribeVehicleScriptSync} from "./useVehicleScriptSync.ts";

export interface TreeNode {
    expanded: boolean;
    /** `null` until the first successful load. */
    children: FsEntry[] | null;
    loading: boolean;
    error: string | null;
}

export function nodeKey(root: Root, path: string): string {
    return `${root}:${path}`;
}

function message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

export interface FileTree {
    nodes: Map<string, TreeNode>;
    /** Fetches children on first expand. */
    toggle: (root: Root, path: string) => void;
    /**
     * Call after anything that changes the folder's contents; keeps the rest of the tree's
     * state.
     */
    refresh: (root: Root, path: string) => void;
}

const treeStore = createStore<Map<string, TreeNode>>(new Map());

async function load(root: Root, path: string): Promise<void> {
    const key = nodeKey(root, path);
    treeStore.update((prev) => {
        const next = new Map(prev);
        next.set(key, {expanded: true, children: prev.get(key)?.children ?? null, loading: true, error: null});
        return next;
    });
    try {
        const children = root === "local" ? await listLocalDir(path) : await listVehicleDir(path);
        children.sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name));
        treeStore.update((prev) => new Map(prev).set(key, {expanded: true, children, loading: false, error: null}));
    } catch (err) {
        treeStore.update((prev) => new Map(prev).set(key, {expanded: true, children: null, loading: false, error: message(err)}));
    }
}

function toggle(root: Root, path: string): void {
    const key = nodeKey(root, path);
    const existing = treeStore.getSnapshot().get(key);
    if (existing?.expanded) {
        treeStore.update((prev) => new Map(prev).set(key, {...existing, expanded: false}));
    } else if (existing?.children) {
        treeStore.update((prev) => new Map(prev).set(key, {...existing, expanded: true}));
    } else {
        void load(root, path);
    }
}

function refresh(root: Root, path: string): void {
    void load(root, path);
}

function clearVehicleNodes(): void {
    treeStore.update((prev) => {
        const next = new Map(prev);
        for (const key of next.keys()) {
            if (key.startsWith("vehicle:")) next.delete(key);
        }
        return next;
    });
}

void load("local", "");

// Follows the mirror's `ready`, not the connection, since the vehicle side can't be listed
// until it has synced. Vehicle nodes are dropped when the mirror goes away.
let wasReady = false;
subscribeVehicleScriptSync(() => {
    const ready = getVehicleScriptSync().ready;
    if (ready === wasReady) return;
    wasReady = ready;
    if (ready) {
        void load("vehicle", "");
    } else {
        clearVehicleNodes();
    }
});

/**
 * Two lazy trees in one node map, keyed by `root:path`. A module store, so it's populated
 * before the page opens.
 */
export function useFileTree(): FileTree {
    const nodes = useSyncExternalStore(treeStore.subscribe, treeStore.getSnapshot);
    return {nodes, toggle, refresh};
}
