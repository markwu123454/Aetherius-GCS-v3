import {CSSProperties, DragEvent, ReactNode, useEffect, useRef, useState} from "react";
import {startDrag} from "@crabnebula/tauri-plugin-drag";
import {resolveResource} from "@tauri-apps/api/path";
import {revealItemInDir} from "@tauri-apps/plugin-opener";
import {ChevronDown, ChevronRight, DocumentBlank, Folder, Script} from "@carbon/icons-react";
import ContextMenu, {ContextMenuPosition} from "@/components/ContextMenu.tsx";
import Modal from "@/components/Modal.tsx";
import {MenuItem} from "@/components/topmenu/AppMenu.tsx";
import {useDraftPaths} from "@/lib/scripting/drafts.ts";
import {
    canDropItem,
    createItem,
    deleteItem,
    dropItem,
    duplicateFile,
    importFiles,
    redoMove,
    renameItem,
    TreeItem,
    undoMove,
} from "@/lib/scripting/fileActions.ts";
import {expandFolder, getNode, nodeKey, refreshFolder, toggleFolder, useFileTree} from "@/lib/scripting/fileTree.ts";
import {OpenFile, openScript} from "@/lib/scripting/openScripts.ts";
import {absoluteLocalPath, absoluteVehiclePath, baseName, FsEntry, joinPath, parentPath, Root} from "@/lib/scripting/scriptFiles.ts";
import {useTransfers} from "@/lib/scripting/transfers.ts";
import {scanVehicle, useVehicleScan} from "@/lib/scripting/vehicleScan.ts";
import FileMark, {markFor, MarkSources} from "./FileMark.tsx";

/** Resolved once; every dragged-out file shows the generic app icon. */
let dragIcon: Promise<string> | null = null;
function resolveDragIcon(): Promise<string> {
    if (!dragIcon) dragIcon = resolveResource("icons/32x32.png");
    return dragIcon;
}

function fileIcon(name: string) {
    const ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
    if (ext === "lua") return Script;
    return DocumentBlank;
}

const absolutePath = ({root, path}: OpenFile) => (root === "local" ? absoluteLocalPath(path) : absoluteVehiclePath(path));

const indent = (depth: number): CSSProperties => ({paddingLeft: `${depth * 14 + 8}px`});

/** Files with unsaved changes stay listed after their saved copy is gone. */
function withDrafts(entries: FsEntry[], folder: string, drafts: ReadonlySet<string>): FsEntry[] {
    const all = [...entries];
    for (const path of drafts) {
        if (folder !== "" && !path.startsWith(`${folder}/`)) continue;
        const [name, ...rest] = path.slice(folder === "" ? 0 : folder.length + 1).split("/");
        if (!all.some((entry) => entry.name === name)) all.push({name, isDir: rest.length > 0});
    }
    if (all.length === entries.length) return entries;
    return all.sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name));
}

interface InlineInputProps {
    initial: string;
    onSubmit: (name: string) => void;
    onCancel: () => void;
    /** Leaves the extension unselected on focus, as OS file explorers do. */
    selectBaseName?: boolean;
}

function InlineInput({initial, onSubmit, onCancel, selectBaseName}: InlineInputProps) {
    const [value, setValue] = useState(initial);
    return (
        <input
            autoFocus
            type="text"
            value={value}
            onChange={(event) => setValue(event.target.value)}
            onFocus={(event) => {
                const dot = initial.lastIndexOf(".");
                if (selectBaseName && dot > 0) event.target.setSelectionRange(0, dot);
                else event.target.select();
            }}
            onClick={(event) => event.stopPropagation()}
            onBlur={() => (value.trim() ? onSubmit(value.trim()) : onCancel())}
            onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key === "Enter") {
                    event.preventDefault();
                    if (value.trim()) onSubmit(value.trim());
                    else onCancel();
                } else if (event.key === "Escape") {
                    onCancel();
                }
            }}
            className="h-6 w-full border border-border-strong bg-background px-1 font-mono text-label text-text-primary focus-visible:outline-none"
        />
    );
}

type CreateKind = "file" | "folder" | "lua";

interface RowCtx {
    selected: OpenFile | null;
    marks: MarkSources;
    /** The `data-drop-key` under the mouse. */
    dropKey: string | null;
    creating: {root: Root; dir: string; kind: CreateKind} | null;
    renaming: OpenFile | null;
    setCreating: (creating: RowCtx["creating"]) => void;
    setRenaming: (item: OpenFile | null) => void;
    setDeleting: (item: TreeItem) => void;
    openMenu: (position: ContextMenuPosition, items: MenuItem[]) => void;
    dragOut: (item: TreeItem) => void;
}

