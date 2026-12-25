/** The operator's view of what the vehicle and link are saying, not a developer console. */

export type ConsoleLevel = "danger" | "warn" | "info" | "debug";

/**
 * Shown and filterable, since "the radio dropped" and "the autopilot refused to arm" are
 * different problems.
 */
export type ConsoleSource = "vehicle" | "link" | "command" | "param" | "mavlink" | "app";

export interface ConsoleEntry {
    id: number;
    /** First occurrence; repeats update `lastAt` and `count`. */
    at: number;
    lastAt: number;
    level: ConsoleLevel;
    source: ConsoleSource;
    text: string;
    /** 1 unless the line repeated inside the coalescing window. */
    count: number;
}

export const CONSOLE_LEVELS: ConsoleLevel[] = ["danger", "warn", "info", "debug"];

export const CONSOLE_LEVEL_LABELS: Record<ConsoleLevel, string> = {
    danger: "Error",
    warn: "Warning",
    info: "Info",
    debug: "Debug",
};

export const CONSOLE_LEVEL_CLASSES: Record<ConsoleLevel, string> = {
    danger: "text-state-danger",
    warn: "text-state-warn",
    info: "text-text-primary",
    debug: "text-text-helper",
};

/** `debug` is routine housekeeping, so it's off by default. */
export const DEFAULT_VISIBLE_LEVELS: ConsoleLevel[] = ["danger", "warn", "info"];

/**
 * MAV_SEVERITY (0-7). The four most severe share one level because ArduPilot doesn't use them
 * consistently.
 */
export function levelFromSeverity(severity: number): ConsoleLevel {
    if (severity <= 3) return "danger";
    if (severity === 4) return "warn";
    if (severity <= 6) return "info";
    return "debug";
}

export const MAV_SEVERITY_NAMES = [
    "EMERGENCY",
    "ALERT",
    "CRITICAL",
    "ERROR",
    "WARNING",
    "NOTICE",
    "INFO",
    "DEBUG",
];

export function severityName(severity: number): string {
    return MAV_SEVERITY_NAMES[severity] ?? `SEV${severity}`;
}

/** `14:32:07.412` */
export function formatConsoleTime(at: number): string {
    const date = new Date(at);
    const pad = (value: number, width = 2) => String(value).padStart(width, "0");
    return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;
}
