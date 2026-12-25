use serde::Deserialize;
use tauri::{AppHandle, Manager};

use mavlink::dialects::ardupilotmega::{
    MavCmd, MavMessage, MavModeFlag, MavResult, MotorTestOrder, MotorTestThrottleType,
    RC_CHANNELS_OVERRIDE_DATA,
};

use crate::commands::{self, CommandError};
use crate::link::LinkState;

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum VehicleCommand {
    Arm,
    Disarm,
    SetMode { mode: u32 },
    Takeoff { altitude: f32 },
    ReturnToLaunch,
    Land,
    StartMission,
    PauseMission,
    ResumeMission,
    Reboot,
    RebootToBootloader,
    StartRadioCalibration,
    StopRadioCalibration,
    StartAccelCalibration,
    ConfirmAccelPosition { position: f32 },
    CancelAccelCalibration,
    StartGyroCalibration,
    StartLevelCalibration,
    StartCompassCalibration,
    CancelCompassCalibration,
    StopCompassFieldStream,
    // The enum-level `rename_all` doesn't rename a struct variant's fields.
    #[serde(rename_all = "camelCase")]
    MotorTest { motor: u8, throttle_percent: f32, timeout_secs: f32 },
}

/// Unused params are 0.0, `COMMAND_LONG`'s "empty".
fn to_mav_command(command: &VehicleCommand) -> (MavCmd, [f32; 7]) {
    match command {
        VehicleCommand::Arm => (
            MavCmd::MAV_CMD_COMPONENT_ARM_DISARM,
            [1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
        ),
        VehicleCommand::Disarm => (
            MavCmd::MAV_CMD_COMPONENT_ARM_DISARM,
            [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
        ),
        VehicleCommand::SetMode { mode } => (
            MavCmd::MAV_CMD_DO_SET_MODE,
            [
                MavModeFlag::MAV_MODE_FLAG_CUSTOM_MODE_ENABLED.bits() as f32,
                *mode as f32,
                0.0,
                0.0,
                0.0,
                0.0,
                0.0,
            ],
        ),
        VehicleCommand::Takeoff { altitude } => (
            MavCmd::MAV_CMD_NAV_TAKEOFF,
            [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, *altitude],
        ),
        VehicleCommand::ReturnToLaunch => (
            MavCmd::MAV_CMD_NAV_RETURN_TO_LAUNCH,
            [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
        ),
        VehicleCommand::Land => (
            MavCmd::MAV_CMD_NAV_LAND,
            [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
        ),
        VehicleCommand::StartMission => (
            MavCmd::MAV_CMD_MISSION_START,
            [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
        ),
        VehicleCommand::PauseMission => (
            MavCmd::MAV_CMD_DO_PAUSE_CONTINUE,
            [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
        ),
        VehicleCommand::ResumeMission => (
            MavCmd::MAV_CMD_DO_PAUSE_CONTINUE,
            [1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
        ),
        VehicleCommand::Reboot => (
            MavCmd::MAV_CMD_PREFLIGHT_REBOOT_SHUTDOWN,
            [1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
        ),
        VehicleCommand::RebootToBootloader => (
            // param1 = 3: reboot and hold in the bootloader.
            MavCmd::MAV_CMD_PREFLIGHT_REBOOT_SHUTDOWN,
            [3.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
        ),
        VehicleCommand::StartRadioCalibration => (
            // ArduPilot streams raw RC input while this is active, so stick extremes don't
            // affect the vehicle. param4 = 1 matches QGroundControl.
            MavCmd::MAV_CMD_PREFLIGHT_CALIBRATION,
            [0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0],
        ),
        VehicleCommand::StopRadioCalibration => (
            MavCmd::MAV_CMD_PREFLIGHT_CALIBRATION,
            [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
        ),
        VehicleCommand::StartAccelCalibration => (
            // param5 = 1: 6-position accel cal. The vehicle then drives it by pushing
            // MAV_CMD_ACCELCAL_VEHICLE_POS (see dispatch.rs).
            MavCmd::MAV_CMD_PREFLIGHT_CALIBRATION,
            [0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0],
        ),
        VehicleCommand::ConfirmAccelPosition { position } => (
            // ArduPilot checks param1 against its current step. QGroundControl's trick of
            // sending an unrelated COMMAND_ACK is unchecked and discouraged in ArduPilot's
            // source.
            MavCmd::MAV_CMD_ACCELCAL_VEHICLE_POS,
            [*position, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
        ),
        VehicleCommand::CancelAccelCalibration => (
            MavCmd::MAV_CMD_PREFLIGHT_CALIBRATION,
            [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
        ),
        VehicleCommand::StartGyroCalibration => (
            // Samples bias at rest and stores INS_GYROFFS_*. One command, held open while it
            // samples.
            MavCmd::MAV_CMD_PREFLIGHT_CALIBRATION,
            [1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
        ),
        VehicleCommand::StartLevelCalibration => (
            // param5 = 2: a gyro calibration, then the averaged tilt is saved as AHRS_TRIM_X/Y
            // (rejected above 10°).
            MavCmd::MAV_CMD_PREFLIGHT_CALIBRATION,
            [0.0, 0.0, 0.0, 0.0, 2.0, 0.0, 0.0],
        ),
        VehicleCommand::StartCompassCalibration => (
            // mask=0 (all compasses), retry=1, autosave=1 (no MAV_CMD_DO_ACCEPT_MAG_CAL
            // needed), delay=0, autoreboot=0 (the frontend prompts instead).
            MavCmd::MAV_CMD_DO_START_MAG_CAL,
            [0.0, 1.0, 1.0, 0.0, 0.0, 0.0, 0.0],
        ),
        VehicleCommand::CancelCompassCalibration => (
            MavCmd::MAV_CMD_DO_CANCEL_MAG_CAL,
            [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
        ),
        VehicleCommand::StopCompassFieldStream => (
            // Restores RAW_IMU (27) after `StartCompassCalibration` sped it up. Interval 0 is
            // the port's default rate, not "off".
            MavCmd::MAV_CMD_SET_MESSAGE_INTERVAL,
            [27.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
        ),
        VehicleCommand::MotorTest { motor, throttle_percent, timeout_secs } => (
            // param5 = 0: a single motor. param6 = default: AP_Motors' numbering, matching the
            // frame diagrams and `SERVOx_FUNCTION`; "board output order" would spin a different
            // motor than labelled.
            MavCmd::MAV_CMD_DO_MOTOR_TEST,
            [
                *motor as f32,
                MotorTestThrottleType::MOTOR_TEST_THROTTLE_PERCENT as u32 as f32,
                *throttle_percent,
                *timeout_secs,
                0.0,
                MotorTestOrder::MOTOR_TEST_ORDER_DEFAULT as u32 as f32,
                0.0,
            ],
        ),
    }
}

fn describe(error: CommandError) -> String {
    match error {
        CommandError::NotConnected => "not connected to a vehicle".to_string(),
        CommandError::Timeout => "vehicle did not acknowledge the command in time".to_string(),
        CommandError::LinkReset => "link was reset while the command was in flight".to_string(),
    }
}

#[tauri::command]
pub async fn send_vehicle_command(app: AppHandle, command: VehicleCommand) -> Result<(), String> {
    let target = app
        .state::<LinkState>()
        .target
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .ok_or_else(|| "no vehicle has been heard from yet".to_string())?;

    let (mav_cmd, params) = to_mav_command(&command);

    match commands::send_sync(&app, mav_cmd, params, target, timeout_for(&command)).await {
        Ok(MavResult::MAV_RESULT_ACCEPTED) => {
            // ArduPilot 4.x doesn't push MAG_CAL_PROGRESS (191) or MAG_CAL_REPORT (192)
            // unasked. RAW_IMU (27) feeds the coverage arrow.
            if matches!(command, VehicleCommand::StartCompassCalibration) {
                let _ = commands::send_async(
                    &app,
                    MavCmd::MAV_CMD_SET_MESSAGE_INTERVAL,
                    [27.0, 100_000.0, 0.0, 0.0, 0.0, 0.0, 0.0],
                    target,
                );
                let _ = commands::send_async(
                    &app,
                    MavCmd::MAV_CMD_SET_MESSAGE_INTERVAL,
                    [191.0, 200_000.0, 0.0, 0.0, 0.0, 0.0, 0.0],
                    target,
                );
                let _ = commands::send_async(
                    &app,
                    MavCmd::MAV_CMD_SET_MESSAGE_INTERVAL,
                    [192.0, 1_000_000.0, 0.0, 0.0, 0.0, 0.0, 0.0],
                    target,
                );
            }
            Ok(())
        }
        Ok(other) => Err(format!("vehicle rejected the command: {other:?}")),
        Err(error) => Err(describe(error)),
    }
}

fn timeout_for(command: &VehicleCommand) -> std::time::Duration {
    match command {
        // Acked only once the gyros settle; ArduPilot allows up to 30 s.
        VehicleCommand::StartGyroCalibration | VehicleCommand::StartLevelCalibration => {
            std::time::Duration::from_secs(35)
        }
        _ => std::time::Duration::from_secs(3),
    }
}

/// Not sent via `commands::send_*`, because this message has no ack; the frontend watches
/// `RC_CHANNELS` echo the override instead.
///
/// `channels` is channels 1-8: `65535` leaves one as is, `0` releases it to the radio, anything
/// else is PWM in microseconds.
#[tauri::command]
pub fn send_rc_override(app: AppHandle, channels: [u16; 8]) -> Result<(), String> {
    let link = app.state::<LinkState>();

    let target = link
        .target
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .ok_or_else(|| "no vehicle has been heard from yet".to_string())?;

    let connection = link
        .connection
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
        .ok_or_else(|| "not connected".to_string())?;

    let data = RC_CHANNELS_OVERRIDE_DATA {
        chan1_raw: channels[0],
        chan2_raw: channels[1],
        chan3_raw: channels[2],
        chan4_raw: channels[3],
        chan5_raw: channels[4],
        chan6_raw: channels[5],
        chan7_raw: channels[6],
        chan8_raw: channels[7],
        target_system: target.0,
        target_component: target.1,
        // Channels 9-18: 0 = ignore
        ..RC_CHANNELS_OVERRIDE_DATA::DEFAULT
    };

    let _ = connection.send_default(&MavMessage::RC_CHANNELS_OVERRIDE(data));
    Ok(())
}

/// Stops every motor at once, without waiting for acks. `send_vehicle_command` tracks one
/// pending sender per command type, so concurrent motor tests would clobber each other and
/// fail.
#[tauri::command]
pub fn stop_all_motor_tests(app: AppHandle, motors: Vec<u8>) -> Result<(), String> {
    let target = app
        .state::<LinkState>()
        .target
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .ok_or_else(|| "no vehicle has been heard from yet".to_string())?;

    for motor in motors {
        let _ = commands::send_async(
            &app,
            MavCmd::MAV_CMD_DO_MOTOR_TEST,
            [
                motor as f32,
                MotorTestThrottleType::MOTOR_TEST_THROTTLE_PERCENT as u32 as f32,
                0.0,
                1.0,
                0.0,
                MotorTestOrder::MOTOR_TEST_ORDER_DEFAULT as u32 as f32,
                0.0,
            ],
            target,
        );
    }
    Ok(())
}