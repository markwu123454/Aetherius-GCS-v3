import {invoke} from "@tauri-apps/api/core";
import {requireBackend} from "./connection.ts";

/** Mirrors the Rust `VehicleCommand` enum in `vehicle_command.rs`; add actions to both. */
export type VehicleCommand =
    | {type: "arm"}
    | {type: "disarm"}
    | {type: "setMode"; mode: number}
    | {type: "takeoff"; altitude: number}
    | {type: "returnToLaunch"}
    | {type: "land"}
    | {type: "startMission"}
    | {type: "pauseMission"}
    | {type: "resumeMission"}
    | {type: "reboot"}
    | {type: "rebootToBootloader"}
    | {type: "startAccelCalibration"}
    | {type: "confirmAccelPosition"; position: number}
    | {type: "cancelAccelCalibration"}
    | {type: "startGyroCalibration"}
    | {type: "startLevelCalibration"}
    | {type: "startCompassCalibration"}
    | {type: "cancelCompassCalibration"}
    | {type: "stopCompassFieldStream"}
    | {type: "motorTest"; motor: number; throttlePercent: number; timeoutSecs: number};

/** Resolves once the autopilot acks. Rejects with a readable message from the backend. */
export function sendVehicleCommand(command: VehicleCommand): Promise<void> {
    requireBackend();
    return invoke<void>("send_vehicle_command", {command});
}

/**
 * Fire-and-forget: `RC_CHANNELS_OVERRIDE` has no ack. `channels` is always 8 slots: PWM in
 * microseconds, `65535` to leave one as is, `0` to release it to the radio.
 */
export function sendRcOverride(channels: number[]): Promise<void> {
    requireBackend();
    return invoke<void>("send_rc_override", {channels});
}

/** Fire-and-forget; see the backend's `stop_all_motor_tests` for why not acked `motorTest`s. */
export function stopAllMotorTests(motors: number[]): Promise<void> {
    requireBackend();
    return invoke<void>("stop_all_motor_tests", {motors});
}
