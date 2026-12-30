import {ReactNode, useState} from "react";
import {Close, InProgress, WarningAltFilled, WarningFilled} from "@carbon/icons-react";

export interface Notice {
    id: string;
    level: "error" | "warning";
    title: ReactNode;
    detail?: ReactNode;
    action?: {
        label: string;
        /** Shown until `run` settles. */
        busyLabel?: string;
        run: () => void | Promise<void>;
    };
    /** Leave out for something that goes away once it's fixed. */
    onDismiss?: () => void;
}

function NoticeRow({notice}: {notice: Notice}) {
    const {level, title, detail, action, onDismiss} = notice;
    const [busy, setBusy] = useState(false);
    const Icon = level === "error" ? WarningFilled : WarningAltFilled;

    const run = async () => {
        if (!action) return;
        setBusy(true);
        try {
            await action.run();
        } finally {
            setBusy(false);
        }
    };

    return (
        <li className="flex min-h-12 items-center gap-2 border-t border-border-subtle-base px-3 py-2 text-label first:border-t-0">
            <Icon size={16} className={["shrink-0 self-start", level === "error" ? "text-state-danger" : "text-state-warn"].join(" ")}/>
            <div className="min-w-0 flex-1 break-words">
                <div className="text-text-primary">{title}</div>
                {detail && <div className="text-text-helper">{detail}</div>}
            </div>
            {action && (
                <button
                    type="button"
                    disabled={busy}
                    onClick={() => void run()}
                    className="flex h-control-sm shrink-0 items-center gap-2 border border-border-subtle px-3 text-label text-text-primary hover:bg-layer-hover-01 disabled:text-text-helper disabled:hover:bg-transparent"
                >
                    {busy && <InProgress size={16} className="animate-spin"/>}
                    {busy ? (action.busyLabel ?? action.label) : action.label}
                </button>
            )}
            {onDismiss && (
                <button
                    type="button"
                    aria-label="Dismiss"
                    onClick={onDismiss}
                    className="flex h-control-sm shrink-0 items-center px-1 text-text-secondary hover:text-text-primary"
                >
                    <Close size={16}/>
                </button>
            )}
        </li>
    );
}

/** Along the bottom of a page. Takes no space when there's nothing to say. */
export default function NoticeBar({notices}: {notices: Notice[]}) {
    return (
        <div role="status">
            {notices.length > 0 && (
                // Three rows, then it scrolls.
                <ul className="max-h-[148px] shrink-0 overflow-y-auto border-t border-border-subtle bg-layer-01">
                    {notices.map((notice) => (
                        <NoticeRow key={notice.id} notice={notice}/>
                    ))}
                </ul>
            )}
        </div>
    );
}
