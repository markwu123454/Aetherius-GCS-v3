import {useEffect} from "react";
import {applyCliSettings, cliStore} from "@/lib/cli/cli.ts";
import type {CliPermissions} from "./settings.ts";

/**
 * The backend keeps CLI access off until this runs, so nothing connects before the settings are
 * known.
 */
export function useApplyCliSettings(enabled: boolean, permissions: CliPermissions, historyDays: number): void {
    const key = JSON.stringify(permissions);
    useEffect(() => {
        applyCliSettings(enabled, permissions, historyDays)
            .then((status) => cliStore.update((s) => ({...s, status})))
            .catch(() => {});
        // `key` stands in for `permissions`, whose identity changes on every settings write.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [enabled, key, historyDays]);
}
