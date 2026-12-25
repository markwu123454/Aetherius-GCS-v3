use std::{
    sync::Mutex,
    time::{Duration, Instant},
};

use mavlink::dialects::ardupilotmega::{
    COMMAND_LONG_DATA, MAG_CAL_PROGRESS_DATA, MAG_CAL_REPORT_DATA, MavCmd, MavMessage,
    RAW_IMU_DATA, RC_CHANNELS_DATA, SERVO_OUTPUT_RAW_DATA, STATUSTEXT_DATA,
};
use num_traits::ToPrimitive;
use tauri::{AppHandle, Emitter, Manager};

use crate::{commands, fence, inspector, logs, mission, params, rally, scripting, telemetry, telemetry::VehicleSnapshot};

/// How long a full-length STATUSTEXT chunk waits for a continuation. ArduPilot sends split
/// chunks back-to-back, so this only delays messages of exactly 50 bytes.
const STATUSTEXT_CHUNK_TIMEOUT: Duration = Duration::from_millis(250);

struct PendingStatustext {
    severity: u8,
    text: String,
    since: Instant,
}

/// This crate's `STATUSTEXT_DATA` lacks the `id`/`chunk_seq` extension, so a chunk filling all
/// 50 bytes is held until a same-severity chunk continues it or the timeout elapses.
#[derive(Default)]
pub struct DispatchState {
    pending_statustext: Mutex<Option<PendingStatustext>>,
}

/// The only place inbound messages are routed.
pub fn route(app: &AppHandle, snapshot: &mut VehicleSnapshot, message: &MavMessage) {
    inspector::observe(app, message);
    flush_stale_statustext(app);
    match message {
        MavMessage::AUTOPILOT_VERSION(_) => {
            telemetry::apply(snapshot, message);
            // The snapshot keeps the previous board's identity until this arrives; ESC
            // calibration needs a fresh reading to confirm the same board came back after a
            // power cycle.
            let _ = app.emit("autopilot-version", serde_json::json!({ "boardUid": snapshot.board_uid }));
            true
        }
        MavMessage::HEARTBEAT(_)
        | MavMessage::SYS_STATUS(_)
        | MavMessage::GPS_RAW_INT(_)
        | MavMessage::GLOBAL_POSITION_INT(_)
        | MavMessage::RADIO_STATUS(_)
        | MavMessage::EKF_STATUS_REPORT(_)
        | MavMessage::VIBRATION(_)
        | MavMessage::BATTERY_STATUS(_)
        | MavMessage::ATTITUDE(_)
        | MavMessage::VFR_HUD(_)
        | MavMessage::WIND(_)
        | MavMessage::NAV_CONTROLLER_OUTPUT(_)
        | MavMessage::POWER_STATUS(_)
        | MavMessage::MISSION_CURRENT(_)
        | MavMessage::HOME_POSITION(_)
        => {
            telemetry::apply(snapshot, message);
            true
        }
        MavMessage::COMMAND_ACK(data) => {
            commands::on_ack(app, data);
            true
        }
        MavMessage::PARAM_VALUE(data) => {
            params::on_value(app, data);
            true
        }
        MavMessage::STATUSTEXT(data) => {
            on_statustext(app, data);
            true
        }
        MavMessage::MISSION_REQUEST_INT(data) => {
            if !fence::try_on_mission_request_int(app, data) && !rally::try_on_mission_request_int(app, data) {
                mission::on_request_int(app, data);
            }
            true
        }
        MavMessage::MISSION_REQUEST(data) => {
            if !fence::try_on_mission_request(app, data) && !rally::try_on_mission_request(app, data) {
                mission::on_request(app, data);
            }
            true
        }
        MavMessage::MISSION_ACK(data) => {
            if !fence::try_on_mission_ack(app, data) && !rally::try_on_mission_ack(app, data) {
                mission::on_ack(app, data);
            }
            true
        }
        MavMessage::MISSION_COUNT(data) => {
            if !fence::try_on_mission_count(app, data) && !rally::try_on_mission_count(app, data) {
                mission::on_count(app, data);
            }
            true
        }
        MavMessage::MISSION_ITEM_INT(data) => {
            if !fence::try_on_mission_item_int(app, data) && !rally::try_on_mission_item_int(app, data) {
                mission::on_item_int(app, data);
            }
            true
        }
        MavMessage::FILE_TRANSFER_PROTOCOL(data) => {
            scripting::on_ftp_reply(app, data);
            true
        }
        MavMessage::SERVO_OUTPUT_RAW(data) => {
            on_servo_output_raw(app, data);
            false
        }
        MavMessage::RC_CHANNELS(data) => {
            on_rc_channels(app, data);
            true
        }
        MavMessage::COMMAND_LONG(data) => {
            on_command_long(app, data);
            true
        }
        MavMessage::MAG_CAL_PROGRESS(data) => {
            on_mag_cal_progress(app, data);
            true
        }
        MavMessage::MAG_CAL_REPORT(data) => {
            on_mag_cal_report(app, data);
            true
        }
        MavMessage::RAW_IMU(data) => {
            on_raw_imu(app, data);
            true
        }
        MavMessage::LOG_ENTRY(data) => {
            logs::on_log_entry(app, data);
            true
        }
        MavMessage::LOG_DATA(data) => {
            logs::on_log_data(app, data);
            true
        }
        _ => false,
    };
}

