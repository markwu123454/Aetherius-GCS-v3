import {useCallback} from "react";
import {useVehicle} from "@/lib/vehicle/useVehicle.ts";
import {useGyroCalibration} from "@/lib/calibration/useGyroCalibration.ts";

/** Peak deg/s on any axis: above sensor noise on a desk, below any handling. */
const STILL_THRESHOLD_DPS = 2;

/** Gated on live gyro rates, since movement while sampling gives a bad bias with no warning. */
export default function GyroCalibrationPanel() {
    const vehicle = useVehicle();
    const calibration = useGyroCalibration();

    const maxRate = vehicle.attitude
        ? Math.max(
              Math.abs(vehicle.attitude.rollRateDps),
              Math.abs(vehicle.attitude.pitchRateDps),
              Math.abs(vehicle.attitude.yawRateDps),
          )
        : null;
    const still = maxRate !== null && maxRate < STILL_THRESHOLD_DPS;

    const start = useCallback(() => {
        void calibration.start();
    }, [calibration]);

    return (
        <div className="flex w-full max-w-lg flex-col gap-6">
            <h2 className="text-heading text-text-primary">Gyroscope</h2>

            <div className="flex flex-col gap-2">
                <div className="flex items-center gap-2">
                    <span className="text-label text-text-helper">Vehicle</span>
                    <span className={`text-label ${still ? "text-state-ok" : "text-state-danger"}`}>
                        {maxRate === null ? "Waiting for attitude data…" : still ? "Still" : "Moving — hold it still"}
                    </span>
                </div>
                {maxRate !== null && (
                    <p className="text-micro text-text-helper">Peak rotation rate: {maxRate.toFixed(1)}°/s</p>
                )}
            </div>

            {calibration.result === "success" && <p className="text-label text-state-ok">Calibration complete.</p>}
            {calibration.error && <p className="text-label text-state-danger">{calibration.error}</p>}

            <button
                type="button"
                disabled={!still || calibration.calibrating}
                onClick={start}
                className="h-control-sm w-fit border border-border-subtle px-3 text-label text-text-primary hover:enabled:bg-layer-hover-01 disabled:text-text-disabled"
            >
                {calibration.calibrating ? "Calibrating — hold still…" : "Calibrate"}
            </button>
        </div>
    );
}
