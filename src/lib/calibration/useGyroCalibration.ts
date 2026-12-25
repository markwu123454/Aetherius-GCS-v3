import {useCallback, useState} from "react";
import {sendVehicleCommand} from "@/lib/vehicle/commands.ts";

type Phase = "idle" | "calibrating";

function message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/**
 * One command, held for a few seconds while the vehicle samples. The promise resolves only on
 * the final result.
 */
export function useGyroCalibration() {
    const [phase, setPhase] = useState<Phase>("idle");
    const [result, setResult] = useState<"success" | "failed" | null>(null);
    const [error, setError] = useState<string | null>(null);

    const start = useCallback(async () => {
        setPhase("calibrating");
        setResult(null);
        setError(null);
        try {
            await sendVehicleCommand({type: "startGyroCalibration"});
            setResult("success");
        } catch (err) {
            setResult("failed");
            setError(message(err));
        } finally {
            setPhase("idle");
        }
    }, []);

    return {calibrating: phase === "calibrating", result, error, start};
}
