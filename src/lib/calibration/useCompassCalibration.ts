import {useCallback, useRef, useState} from "react";
import {sendVehicleCommand} from "@/lib/vehicle/commands.ts";
import {useTauriEvent} from "@/lib/tauriEvent.ts";
import type {ConnectionStatus} from "@/lib/vehicle/connection.ts";
import {COMPASS_CAL_SECTION_COUNT, sectionCovered} from "./compassCalGrid.ts";

/** ArduPilot's `MagCalStatus::MAG_CAL_SUCCESS`. */
const MAG_CAL_SUCCESS = 4;

export interface CompassCalProgress {
    completionPct: number;
    /** Index-aligned with `compassCalGrid.ts`. */
    coveredMask: boolean[];
}

export interface CompassCalReport {
    success: boolean;
    /** RMS milligauss residual of ArduPilot's ellipsoid fit; lower is better. */
    fitness: number;
    /** Raw `MAG_CAL_STATUS`: 4=success, 5=failed, 6=bad_orientation, 7=bad_radius. */
    calStatus: number;
}

interface MagCalProgressEvent {
    compassId: number;
    calMask: number;
    completionPct: number;
    completionMask: number[];
}

interface MagCalReportEvent {
    compassId: number;
    calMask: number;
    calStatus: number;
    fitness: number;
}

/** Body frame (x nose, y right wing, z belly), milligauss. Only its direction is used. */
export interface MagField {
    x: number;
    y: number;
    z: number;
}

function message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/** Compass ids (0-7) in a `MAV_CMD_DO_START_MAG_CAL` bitmask. */
function idsInMask(mask: number): number[] {
    const ids: number[] = [];
    for (let bit = 0; bit < 8; bit++) {
        if (mask & (1 << bit)) {
            ids.push(bit);
        }
    }
    return ids;
}

/**
 * Compasses calibrate in parallel, each with its own progress and report. There's no "finished"
 * message for the group, so it's done once every compass in `cal_mask` has reported.
 */
export function useCompassCalibration() {
    const [calibrating, setCalibrating] = useState(false);
    const [progress, setProgress] = useState<Map<number, CompassCalProgress>>(new Map());
    const [reports, setReports] = useState<Map<number, CompassCalReport>>(new Map());
    const [field, setField] = useState<MagField | null>(null);
    const [error, setError] = useState<string | null>(null);

    // So the report handler can check for completion without waiting on a render.
    const reportsRef = useRef<Map<number, CompassCalReport>>(new Map());
    const calMaskRef = useRef<number | null>(null);

    const start = useCallback(async () => {
        setError(null);
        setProgress(new Map());
        setReports(new Map());
        setField(null);
        reportsRef.current = new Map();
        calMaskRef.current = null;
        setCalibrating(true);
        try {
            await sendVehicleCommand({type: "startCompassCalibration"});
        } catch (err) {
            setCalibrating(false);
            setError(message(err));
        }
    }, []);

    /** Every way a calibration ends goes through here. */
    const stopFieldStream = useCallback(() => {
        setField(null);
        sendVehicleCommand({type: "stopCompassFieldStream"}).catch(() => {});
    }, []);

    const cancel = useCallback(() => {
        setCalibrating(false);
        stopFieldStream();
        sendVehicleCommand({type: "cancelCompassCalibration"}).catch((err) => setError(message(err)));
    }, [stopFieldStream]);

    /** Called by the panel when progress stops while the vehicle is still rotating. */
    const stallCancel = useCallback(() => {
        setCalibrating(false);
        stopFieldStream();
        setError("Progress stalled — rotate to cover the remaining sections and try again.");
        sendVehicleCommand({type: "cancelCompassCalibration"}).catch(() => {});
    }, [stopFieldStream]);

    useTauriEvent<MagCalProgressEvent>("mag-cal-progress", (payload) => {
        if (!calibrating) {
            return;
        }
        calMaskRef.current = payload.calMask;
        const coveredMask = Array.from({length: COMPASS_CAL_SECTION_COUNT}, (_, i) =>
            sectionCovered(payload.completionMask, i),
        );
        setProgress((current) => {
            const next = new Map(current);
            next.set(payload.compassId, {completionPct: payload.completionPct, coveredMask});
            return next;
        });
    });

    useTauriEvent<MagCalReportEvent>("mag-cal-report", (payload) => {
        if (!calibrating) {
            return;
        }
        const next = new Map(reportsRef.current);
        next.set(payload.compassId, {success: payload.calStatus === MAG_CAL_SUCCESS, fitness: payload.fitness, calStatus: payload.calStatus});
        reportsRef.current = next;
        setReports(next);

        const expected = idsInMask(calMaskRef.current ?? payload.calMask);
        if (expected.length > 0 && expected.every((id) => next.has(id))) {
            setCalibrating(false);
            stopFieldStream();
        }
    });

    useTauriEvent<MagField>("mag-field", (payload) => {
        if (calibrating) {
            setField(payload);
        }
    });

    // A reboot applies the calibration and a lost link ends it, so return to the start screen.
    useTauriEvent<ConnectionStatus>("link-status", (status) => {
        if (status !== "rebooting" && status !== "lost" && status !== "disconnected" && status !== "error") return;
        setCalibrating(false);
        setProgress(new Map());
        setReports(new Map());
        setField(null);
        setError(null);
    });

    return {calibrating, progress, reports, field, error, start, cancel, stallCancel};
}
