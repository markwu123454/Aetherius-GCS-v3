import {useCodeEditor} from "@/lib/scripting/useCodeEditor.ts";
import {useOpenScripts} from "@/lib/scripting/useOpenScripts.ts";
import {useFileTree, nodeKey} from "@/lib/scripting/useFileTree.ts";
import {useVehicleScriptSync} from "@/lib/scripting/useVehicleScriptSync.ts";
import {Root} from "@/lib/scripting/scriptFiles.ts";
import {useConnection} from "@/lib/vehicle/useConnection.ts";
import {useLiveParams} from "@/lib/params/useLiveParams.ts";
import FileTree from "./FileTree.tsx";

/** A conservative threshold below which scripts often fail to allocate; not an ArduPilot limit. */
const SCR_HEAP_TOO_SMALL = 40_000;

/**
 * Deliberately no toolbar: actions are in the right-click menus, and Ctrl+S saves. Rebooting is
 * in the top bar, which also handles the reconnect.
 */
export default function ScriptingPage() {
    const {containerRef, editor} = useCodeEditor();
    const open = useOpenScripts(editor);
    const connection = useConnection();
    const connected = connection.status === "connected";
    const vehicleSync = useVehicleScriptSync();
    // The link being up isn't enough; the mirror must have synced.
    const vehicleReady = connected && vehicleSync.ready;
    const tree = useFileTree();
    const live = useLiveParams();

    const scrEnable = live.values.get("SCR_ENABLE")?.value;
    const scrHeapSize = live.values.get("SCR_HEAP_SIZE")?.value;
    const scriptingWarning =
        scrEnable === 0
            ? "Scripting is disabled (SCR_ENABLE = 0) — enable it in Parameters, then reboot the vehicle."
            : scrHeapSize !== undefined && scrHeapSize < SCR_HEAP_TOO_SMALL
              ? `SCR_HEAP_SIZE is only ${scrHeapSize} bytes — scripts may fail to allocate memory.`
              : null;

    const handlePathRemoved = (root: Root, path: string, isDir: boolean) => {
        if (!open.selected || open.selected.root !== root) return;
        const affected = isDir
            ? open.selected.path === path || open.selected.path.startsWith(`${path}/`)
            : open.selected.path === path;
        if (affected) open.forget(open.selected.root, open.selected.path);
    };

    return (
        <div className="flex h-full w-full flex-col">
            {connected && scriptingWarning && (
                <div className="flex h-control-sm shrink-0 items-center border-b border-border-subtle bg-layer-01 px-3">
                    <span className="text-label text-state-warn">{scriptingWarning}</span>
                </div>
            )}

            <div className="flex min-h-0 flex-1">
                <FileTree
                    tree={tree}
                    vehicleConnected={vehicleReady}
                    vehicleSyncing={connected && vehicleSync.syncing}
                    vehicleSyncError={connected ? vehicleSync.error : null}
                    onRetryVehicleSync={vehicleSync.retry}
                    selected={open.selected}
                    dirtyPaths={open.dirty}
                    onOpenFile={open.select}
                    onPathRemoved={handlePathRemoved}
                />

                <div className="flex min-w-0 flex-1 flex-col">
                    <div className="flex h-control-sm shrink-0 items-center justify-between border-b border-border-subtle px-3">
                        <span className="font-mono text-label text-text-secondary">
                            {open.selected ? `/${open.selected.root}/${open.selected.path}` : "No file open"}
                            {open.selected && open.dirty.has(nodeKey(open.selected.root, open.selected.path)) ? " •" : ""}
                        </span>
                        {open.error && <span className="text-label text-state-danger">{open.error}</span>}
                    </div>

                    <div className="relative min-h-0 flex-1">
                        <div ref={containerRef} className="absolute inset-0"/>
                        {!open.selected && (
                            <div className="absolute inset-0 flex items-center justify-center bg-background text-center text-label text-text-helper">
                                Right-click /local or /vehicle to create a file, or click a file to open it.
                            </div>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
}
