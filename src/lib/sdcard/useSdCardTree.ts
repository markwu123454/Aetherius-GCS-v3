import {useCallback, useEffect, useState} from "react";
import {FsEntry, listSdcardDir} from "./sdcardFiles.ts";

export interface TreeNode {
    expanded: boolean;
    /** `null` until the first successful load. */
    children: FsEntry[] | null;
    loading: boolean;
    error: string | null;
}

export interface SdCardTree {
    nodes: Map<string, TreeNode>;
    /** Fetches children on first expand. */
    toggle: (path: string) => void;
    /** Call after anything that changes the folder's contents. */
    refresh: (path: string) => void;
}

function message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

export function useSdCardTree(folder: string | null): SdCardTree {
    const [nodes, setNodes] = useState<Map<string, TreeNode>>(new Map());

    const load = useCallback(
        async (path: string) => {
            if (!folder) return;
            setNodes((prev) => new Map(prev).set(path, {expanded: true, children: prev.get(path)?.children ?? null, loading: true, error: null}));
            try {
                const children = await listSdcardDir(folder, path);
                children.sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name));
                setNodes((prev) => new Map(prev).set(path, {expanded: true, children, loading: false, error: null}));
            } catch (err) {
                setNodes((prev) => new Map(prev).set(path, {expanded: true, children: null, loading: false, error: message(err)}));
            }
        },
        [folder],
    );

    useEffect(() => {
        setNodes(new Map());
        if (folder) void load("");
        // `load` already depends on `folder`.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [folder]);

    const toggle = (path: string) => {
        const existing = nodes.get(path);
        if (existing?.expanded) {
            setNodes((prev) => new Map(prev).set(path, {...existing, expanded: false}));
        } else if (existing?.children) {
            setNodes((prev) => new Map(prev).set(path, {...existing, expanded: true}));
        } else {
            void load(path);
        }
    };

    const refresh = (path: string) => void load(path);

    return {nodes, toggle, refresh};
}
