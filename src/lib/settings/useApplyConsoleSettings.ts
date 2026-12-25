import {useEffect} from "react";
import {setCollapseThreshold} from "@/lib/console/consoleStore.ts";

/** The console store lives outside React, so the setting is pushed into it. */
export function useApplyConsoleSettings(collapseThreshold: number): void {
    useEffect(() => {
        setCollapseThreshold(collapseThreshold);
    }, [collapseThreshold]);
}
