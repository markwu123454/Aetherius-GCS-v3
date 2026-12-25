import {useCallback, useRef, useState} from "react";
import {sendVehicleCommand} from "@/lib/vehicle/commands.ts";
import {useTauriEvent} from "@/lib/tauriEvent.ts";

type Phase = "idle" | "calibrating";

interface StatusTextEvent {
    severity: number;
    text: string;
}

/** "Disarm to allow calibration" is sent at NOTICE; lower is more severe. */
const NOTICE_SEVERITY = 5;

function message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/**
 * The ack is a bare ACCEPTED/FAILED and the reason only arrives as STATUSTEXT, so the last
 * warning during the run becomes the error. ArduPilot pushes the new trims itself.
 */
export function useLevelCalibration() {
    const [phase, setPhase] = useState<Phase>("idle");
    const [result, setResult] = useState<"success" | "failed" | null>(null);
    const [error, setError] = useState<string | null>(null);
    const runningRef = useRef(false);
    const lastWarningRef = useRef<string | null>(null);

    useTauriEvent<StatusTextEvent>("statustext", (event) => {
        if (runningRef.current && event.severity <= NOTICE_SEVERITY) {
            lastWarningRef.current = event.text;
        }
    });

    const start = useCallback(async () => {
        runningRef.current = true;
        lastWarningRef.current = null;
        setPhase("calibrating");
        setResult(null);
        setError(null);
        try {
            await sendVehicleCommand({type: "startLevelCalibration"});
            setResult("success");
        } catch (err) {
            setResult("failed");
            setError(lastWarningRef.current ?? message(err));
        } finally {
            runningRef.current = false;
            setPhase("idle");
        }
    }, []);

    return {calibrating: phase === "calibrating", result, error, start};
}
