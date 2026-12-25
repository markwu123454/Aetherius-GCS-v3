import {useCallback, useEffect, useRef, useState} from "react";
import {sendVehicleCommand} from "@/lib/vehicle/commands.ts";
import {useTauriEvent} from "@/lib/tauriEvent.ts";
import type {ConnectionStatus} from "@/lib/vehicle/connection.ts";
import {ACCEL_CAL_STEPS, ACCEL_POS_FAILED, ACCEL_POS_SUCCESS, accelStepFor} from "./accelCalSteps.ts";

type Phase = "idle" | "starting" | "active";

/** For vehicles that never answer (old firmware, no IMU); ArduPilot has no timeout of its own. */
const START_TIMEOUT_MS = 6_000;

function message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/**
 * QGroundControl's 6-position calibration, but confirming with `MAV_CMD_ACCELCAL_VEHICLE_POS`,
 * which ArduPilot checks against its current step, rather than QGC's discouraged `COMMAND_ACK`
 * trick.
 */
export function useAccelCalibration() {
    const [phase, setPhase] = useState<Phase>("idle");
    const [position, setPosition] = useState<number | null>(null);
    const [confirming, setConfirming] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [result, setResult] = useState<"success" | "failed" | null>(null);

    const startTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const clearTimers = useCallback(() => {
        if (startTimeoutRef.current !== null) {
            clearTimeout(startTimeoutRef.current);
            startTimeoutRef.current = null;
        }
    }, []);

    const calibrating = phase !== "idle";
    const step = position !== null ? accelStepFor(position) : null;
    const stepIndex = step ? ACCEL_CAL_STEPS.indexOf(step) : -1;

    // So the unmount cleanup reads the current phase.
    const phaseRef = useRef(phase);
    phaseRef.current = phase;

    const start = useCallback(() => {
        setError(null);
        setResult(null);
        setPhase("starting");
        setPosition(null);

        sendVehicleCommand({type: "startAccelCalibration"}).catch((err) => {
            clearTimers();
            setPhase("idle");
            setError(message(err));
        });

        clearTimers();
        startTimeoutRef.current = setTimeout(() => {
            setPhase("idle");
            setError("No response from the vehicle — accelerometer calibration may not be supported.");
        }, START_TIMEOUT_MS);
    }, [clearTimers]);

    const next = useCallback(() => {
        if (phase !== "active" || confirming || position === null) {
            return;
        }
        setConfirming(true);
        sendVehicleCommand({type: "confirmAccelPosition", position}).catch((err) => {
            // The next `accel-cal-pos` also clears this; here it only unblocks the button if
            // none arrives.
            setConfirming(false);
            setError(message(err));
        });
    }, [phase, confirming, position]);

    useTauriEvent<{position: number}>("accel-cal-pos", (payload) => {
        if (phase === "idle") {
            return; // stale event from a calibration this session no longer owns
        }

        if (payload.position === ACCEL_POS_SUCCESS) {
            clearTimers();
            setResult("success");
            setPhase("idle");
            setPosition(null);
            setConfirming(false);
            return;
        }
        if (payload.position === ACCEL_POS_FAILED) {
            clearTimers();
            setResult("failed");
            setError("Calibration failed — try again.");
            setPhase("idle");
            setPosition(null);
            setConfirming(false);
            return;
        }

        clearTimers();
        setPhase("active");
        setPosition(payload.position);
        setConfirming(false);
    });

    // A reboot or lost link ends the calibration on the vehicle too.
    useTauriEvent<ConnectionStatus>("link-status", (status) => {
        if (status !== "rebooting" && status !== "lost" && status !== "disconnected" && status !== "error") return;
        if (phaseRef.current === "idle") return;
        clearTimers();
        setPhase("idle");
        setPosition(null);
        setConfirming(false);
        setResult(null);
        setError(status === "rebooting" ? null : "The link dropped, so the calibration stopped. Reconnect and start again.");
    });

    // Best effort: ArduPilot has no real way to cancel accel calibration, short of a reboot.
    useEffect(() => {
        return () => {
            if (phaseRef.current === "active" || phaseRef.current === "starting") {
                sendVehicleCommand({type: "cancelAccelCalibration"}).catch(() => {});
            }
        };
    }, []);

    return {calibrating, phase, step, stepIndex, confirming, error, result, start, next};
}
