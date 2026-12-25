/** `id` is a frontend-only React key. */
export interface RallyPointDraft {
    id: number;
    lat: number;
    lon: number;
    /** Meters, relative to home. */
    alt: number;
}

export interface DownloadedRallyPoint {
    lat: number;
    lon: number;
    alt: number;
}
