import {useCallback, useEffect, useMemo, useRef, useState} from "react";
import {AIRSPACE_CLASSES, type AirspaceClass, type AirspaceClassSettings} from "./classes.ts";
import {loadAirspaceClass, loadAirspaceManifest, type AirspaceGeometry} from "./airspace.ts";
import {logConsole} from "@/lib/console/consoleStore.ts";
import type {SettingsApi} from "@/lib/settings/useSettings.ts";

/** NASR follows the 28-day AIRAC cycle; older data has been superseded. */
const CYCLE_DAYS = 28;

export interface AirspaceState {
    classes: Record<AirspaceClass, AirspaceClassSettings>;
    /** Kept once expanded, because Class E takes seconds. */
    loaded: ReadonlyMap<AirspaceClass, AirspaceGeometry>;
    /** Classes whose file is missing, e.g. Class E on a fresh clone. */
    unavailable: ReadonlySet<AirspaceClass>;
    pending: ReadonlySet<AirspaceClass>;
    setClass: (id: AirspaceClass, patch: Partial<AirspaceClassSettings>) => void;
    toggle: (id: AirspaceClass) => void;
}

/**
 * Visibility lives in `settings`, so the Settings page and View menu share one switch; this
 * only holds the loaded geometry.
 */
export function useAirspace(settings: SettingsApi): AirspaceState {
    const [loaded, setLoaded] = useState<ReadonlyMap<AirspaceClass, AirspaceGeometry>>(new Map());
    const [unavailable, setUnavailable] = useState<ReadonlySet<AirspaceClass>>(new Set());
    const [pending, setPending] = useState<ReadonlySet<AirspaceClass>>(new Set());

    const classes = settings.airspace;

    // In-flight requests, so toggling doesn't fetch twice. No `cancelled` flag: under
    // StrictMode's double effect it would strand the first run while the second returns early,
    // stuck on "loading…".
    const inFlight = useRef(new Map<AirspaceClass, Promise<unknown>>());

    useEffect(() => {
        for (const definition of AIRSPACE_CLASSES) {
            const id = definition.id;
            if (!classes[id]?.visible || inFlight.current.has(id)) continue;

            setPending((current) => new Set(current).add(id));
            const request = loadAirspaceClass(id)
                .then((geometry) => {
                    if (geometry === null) {
                        setUnavailable((current) => new Set(current).add(id));
                    } else {
                        setLoaded((current) => new Map(current).set(id, geometry));
                    }
                })
                .catch((error: unknown) => {
                    console.error(`airspace: failed to load class ${id}`, error);
                    setUnavailable((current) => new Set(current).add(id));
                })
                .finally(() => {
                    setPending((current) => {
                        const next = new Set(current);
                        next.delete(id);
                        return next;
                    });
                });

            inFlight.current.set(id, request);
        }
    }, [classes]);

    // Outdated boundaries are otherwise invisible, so report the cycle at startup.
    useEffect(() => {
        loadAirspaceManifest()
            .then((manifest) => {
                if (!manifest) {
                    logConsole("warn", "app", "Airspace data missing — run npm run build:airspace");
                    return;
                }

                const built = Object.entries(manifest.classes)
                    .map(([id, info]) => `${id.toUpperCase()} ${info.features}`)
                    .join(", ");
                logConsole("debug", "app", `Airspace NASR ${manifest.cycle ?? "unknown cycle"} (${built})`);

                if (!manifest.cycle) return;
                const ageDays = (Date.now() - Date.parse(manifest.cycle)) / 86_400_000;
                if (ageDays > CYCLE_DAYS) {
                    logConsole(
                        "warn",
                        "app",
                        `Airspace cycle ${manifest.cycle} is ${Math.floor(ageDays)} days old ` +
                        `(${Math.floor(ageDays / CYCLE_DAYS)} cycle(s) behind) — boundaries may have changed`,
                    );
                }
            })
            .catch(() => {});
    }, []);

    const setClass = useCallback(
        (id: AirspaceClass, patch: Partial<AirspaceClassSettings>) => {
            settings.set("airspace", {
                ...settings.airspace,
                [id]: {...settings.airspace[id], ...patch},
            });
        },
        [settings],
    );

    const toggle = useCallback(
        (id: AirspaceClass) => setClass(id, {visible: !settings.airspace[id].visible}),
        [setClass, settings],
    );

    return useMemo(
        () => ({classes, loaded, unavailable, pending, setClass, toggle}),
        [classes, loaded, unavailable, pending, setClass, toggle],
    );
}
