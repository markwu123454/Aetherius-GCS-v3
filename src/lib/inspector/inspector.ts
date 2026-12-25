/**
 * One per message type seen since launch or the last Clear. `history` is newest first; entries
 * hold every field plus a `type` tag.
 */
export interface InspectorRow {
    name: string;
    count: number;
    hz: number;
    ageMs: number;
    history: Record<string, unknown>[];
}
