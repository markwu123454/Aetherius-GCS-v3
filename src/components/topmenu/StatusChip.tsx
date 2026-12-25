import type {ReactNode} from "react";

export type Tone = "ok" | "warn" | "danger" | "info" | "neutral";

export const TONE_TEXT: Record<Tone, string> = {
    ok: "text-state-ok",
    warn: "text-state-warn",
    danger: "text-state-danger",
    info: "text-state-info",
    neutral: "text-text-primary",
};

interface StatusChipProps {
    label: string;
    value: string;
    /** Shown when the application menu takes up the row. */
    compactValue?: string;
    compact?: boolean;
    tone?: Tone;
    /**
     * No recent packet. Rendered unmistakably differently, since frozen telemetry that looks
     * live is dangerous.
     */
    stale?: boolean;
    /** Seconds since the last packet; null if none ever arrived. */
    staleFor?: number | null;
    /** Never reported, as opposed to stale, which was true once. */
    unknown?: boolean;
    /**
     * The silence is no longer ordinary. Only the age is emphasised; the reading is equally
     * untrustworthy either way.
     */
    severe?: boolean;
    onClick?: () => void;
    expanded?: boolean;
    /** Rendered below the chip, which becomes its trigger. */
    dropdown?: ReactNode;
}

export default function StatusChip({
    label,
    value,
    compactValue,
    compact = false,
    tone = "neutral",
    stale = false,
    staleFor,
    unknown = false,
    severe = false,
    onClick,
    expanded,
    dropdown,
}: StatusChipProps) {
    const shown = unknown ? "—" : compact && compactValue !== undefined ? compactValue : value;
    const showAge = stale && typeof staleFor === "number";

    const title = unknown
        ? `${label} — not reported`
        : showAge
          ? `${label} — no data for ${staleFor}s`
          : `${label} ${value}`;

    return (
        <div className="relative flex h-full shrink-0 items-stretch">
            <button
                type="button"
                onClick={onClick}
                aria-expanded={dropdown ? expanded : undefined}
                title={title}
                className={[
                    "flex h-full items-center gap-2 border-l border-border-subtle px-3",
                    "text-left whitespace-nowrap transition-colors duration-100",
                    onClick ? "hover:bg-layer-hover-01" : "cursor-default",
                ].join(" ")}
            >
                <span className="text-micro text-text-helper uppercase">{label}</span>
                <span
                    className={[
                        "font-mono text-label tabular-nums",
                        unknown
                            ? "text-text-helper"
                            : stale
                              ? "text-text-disabled line-through decoration-1"
                              : TONE_TEXT[tone],
                    ].join(" ")}
                >
                    {shown}
                </span>
                {showAge && (
                    <span className={`text-micro ${severe ? "text-state-danger" : "text-state-warn"}`}>
                        {staleFor}s
                    </span>
                )}
            </button>
            {dropdown}
        </div>
    );
}