/** Where a drop lands, read back by `FileTree`'s drag handlers. */
function dropTarget(key: string, root: Root, dir: string) {
    return {"data-drop-key": key, "data-drop-root": root, "data-drop-dir": dir};
}

const DROP_HIGHLIGHT = "bg-state-info/18 outline outline-1 outline-state-info -outline-offset-1";

interface NoteProps {
    depth: number;
    text: string;
    onRetry?: () => void;
    highlighted?: boolean;
    target?: ReturnType<typeof dropTarget>;
}

/** In place of a folder's files. */
function Note({depth, text, onRetry, highlighted, target}: NoteProps) {
    return (
        <div
            {...target}
            style={indent(depth)}
            className={["flex items-center gap-1.5 py-1 pr-3 text-label text-text-helper", highlighted ? DROP_HIGHLIGHT : ""].join(" ")}
        >
            <span className="w-3 shrink-0"/>
            <span className="w-4 shrink-0"/>
            <span>{text}</span>
            {onRetry && (
                <button type="button" onClick={onRetry} className="ml-0.5 text-state-info underline">
                    Retry
                </button>
            )}
        </div>
    );
}

interface RowProps extends TreeItem {
    ctx: RowCtx;
    depth: number;
    /** Replaces the folder's contents. */
    note?: ReactNode;
}

function Row({ctx, root, path, isDir, depth, note}: RowProps) {
    const isRoot = path === "";
    const name = isRoot ? root : baseName(path);
    const key = nodeKey(root, path);
    const node = getNode(root, path);
    const expanded = isDir && node.expanded;
    const isSelected = !isDir && ctx.selected?.root === root && ctx.selected.path === path;
    const isRenaming = ctx.renaming?.root === root && ctx.renaming.path === path;
    const paddingLeft = indent(depth).paddingLeft;
    const Icon = isDir ? Folder : fileIcon(name);
    const Chevron = expanded ? ChevronDown : ChevronRight;
    // Inside a folder, or next to a file.
    const targetDir = isDir ? path : parentPath(path);
    const children = node.children && withDrafts(node.children, path, ctx.marks.drafts[root]);
    const creating = ctx.creating?.root === root && ctx.creating.dir === path ? ctx.creating : null;

    const activate = () => {
        if (isDir) toggleFolder(root, path);
        else openScript(root, path);
    };

    const create = (kind: CreateKind) => () => {
        expandFolder(root, targetDir);
        ctx.setCreating({root, dir: targetDir, kind});
    };

    const submitCreate = (entered: string) => {
        if (!creating) return;
        ctx.setCreating(null);
        const isLua = creating.kind === "lua" && !entered.toLowerCase().endsWith(".lua");
        void createItem(root, joinPath(path, isLua ? `${entered}.lua` : entered), creating.kind === "folder");
    };

    const submitRename = (entered: string) => {
        ctx.setRenaming(null);
        if (entered !== name) void renameItem({root, path, isDir}, entered);
    };

    const menuItems: MenuItem[] = [
        {label: "New File", action: create("file")},
        {label: "New Folder", action: create("folder")},
        {label: "New Lua Script", action: create("lua")},
    ];
    if (!isRoot) {
        menuItems.push(
            {label: "Rename", action: () => ctx.setRenaming({root, path}), separatorBefore: true},
            {label: "Delete", action: () => ctx.setDeleting({root, path, isDir})},
        );
        if (!isDir) {
            menuItems.push({
                label: "Duplicate",
                action: () => void duplicateFile(root, path).then((copy) => copy && ctx.setRenaming({root, path: copy})),
            });
        }
        // For `/vehicle`, "reveal" opens the app's copy.
        menuItems.push(
            {label: "Copy Relative Path", action: () => void navigator.clipboard?.writeText(path), separatorBefore: true},
            {
                label: "Copy Absolute Path",
                action: () => void absolutePath({root, path}).then((abs) => navigator.clipboard?.writeText(abs)),
            },
            {
                label: root === "local" ? "Reveal in File Explorer" : "Reveal in File Explorer (cached copy)",
                action: () => void absolutePath({root, path}).then((abs) => revealItemInDir(abs)),
            },
        );
    }

    return (
        <div>
            <div
                role="button"
                tabIndex={0}
                aria-current={isSelected}
                aria-expanded={isDir ? expanded : undefined}
                draggable={!isRenaming && !isRoot}
                data-row-key={key}
                {...dropTarget(key, root, targetDir)}
                style={{paddingLeft}}
                onClick={activate}
                onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        activate();
                    } else if (!isRoot && event.key === "F2") {
                        event.preventDefault();
                        ctx.setRenaming({root, path});
                    } else if (!isRoot && event.key === "Delete") {
                        event.preventDefault();
                        ctx.setDeleting({root, path, isDir});
                    } else if (isDir && (event.key === "ArrowRight" || event.key === "ArrowLeft")) {
                        event.preventDefault();
                        if (expanded === (event.key === "ArrowLeft")) toggleFolder(root, path);
                    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                        event.preventDefault();
                        const container = event.currentTarget.closest("[data-scripting-tree]");
                        const rows = Array.from(container?.querySelectorAll<HTMLElement>("[data-row-key]") ?? []);
                        const index = rows.indexOf(event.currentTarget);
                        rows[index + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
                    }
                }}
                onContextMenu={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    // Not while there's something else in place of its files.
                    if (!note) ctx.openMenu({x: event.clientX, y: event.clientY}, menuItems);
                }}
                onDragStart={(event) => {
                    event.preventDefault();
                    ctx.dragOut({root, path, isDir});
                }}
                className={[
                    "flex w-full cursor-pointer items-center gap-1.5 py-1 pr-3 text-left text-label whitespace-nowrap",
                    ctx.dropKey === key
                        ? `${DROP_HIGHLIGHT} text-text-primary`
                        : isSelected
                          ? "bg-background text-text-primary"
                          : "text-text-secondary hover:bg-layer-hover-01 hover:text-text-primary",
                ].join(" ")}
            >
                <span className="pointer-events-none w-3 shrink-0 text-text-helper">{isDir && <Chevron size={12}/>}</span>
                <Icon size={16} className="pointer-events-none shrink-0 text-text-helper"/>
                {isRenaming ? (
                    <InlineInput initial={name} onSubmit={submitRename} onCancel={() => ctx.setRenaming(null)} selectBaseName={!isDir}/>
                ) : (
                    <>
                        <span className={["pointer-events-none min-w-0 flex-1 truncate", isRoot ? "" : "font-mono"].join(" ")}>{name}</span>
                        {!expanded && <FileMark mark={markFor(ctx.marks, root, path, isDir)}/>}
                    </>
                )}
            </div>

            {expanded && note}
            {expanded && !note && creating && (
                <div style={indent(depth + 1)} className="flex items-center gap-1.5 py-0.5 pr-3">
                    <span className="w-3 shrink-0"/>
                    <span className="w-4 shrink-0"/>
                    <InlineInput
                        initial={creating.kind === "folder" ? "New Folder" : creating.kind === "lua" ? "script" : "new_file.lua"}
                        onSubmit={submitCreate}
                        onCancel={() => ctx.setCreating(null)}
                        selectBaseName={creating.kind !== "folder"}
                    />
                </div>
            )}
            {expanded && !note && node.failed && (
                <Note depth={depth + 1} text="Not loaded" onRetry={() => void refreshFolder(root, path)}/>
            )}
            {expanded && !note && children?.length === 0 && !creating && (
                <Note
                    depth={depth + 1}
                    text="Empty"
                    highlighted={ctx.dropKey === `${key}/`}
                    target={dropTarget(`${key}/`, root, path)}
                />
            )}
            {expanded &&
                !note &&
                children?.map((entry) => (
                    <Row
                        key={entry.name}
                        ctx={ctx}
                        root={root}
                        path={joinPath(path, entry.name)}
                        isDir={entry.isDir}
                        depth={depth + 1}
                    />
                ))}
        </div>
    );
}