/// `to_str` stops at the first NUL and errors on malformed UTF-8. Chunks are joined untrimmed,
/// since a split can land on whitespace the message needs.
fn on_statustext(app: &AppHandle, data: &STATUSTEXT_DATA) {
    let Ok(raw) = data.text.to_str() else {
        return;
    };
    let full = raw.len() == 50;
    let severity = data.severity.to_u8().unwrap_or(6);

    let state = app.state::<DispatchState>();
    let mut pending = state.pending_statustext.lock().unwrap_or_else(|e| e.into_inner());

    let text = match pending.take() {
        Some(previous) if previous.severity == severity => previous.text + raw,
        Some(previous) => {
            // A different severity arrived, so the held chunk was complete.
            emit_statustext(app, previous.severity, &previous.text);
            raw.to_string()
        }
        None => raw.to_string(),
    };

    if full {
        *pending = Some(PendingStatustext { severity, text, since: Instant::now() });
    } else {
        emit_statustext(app, severity, &text);
    }
}

/// Called on every inbound message, so a held chunk surfaces even without further STATUSTEXTs.
fn flush_stale_statustext(app: &AppHandle) {
    let state = app.state::<DispatchState>();
    let mut pending = state.pending_statustext.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(previous) = pending.as_ref() {
        if previous.since.elapsed() > STATUSTEXT_CHUNK_TIMEOUT {
            emit_statustext(app, previous.severity, &previous.text);
            *pending = None;
        }
    }
}

fn emit_statustext(app: &AppHandle, severity: u8, text: &str) {
    let text = text.trim();
    if text.is_empty() {
        return;
    }
    crate::cli::console::record(app, severity, text);
    let _ = app.emit(
        "statustext",
        // 6 (INFO): a message with an unreadable severity is still worth showing.
        serde_json::json!({"severity": severity, "text": text}),
    );
}

/// port 0 is outputs 1-8, port 1 is 9-16, etc.
fn on_servo_output_raw(app: &AppHandle, data: &SERVO_OUTPUT_RAW_DATA) {
    let channels = [
        data.servo1_raw, data.servo2_raw, data.servo3_raw, data.servo4_raw,
        data.servo5_raw, data.servo6_raw, data.servo7_raw, data.servo8_raw,
    ];
    let _ = app.emit("servo-outputs", serde_json::json!({
        "port": data.port,
        "channels": channels,
    }));
}

/// `chancount` can exceed the 18 channels the message carries.
fn on_rc_channels(app: &AppHandle, data: &RC_CHANNELS_DATA) {
    let raw = [
        data.chan1_raw, data.chan2_raw, data.chan3_raw, data.chan4_raw,
        data.chan5_raw, data.chan6_raw, data.chan7_raw, data.chan8_raw,
        data.chan9_raw, data.chan10_raw, data.chan11_raw, data.chan12_raw,
        data.chan13_raw, data.chan14_raw, data.chan15_raw, data.chan16_raw,
        data.chan17_raw, data.chan18_raw,
    ];
    let count = (data.chancount as usize).min(raw.len());
    let _ = app.emit("rc-channels", serde_json::json!({"channels": raw[..count].to_vec()}));
}

/// Here the vehicle is the sender: ArduPilot drives accel calibration by pushing
/// `MAV_CMD_ACCELCAL_VEHICLE_POS`. `param1` is the orientation to hold next, or a
/// SUCCESS/FAILED sentinel.
fn on_command_long(app: &AppHandle, data: &COMMAND_LONG_DATA) {
    if data.command == MavCmd::MAV_CMD_ACCELCAL_VEHICLE_POS {
        let _ = app.emit("accel-cal-pos", serde_json::json!({"position": data.param1 as u32}));
    }
}

/// `completion_mask` is ArduPilot's 80-section geodesic-grid bitmap, decoded in
/// `compassCalGrid.ts`.
fn on_mag_cal_progress(app: &AppHandle, data: &MAG_CAL_PROGRESS_DATA) {
    let _ = app.emit(
        "mag-cal-progress",
        serde_json::json!({
            "compassId": data.compass_id,
            "calMask": data.cal_mask,
            "completionPct": data.completion_pct,
            "completionMask": data.completion_mask.to_vec(),
        }),
    );
}

/// The first compass's field in body frame, milligauss, offsets applied. ArduPilot sorts
/// calibration samples by this direction, but always sends `MAG_CAL_PROGRESS.direction_x/y/z`
/// as zero.
fn on_raw_imu(app: &AppHandle, data: &RAW_IMU_DATA) {
    let _ = app.emit(
        "mag-field",
        serde_json::json!({"x": data.xmag, "y": data.ymag, "z": data.zmag}),
    );
}

/// `fitness` is the RMS milligauss residual of ArduPilot's ellipsoid fit.
fn on_mag_cal_report(app: &AppHandle, data: &MAG_CAL_REPORT_DATA) {
    let _ = app.emit(
        "mag-cal-report",
        serde_json::json!({
            "compassId": data.compass_id,
            "calMask": data.cal_mask,
            "calStatus": data.cal_status.to_u32().unwrap_or(0),
            "fitness": data.fitness,
        }),
    );
}