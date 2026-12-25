export type PageId =
    | "firmware"
    | "calibration"
    | "setup"
    | "parameters"
    | "scripting"
    | "logs"
    | "logAnalysis"
    | "mission"
    | "geofence"
    | "rally"
    | "settings"
    | "about"
    | "inspector"
    | "sdcardLogs"
    | "sdcardScripting";

export const PAGE_TITLES: Record<PageId, string> = {
    firmware: "Firmware",
    calibration: "Calibration",
    setup: "Setup",
    parameters: "Parameters",
    scripting: "Scripting",
    logs: "Logs",
    logAnalysis: "Log Analysis",
    mission: "Mission",
    geofence: "Geofence",
    rally: "Rally Points",
    settings: "Settings",
    about: "About",
    inspector: "MAVLink Inspector",
    sdcardLogs: "SD Card – Logs",
    sdcardScripting: "SD Card – Scripts",
};

/** Pages nested under another page; the rest go back to the workspace. */
export const PAGE_BACK_TARGET: Partial<Record<PageId, PageId>> = {
    logAnalysis: "logs",
};