const VEHICLE_NOTES = {disconnected: "Not connected", scanning: "Scanning", failed: "Not scanned"};

/**
 * Two lazy trees, `/local` and `/vehicle`. Dragging within a root moves; across roots copies.
 * Dropping on a file means next to it.
 */
export default function FileTree({selected, width}: {selected: OpenFile | null; width: number}) {
    useFileTree();
    const {marks} = useTransfers();
    const drafts = useDraftPaths();
    const scan = useVehicleScan();
    const [dropKey, setDropKey] = useState<string | null>(null);
    const [menu, setMenu] = useState<(ContextMenuPosition & {items: MenuItem[]}) | null>(null);
    const [creating, setCreating] = useState<RowCtx["creating"]>(null);
    const [renaming, setRenaming] = useState<OpenFile | null>(null);
    const [deleting, setDeleting] = useState<TreeItem | null>(null);
    const leaveTimer = useRef<number | undefined>(undefined);
    /** One of our own rows, being dragged. The browser only sees files from the OS. */
    const ownDrag = useRef<TreeItem | null>(null);

    useEffect(() => () => window.clearTimeout(leaveTimer.current), []);

    /**
     * A native OS drag, so files can land in Explorer. It replaces the browser's, so a drop back
     * on the tree arrives as files and is recognized through `ownDrag`.
     */
    const dragOut = async (item: TreeItem) => {
        // Late enough for a drop here to be handled first.
        const ended = () => window.setTimeout(() => ownDrag.current === item && (ownDrag.current = null), 500);
        ownDrag.current = item;
        try {
            const [path, icon] = await Promise.all([absolutePath(item), resolveDragIcon()]);
            await startDrag({item: [path], icon}, ended);
        } catch {
            // Best effort.
            ended();
        }
    };

    const targetOf = (event: DragEvent) => {
        const {dropKey: key, dropRoot, dropDir: dir} =
            (event.target as Element).closest<HTMLElement>("[data-drop-key]")?.dataset ?? {};
        const root = dropRoot as Root | undefined;
        if (key === undefined || root === undefined || dir === undefined) return null;
        if (root === "vehicle" && scan.state !== "ready") return null;
        if (ownDrag.current && !canDropItem(ownDrag.current, root, dir)) return null;
        return {key, root, dir};
    };

    const onDragOver = (event: DragEvent) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        // Also over places that take nothing, or a drop would open the file in place of the app.
        event.preventDefault();
        window.clearTimeout(leaveTimer.current);
        const target = targetOf(event);
        event.dataTransfer.dropEffect = target ? "copy" : "none";
        setDropKey(target?.key ?? null);
    };

    const onDrop = (event: DragEvent) => {
        event.preventDefault();
        window.clearTimeout(leaveTimer.current);
        setDropKey(null);
        const target = targetOf(event);
        const own = ownDrag.current;
        ownDrag.current = null;
        if (!target) return;
        const files = Array.from(event.dataTransfer.items)
            .map((item) => ({file: item.getAsFile(), isDir: item.webkitGetAsEntry?.()?.isDirectory ?? false}))
            .flatMap(({file, isDir}) => (file ? [{file, isDir}] : []));
        if (own && files.some(({file}) => file.name === baseName(own.path))) void dropItem(own, target.root, target.dir);
        else void importFiles(target.root, target.dir, files);
    };

    const ctx: RowCtx = {
        selected,
        marks: {transfers: marks, drafts},
        dropKey,
        creating,
        renaming,
        setCreating,
        setRenaming,
        setDeleting,
        openMenu: (position, items) => setMenu({...position, items}),
        dragOut: (item) => void dragOut(item),
    };

    return (
        <>
            <div
                data-scripting-tree
                style={{width}}
                className="flex h-full shrink-0 flex-col overflow-x-hidden overflow-y-auto bg-layer-01"
                onContextMenu={(event) => event.preventDefault()}
                onDragEnter={onDragOver}
                onDragOver={onDragOver}
                onDragLeave={(event) => {
                    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
                    // Delayed, because native drags can deliver a stray `dragleave`, which would
                    // flicker.
                    window.clearTimeout(leaveTimer.current);
                    leaveTimer.current = window.setTimeout(() => setDropKey(null), 100);
                }}
                onDrop={onDrop}
                onKeyDown={(event) => {
                    if (!event.ctrlKey && !event.metaKey) return;
                    const key = event.key.toLowerCase();
                    if (key !== "z" && key !== "y") return;
                    event.preventDefault();
                    void (key === "y" || event.shiftKey ? redoMove() : undoMove());
                }}
            >
                <Row ctx={ctx} root="local" path="" isDir depth={0}/>
                {/* The space below the files counts as the vehicle's top folder. */}
                <div {...dropTarget(nodeKey("vehicle", ""), "vehicle", "")} className="mt-2 flex-auto shrink-0 border-t border-border-subtle">
                    <Row
                        ctx={ctx}
                        root="vehicle"
                        path=""
                        isDir
                        depth={0}
                        note={
                            scan.state === "ready" ? undefined : (
                                <Note
                                    depth={1}
                                    text={VEHICLE_NOTES[scan.state]}
                                    onRetry={scan.state === "failed" ? () => void scanVehicle() : undefined}
                                />
                            )
                        }
                    />
                </div>
                {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)}/>}
            </div>

            {deleting && (
                <Modal title="Delete?" onClose={() => setDeleting(null)}>
                    <p className="mb-4 text-label text-text-secondary">
                        Delete <span className="font-mono text-text-primary">{deleting.path}</span>
                        {deleting.isDir ? " and everything inside it" : ""}? This can't be undone.
                    </p>
                    <div className="flex justify-end gap-2">
                        <button
                            type="button"
                            onClick={() => setDeleting(null)}
                            className="h-control-sm bg-layer-02 px-4 text-label text-text-primary hover:bg-layer-hover-02"
                        >
                            Cancel
                        </button>
                        <button
                            type="button"
                            onClick={() => {
                                setDeleting(null);
                                void deleteItem(deleting);
                            }}
                            className="h-control-sm bg-red-60 px-4 text-label text-text-on-color hover:opacity-90"
                        >
                            Delete
                        </button>
                    </div>
                </Modal>
            )}

        </>
    );
}
