import {useState} from "react";
import {InProgress, Restart} from "@carbon/icons-react";
import NoticeBar from "@/components/NoticeBar.tsx";
import Splitter from "@/components/Splitter.tsx";
import {useLiveParams} from "@/lib/params/useLiveParams.ts";
import {useDraftPaths} from "@/lib/scripting/drafts.ts";
import {useOpenScript} from "@/lib/scripting/openScripts.ts";
import {restartScripting, useScriptingStatus} from "@/lib/scripting/scriptingStatus.ts";
import {useTransfers} from "@/lib/scripting/transfers.ts";
import {useCodeEditor} from "@/lib/scripting/useCodeEditor.ts";
import {useVehicleScan} from "@/lib/scripting/vehicleScan.ts";
import {useArmedSince} from "@/lib/vehicle/useVehicle.ts";
import FileMark, {markFor} from "./FileMark.tsx";
import FileTree from "./FileTree.tsx";
import OverwriteDialog from "./OverwriteDialog.tsx";
import {useScriptingNotices} from "./useScriptingNotices.tsx";

const WIDTH_KEY = "aetherius.scripting.treeWidth";
const DEFAULT_WIDTH = 240;
const MIN_WIDTH = 160;
const MAX_WIDTH = 640;

function readWidth(): number {
    const saved = Number(localStorage.getItem(WIDTH_KEY));
    return saved >= MIN_WIDTH && saved <= MAX_WIDTH ? saved : DEFAULT_WIDTH;
}

function RestartButton() {
    const {restartNeeded} = useTransfers();
    const {restarting, rebootToEnable} = useScriptingStatus();
    const connected = useVehicleScan().state !== "disconnected";
    const armed = useArmedSince() !== null;
    const enabled = useLiveParams().values.get("SCR_ENABLE")?.value !== 0 && !rebootToEnable;
    const disabled = !connected || armed || !enabled || restarting;
    const Icon = restarting ? InProgress : Restart;
    return (
        <button
            type="button"
            disabled={disabled}
            onClick={() => void restartScripting()}
            className={[
                "ml-auto flex h-full shrink-0 items-center gap-2 border-l border-border-subtle px-3 text-label",
                restarting
                    ? "text-text-helper"
                    : disabled
                      ? "text-text-disabled"
                      : restartNeeded
                        ? "bg-blue-60 text-text-on-color hover:opacity-90"
                        : "text-text-secondary hover:bg-layer-hover-01 hover:text-text-primary",
            ].join(" ")}
        >
            <Icon size={16} className={restarting ? "animate-spin" : undefined}/>
            {restarting ? "Restarting" : "Restart scripting"}
        </button>
    );
}

/** Most actions are in the right-click menus, and Ctrl+S saves. */
export default function ScriptingPage() {
    const {containerRef, editor} = useCodeEditor();
    const open = useOpenScript(editor);
    const {marks} = useTransfers();
    const drafts = useDraftPaths();
    const notices = useScriptingNotices();
    const [width, setWidth] = useState(readWidth);

    const resize = (delta: number) =>
        setWidth((prev) => {
            const next = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, prev + delta));
            localStorage.setItem(WIDTH_KEY, String(next));
            return next;
        });

    return (
        // Clipped because the editor is briefly too wide while the list is being widened, which
        // flashed scrollbars.
        <div className="flex h-full w-full flex-col overflow-hidden">
            <div className="flex min-h-0 flex-1">
                <FileTree selected={open} width={width}/>
                {/* Centered on the border, taking no width of its own. */}
                <div className="z-10 -mx-1 flex">
                    <Splitter orientation="vertical" onResize={resize}/>
                </div>

                <div className="flex min-w-0 flex-1 flex-col">
                    <div className="flex h-control-sm shrink-0 items-center gap-2 border-b border-border-subtle pl-3">
                        <span className="min-w-0 truncate font-mono text-label text-text-secondary">
                            {open ? `/${open.root}/${open.path}` : "No file open"}
                        </span>
                        {open && <FileMark mark={markFor({transfers: marks, drafts}, open.root, open.path)}/>}
                        <RestartButton/>
                    </div>

                    <div className="relative min-h-0 flex-1">
                        <div ref={containerRef} className="absolute inset-0"/>
                        {open?.state !== "ready" && open?.state !== "arriving" && (
                            <div className="absolute inset-0 flex items-center justify-center bg-background text-center text-label text-text-helper">
                                {!open
                                    ? "Right-click /local or /vehicle to create a file, or click a file to open it."
                                    : open.state === "failed"
                                      ? "Not opened"
                                      : open.root === "vehicle"
                                        ? "Downloading"
                                        : null}
                            </div>
                        )}
                    </div>
                </div>
            </div>
            <NoticeBar notices={notices}/>
            <OverwriteDialog/>
        </div>
    );
}
