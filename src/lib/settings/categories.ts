export interface SettingsCategory {
    id: string;
    label: string;
}

/** Left-nav order. New categories also need an entry in `categoryComponents.tsx`. */
export const SETTINGS_CATEGORIES: SettingsCategory[] = [
    {id: "connection", label: "Connection"},
    {id: "flight", label: "Flight"},
    {id: "display", label: "Display"},
    {id: "panels", label: "Panels"},
    {id: "cli", label: "CLI"},
];
