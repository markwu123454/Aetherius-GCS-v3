import {useConnection} from "@/lib/vehicle/useConnection.ts";
import {isLinkIdle} from "@/lib/vehicle/connection.ts";
import {usePrearmLastUpdate, useVehicle} from "@/lib/vehicle/useVehicle.ts";
import {useSecondsSince} from "@/lib/useSecondsSince.ts";
import {PrearmReason} from "@/lib/vehicle/vehicle.ts";
import {TONE_TEXT} from "@/components/topmenu/StatusChip.tsx";

/** `45s`, `2m 05s`, `1h 03m`. */
function formatDuration(seconds: number): string {
    if (seconds < 60) return `${seconds}s`;
    const pad = (n: number) => String(n).padStart(2, "0");
    if (seconds < 3_600) return `${Math.floor(seconds / 60)}m ${pad(seconds % 60)}s`;
    return `${Math.floor(seconds / 3_600)}h ${pad(Math.floor(seconds / 60) % 60)}m`;
}

function ReasonRow({reason}: {reason: PrearmReason}) {
    const seenFor = useSecondsSince(reason.since);
    return (
        <div className="flex items-baseline gap-3 border-b border-border-subtle/40 px-2 py-1.5 last:border-b-0">
            <span className={`min-w-0 flex-1 text-label ${TONE_TEXT.danger}`}>{reason.text}</span>
            <span className="shrink-0 font-mono text-micro text-text-helper tabular-nums">
                {seenFor === null ? "" : formatDuration(seenFor)}
            </span>
        </div>
    );
}

function formatAge(seconds: number): string {
    if (seconds <= 1) return "now";
    if (seconds < 60) return `${seconds}s ago`;
    return `${Math.round(seconds / 60)}m ago`;
}

/**
 * Only ArduPilot's own `PreArm:` reasons. `SYS_STATUS`'s sensor bits answer a different
 * question and can contradict them: a healthy accelerometer can still fail a consistency check.
 */
export default function PrearmPanel() {
    const vehicle = useVehicle();
    const connection = useConnection();
    const updateAge = useSecondsSince(usePrearmLastUpdate());

    const unknown = isLinkIdle(connection.status) || vehicle.updatedAt === 0 || vehicle.prearmPass === null;
    const reasons = vehicle.prearmReasons;

    return (
        <div className="@container flex h-full min-h-0 w-full flex-col overflow-auto bg-background">
            <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border-subtle px-3 py-2">
                <span
                    className={[
                        "border px-1.5 py-0.5 text-micro uppercase",
                        unknown
                            ? "border-border-subtle text-text-helper"
                            : vehicle.prearmPass
                              ? "border-state-ok text-state-ok"
                              : "border-state-danger text-state-danger",
                    ].join(" ")}
                >
                    {unknown ? "Unknown" : vehicle.prearmPass ? "Ready to arm" : "Not ready"}
                </span>
                {/* All reasons in a cycle arrive at once, so freshness is shared; each row
                    shows how long it has been failing. */}
                <span className="ml-auto text-micro text-text-helper tabular-nums">
                    {updateAge === null ? "No updates yet" : `Last update ${formatAge(updateAge)}`}
                </span>
            </div>

            <div className="min-h-0 flex-1 overflow-auto border border-border-subtle bg-layer-01 m-3">
                {reasons.length === 0 ? (
                    <div className="p-2 text-label text-text-helper">
                        {unknown ? "—" : "No failures reported."}
                    </div>
                ) : (
                    reasons.map((reason) => <ReasonRow key={reason.text} reason={reason} />)
                )}
            </div>
        </div>
    );
}
