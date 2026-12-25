/** Must not import `expand.js`: `settings.ts` needs these defaults without the geodesic library. */

export type AirspaceClass = "b" | "c" | "d" | "e";

export interface AirspaceClassDefinition {
    id: AirspaceClass;
    label: string;
    /**
     * Must be a palette token: unlike the semantic ones, those don't change with the display
     * mode.
     */
    colorToken: string;
    dashed: boolean;
    /** Class E is 15MB against 2.6MB for B/C/D together, so it's off by default. */
    visible: boolean;
}

/**
 * Close to chart convention: blue for B/D, red for C's magenta, grey for E, which covers very
 * large areas.
 */
export const AIRSPACE_CLASSES: AirspaceClassDefinition[] = [
    {id: "b", label: "Class B", colorToken: "--color-blue-60", dashed: false, visible: true},
    {id: "c", label: "Class C", colorToken: "--color-red-50", dashed: false, visible: true},
    {id: "d", label: "Class D", colorToken: "--color-blue-40", dashed: true, visible: true},
    {id: "e", label: "Class E", colorToken: "--color-gray-50", dashed: true, visible: false},
];

export interface AirspaceClassSettings {
    visible: boolean;
    /** `null` follows `colorToken`, so palette changes still apply. */
    color: string | null;
    dashed: boolean;
}

export type AirspaceSettings = Record<AirspaceClass, AirspaceClassSettings>;

export const DEFAULT_AIRSPACE_SETTINGS: AirspaceSettings = Object.fromEntries(
    AIRSPACE_CLASSES.map((definition) => [
        definition.id,
        {visible: definition.visible, color: null, dashed: definition.dashed},
    ]),
) as AirspaceSettings;

export function airspaceDefinition(id: AirspaceClass): AirspaceClassDefinition {
    return AIRSPACE_CLASSES.find((definition) => definition.id === id) ?? AIRSPACE_CLASSES[0];
}
