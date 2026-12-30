import {ArrowDown, ArrowUp, CircleSolid, WarningFilled} from "@carbon/icons-react";
import {isWithin, Root} from "@/lib/scripting/scriptFiles.ts";
import {TransferMark} from "@/lib/scripting/transfers.ts";

export type Mark = TransferMark | "changed";

export interface MarkSources {
    transfers: Record<string, TransferMark>;
    drafts: Record<Root, ReadonlySet<string>>;
}

/** Lower comes first, when only one can be shown. */
function rank(mark: Mark): number {
    if (mark === "changed") return 3;
    if (mark.phase === "failed") return 0;
    if (mark.phase === "active") return 1;
    return mark.direction === "up" ? 2 : 4;
}

/** With `inside`, for a closed folder, the most important mark in it. */
export function markFor({transfers, drafts}: MarkSources, root: Root, path: string, inside = false): Mark | null {
    const marks: Mark[] = [];
    const applies = (other: string) => (inside ? isWithin(other, path) : other === path);
    if (root === "vehicle") {
        for (const [other, mark] of Object.entries(transfers)) {
            if (applies(other)) marks.push(mark);
        }
    }
    if (inside ? [...drafts[root]].some(applies) : drafts[root].has(path)) marks.push("changed");
    return marks.length === 0 ? null : marks.reduce((best, mark) => (rank(mark) < rank(best) ? mark : best));
}

function label(mark: Mark): string {
    if (mark === "changed") return "Changed, not saved";
    const up = mark.direction === "up";
    if (mark.phase === "failed") return up ? "Didn't finish uploading" : "Didn't finish downloading";
    if (mark.phase === "waiting") return up ? "Waiting to upload" : "Waiting to download";
    if (mark.percent === null) return "Changing on the vehicle";
    return up ? "Uploading" : "Downloading";
}

export default function FileMark({mark}: {mark: Mark | null}) {
    if (!mark) return null;
    let icon;
    if (mark === "changed") {
        icon = <CircleSolid size={8} className="text-state-warn"/>;
    } else if (mark.phase === "failed") {
        icon = <WarningFilled size={16} className="text-state-danger"/>;
    } else {
        const Arrow = mark.direction === "up" ? ArrowUp : ArrowDown;
        icon = <Arrow size={16} className={mark.phase === "active" ? "text-state-info" : "text-gray-50"}/>;
    }
    return (
        <span role="img" aria-label={label(mark)} className="pointer-events-none flex shrink-0 items-center gap-1">
            {mark !== "changed" && mark.phase === "active" && mark.percent !== null && (
                <span className="font-mono text-label text-text-helper">{mark.percent}%</span>
            )}
            <span className="flex w-4 justify-center">{icon}</span>
        </span>
    );
}
