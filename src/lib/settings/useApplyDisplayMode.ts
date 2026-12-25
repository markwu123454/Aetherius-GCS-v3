import {useEffect} from "react";
import {DisplayMode} from "./settings.ts";
import {applyDisplayMode} from "./applyDisplayMode.ts";

export function useApplyDisplayMode(mode: DisplayMode): void {
    useEffect(() => {
        applyDisplayMode(mode).catch(() => {
            // No window API in a plain browser tab.
        });
    }, [mode]);
}
