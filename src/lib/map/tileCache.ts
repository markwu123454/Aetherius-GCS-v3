import {addProtocol} from "maplibre-gl";
import {invoke} from "@tauri-apps/api/core";
import type {MapCacheMode, MapCacheProvider, MapCacheProviders} from "@/lib/settings/settings.ts";

const PROTOCOL = "cachedtile";
const PREFIX = `${PROTOCOL}://`;

function hasBackend(): boolean {
    return "__TAURI_INTERNALS__" in window;
}

/** `z` comes first in every provider's path; Statkart passes `zoom=` instead. */
const PATH_ZOOM = (url: string): number | null => {
    const m = /\/(\d{1,2})\/\d+\/\d+(?:[.\/?]|$)/.exec(url);
    return m ? Number(m[1]) : null;
};

const QUERY_ZOOM = (paramName: string) => (url: string): number | null => {
    const m = new RegExp(`[?&]${paramName}=(\\d+)`).exec(url);
    return m ? Number(m[1]) : null;
};

interface ProviderRule {
    id: MapCacheProvider;
    /** Matched against the request URL's hostname with `endsWith`. */
    hostname: string;
    zoom: (url: string) => number | null;
}

const PROVIDER_RULES: ProviderRule[] = [
    {id: "esri", hostname: "arcgisonline.com", zoom: PATH_ZOOM},
    {id: "openfreemap", hostname: "openfreemap.org", zoom: PATH_ZOOM},
    {id: "japanGsi", hostname: "gsi.go.jp", zoom: PATH_ZOOM},
    {id: "usgsNaip", hostname: "nationalmap.gov", zoom: PATH_ZOOM},
    {id: "statkart", hostname: "statkart.no", zoom: QUERY_ZOOM("zoom")},
];

function identifyProvider(url: string): ProviderRule | null {
    try {
        const host = new URL(url).hostname;
        return PROVIDER_RULES.find((rule) => host.endsWith(rule.hostname)) ?? null;
    } catch {
        return null;
    }
}

/** Mirrored from `Settings` by `useBaseMap`, since MapLibre's callbacks are registered once. */
let mode: MapCacheMode = "readWrite";
let maxSizeMb = 512;
let maxAgeDays = 0;
let minZoom = 0;
let maxZoom = 18;
let providers: MapCacheProviders = {esri: true, openfreemap: true, japanGsi: true, statkart: true, usgsNaip: true};

export function updateMapCacheSettings(next: {
    mode: MapCacheMode;
    maxSizeMb: number;
    maxAgeDays: number;
    minZoom: number;
    maxZoom: number;
    providers: MapCacheProviders;
}): void {
    mode = next.mode;
    maxSizeMb = next.maxSizeMb;
    maxAgeDays = next.maxAgeDays;
    minZoom = next.minZoom;
    maxZoom = next.maxZoom;
    providers = next.providers;
}

function shouldCache(url: string): boolean {
    if (mode === "off") return false;
    const provider = identifyProvider(url);
    if (provider && !providers[provider.id]) return false;
    const zoom = provider?.zoom(url) ?? null;
    // Unrecognized URLs are cached anyway.
    if (zoom !== null && (zoom < minZoom || zoom > maxZoom)) return false;
    return true;
}

/** For tile requests only; style JSON, glyphs and sprites change more often. */
export function maybeCachedTileUrl(url: string): string {
    return shouldCache(url) ? `${PREFIX}${url}` : url;
}

let registered = false;

/**
 * `addProtocol` is app-wide, so repeat calls are a no-op. Past `maxAgeDays` a tile is
 * refetched, and served stale only if that fails.
 */
export function ensureTileCacheProtocol(): void {
    if (registered) return;
    registered = true;

    addProtocol(PROTOCOL, async (params, abortController) => {
        const url = params.url.slice(PREFIX.length);
        const fetchFresh = async (): Promise<ArrayBuffer> => {
            const response = await fetch(url, {signal: abortController.signal});
            if (!response.ok) throw new Error(`Tile fetch failed (${response.status}): ${url}`);
            const data = await response.arrayBuffer();
            if (hasBackend() && mode === "readWrite") {
                invoke("put_cached_tile", {url, bytesB64: bufferToBase64(data), maxSizeMb}).catch(() => {
                    // A failed cache write shouldn't affect the loaded tile.
                });
            }
            return data;
        };

        if (!hasBackend()) {
            return {data: await fetchFresh()};
        }

        let cached: {bytesB64: string; modifiedMs: number} | null = null;
        try {
            cached = await invoke<{bytesB64: string; modifiedMs: number} | null>("get_cached_tile", {url});
        } catch {
            // Treated as a miss.
        }

        if (cached) {
            const ageMs = Date.now() - cached.modifiedMs;
            const stale = maxAgeDays > 0 && ageMs > maxAgeDays * 24 * 60 * 60 * 1000;
            if (!stale) {
                return {data: base64ToBuffer(cached.bytesB64)};
            }
            try {
                return {data: await fetchFresh()};
            } catch {
                // Offline: a stale tile beats none.
                return {data: base64ToBuffer(cached.bytesB64)};
            }
        }

        return {data: await fetchFresh()};
    });
}

function base64ToBuffer(b64: string): ArrayBuffer {
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes.buffer;
}

function bufferToBase64(buffer: ArrayBuffer): string {
    const bytes = new Uint8Array(buffer);
    let binary = "";
    // Spreading a whole tile into `String.fromCharCode` would overflow the stack.
    const CHUNK = 0x8000;
    for (let i = 0; i < bytes.length; i += CHUNK) {
        binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
    }
    return btoa(binary);
}

/** `null` outside the desktop app. */
export function getMapCacheSizeBytes(): Promise<number | null> {
    if (!hasBackend()) return Promise.resolve(null);
    return invoke<number>("map_cache_size_bytes");
}

export function clearMapCache(): Promise<void> {
    if (!hasBackend()) return Promise.resolve();
    return invoke<void>("clear_map_cache");
}
