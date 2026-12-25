//! Tauri commands for firmware flashing: the build catalog, `.apj` downloads, and the flash
//! itself, which runs on its own thread because serial I/O blocks.

use std::io::Read;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use flate2::read::GzDecoder;
use mavlink::dialects::ardupilotmega::{COMMAND_LONG_DATA, MavCmd, MavMessage};
use mavlink::MavHeader;
use serde::{Deserialize, Serialize};
use serialport::SerialPortType;
use tauri::{AppHandle, Emitter, State};

use super::bootloader::{self, ApjFirmware, UploadStage};

const MANIFEST_URL: &str = "https://firmware.ardupilot.org/manifest.json.gz";
const BOOTLOADER_BAUD: u32 = 115_200;
const READ_TIMEOUT: Duration = Duration::from_secs(2);
const FIND_BOOTLOADER_TIMEOUT: Duration = Duration::from_secs(20);
/// The two sleeps `uploader.py` uses here (0.25s + 0.3s), there to avoid serial I/O errors.
const REBOOT_SETTLE: Duration = Duration::from_millis(550);
/// Short: a board stays in its bootloader only a few seconds, and every silent port costs one
/// of these.
const PROBE_TIMEOUT: Duration = Duration::from_millis(300);

#[derive(Deserialize)]
struct ManifestEntry {
    vehicletype: String,
    platform: String,
    format: String,
    url: String,
    /// `"Copter"`, `"HELICOPTER"` or `"FIXED_WING"`: the only field separating a board's
    /// multirotor build from its heli one.
    #[serde(rename = "mav-type")]
    mav_type: String,
    #[serde(rename = "mav-firmware-version-type")]
    version_type: String,
    #[serde(rename = "mav-firmware-version-str")]
    version_str: String,
    /// e.g. `["0x3162/0x0053", ...]`. Absent from non-`.apj` rows, so it must default.
    #[serde(rename = "USBID", default)]
    usbid: Vec<String>,
    /// Checked against the bootloader's `INFO_BOARD_ID`. Absent from non-`.apj` rows, so it
    /// must default.
    #[serde(default)]
    board_id: Option<u32>,
    #[serde(default)]
    latest: i32,
    #[serde(default)]
    manufacturer: Option<String>,
    #[serde(default)]
    brand_name: Option<String>,
}

#[derive(Deserialize)]
struct Manifest {
    firmware: Vec<ManifestEntry>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct FirmwareOption {
    pub platform: String,
    pub version: String,
    pub version_type: String,
    /// Must be shown in the picker; see `ManifestEntry::mav_type`.
    pub mav_type: String,
    pub usbid: Vec<String>,
    pub board_id: Option<u32>,
    pub url: String,
    pub manufacturer: Option<String>,
    pub brand_name: Option<String>,
}

/// OFFICIAL before DEV; alphabetical order would lead with the bleeding edge.
fn version_type_rank(version_type: &str) -> u8 {
    if version_type == "OFFICIAL" {
        0
    } else {
        1
    }
}

/// Narrows <https://firmware.ardupilot.org/manifest.json.gz> (~90k entries) to `.apj` builds
/// that are `"OFFICIAL"` or `latest == 1`.
#[tauri::command]
pub async fn flash_fetch_manifest(vehicletype: String) -> Result<Vec<FirmwareOption>, String> {
    let compressed = reqwest::get(MANIFEST_URL)
        .await
        .map_err(|e| format!("could not reach firmware.ardupilot.org: {e}"))?
        .bytes()
        .await
        .map_err(|e| format!("could not download the firmware manifest: {e}"))?;

    let mut json = String::new();
    GzDecoder::new(&compressed[..])
        .read_to_string(&mut json)
        .map_err(|e| format!("could not decompress the firmware manifest: {e}"))?;

    let manifest: Manifest =
        serde_json::from_str(&json).map_err(|e| format!("could not parse the firmware manifest: {e}"))?;

    Ok(narrow_manifest(manifest, &vehicletype))
}

/// Separate from the download so it's testable offline.
fn narrow_manifest(manifest: Manifest, vehicletype: &str) -> Vec<FirmwareOption> {
    let mut options: Vec<FirmwareOption> = manifest
        .firmware
        .into_iter()
        .filter(|e| {
            e.format == "apj" && e.vehicletype == vehicletype && (e.latest == 1 || e.version_type == "OFFICIAL")
        })
        .map(|e| FirmwareOption {
            platform: e.platform,
            version: e.version_str,
            version_type: e.version_type,
            mav_type: e.mav_type,
            usbid: e.usbid,
            board_id: e.board_id,
            url: e.url,
            manufacturer: e.manufacturer,
            brand_name: e.brand_name,
        })
        .collect();

    options.sort_by(|a, b| {
        a.platform
            .cmp(&b.platform)
            .then(version_type_rank(&a.version_type).cmp(&version_type_rank(&b.version_type)))
            .then(a.mav_type.cmp(&b.mav_type))
    });
    options
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ApjSummary {
    pub board_id: u32,
    pub board_revision: u32,
    pub image_size: u64,
}

struct PreparedFirmware {
    url: String,
    firmware: ApjFirmware,
}

/// The link manager checks this so it never opens a port being flashed.
pub fn is_busy(app: &AppHandle) -> bool {
    use tauri::Manager;
    app.state::<FlashState>().busy.load(Ordering::SeqCst)
}

/// Holds the last downloaded `.apj` between `flash_prepare` and `flash_start`.
#[derive(Default)]
pub struct FlashState {
    /// Overlapping `flash_prepare` calls can finish out of order, so `flash_start` checks the
    /// source URL.
    prepared: Mutex<Option<PreparedFirmware>>,
    /// Set for the whole flash, so two can't write to one port. Lives here because the
    /// frontend's state resets on unmount.
    busy: Arc<AtomicBool>,
}

#[tauri::command]
pub async fn flash_prepare(url: String, state: State<'_, FlashState>) -> Result<ApjSummary, String> {
    let bytes = reqwest::get(&url)
        .await
        .map_err(|e| format!("could not reach {url}: {e}"))?
        .bytes()
        .await
        .map_err(|e| format!("could not download firmware: {e}"))?;

    let fw = ApjFirmware::parse(&bytes).map_err(|e| e.to_string())?;
    let summary = ApjSummary { board_id: fw.board_id, board_revision: fw.board_revision, image_size: fw.image_size };

    *state.prepared.lock().unwrap_or_else(|e| e.into_inner()) =
        Some(PreparedFirmware { url: url.clone(), firmware: fw });
    Ok(summary)
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase", tag = "stage")]
pub enum FlashProgress {
    WaitingForBootloader,
    Identify,
    Erase,
    Program { done: usize, total: usize },
    Verify,
    Reboot,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlashResult {
    pub ok: bool,
    pub message: Option<String>,
}

fn stage_event(stage: UploadStage, done: usize, total: usize) -> FlashProgress {
    match stage {
        UploadStage::Identify => FlashProgress::Identify,
        UploadStage::Erase => FlashProgress::Erase,
        UploadStage::Program => FlashProgress::Program { done, total },
        UploadStage::Verify => FlashProgress::Verify,
        UploadStage::Reboot => FlashProgress::Reboot,
    }
}

/// Releases the busy lock and sends a terminal `flash-result` even if the thread panics.
struct FlashGuard {
    app: AppHandle,
    busy: Arc<AtomicBool>,
    reported: bool,
}

impl Drop for FlashGuard {
    fn drop(&mut self) {
        self.busy.store(false, Ordering::SeqCst);
        if !self.reported {
            let _ = self.app.emit(
                "flash-result",
                FlashResult { ok: false, message: Some("the flash aborted unexpectedly".to_string()) },
            );
        }
    }
}

#[tauri::command]
pub fn flash_start(
    app: AppHandle,
    port: String,
    url: String,
    force: bool,
    state: State<FlashState>,
) -> Result<(), String> {
    let fw = {
        let prepared = state.prepared.lock().unwrap_or_else(|e| e.into_inner());
        let prepared = prepared.as_ref().ok_or_else(|| "no firmware has been prepared yet".to_string())?;
        // A `flash_prepare` for another board may have landed since the operator confirmed.
        if prepared.url != url {
            return Err(
                "the prepared firmware doesn't match the one selected — re-select the build and try again".to_string()
            );
        }
        prepared.firmware.clone()
    };

    // `compare_exchange`, so two simultaneous clicks can't both start.
    let busy = Arc::clone(&state.busy);
    if busy.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).is_err() {
        return Err("a flash is already in progress on this machine".to_string());
    }

    std::thread::spawn(move || {
        let mut guard = FlashGuard { app: app.clone(), busy, reported: false };

        let (ok, message) = match run_flash(&app, &port, &fw, force) {
            Ok(()) => (true, None),
            Err(e) => (false, Some(e)),
        };

        guard.reported = true;
        let _ = app.emit("flash-result", FlashResult { ok, message });
    });

    Ok(())
}

/// Excludes Bluetooth and other non-USB ports, which can block for seconds on open.
fn usb_ports() -> Vec<serialport::SerialPortInfo> {
    serialport::available_ports()
        .unwrap_or_default()
        .into_iter()
        .filter(|p| matches!(p.port_type, SerialPortType::UsbPort(_)))
        .collect()
}

/// A flight controller exposes several CDC ports, only one speaking MAVLink. Matching
/// vendor/product/serial targets that board alone.
fn same_device_ports(port_name: &str) -> Vec<String> {
    let ports = usb_ports();
    let identity = ports.iter().find(|p| p.port_name == port_name).and_then(|p| match &p.port_type {
        SerialPortType::UsbPort(info) => Some((info.vid, info.pid, info.serial_number.clone())),
        _ => None,
    });

    match identity {
        Some(target) => ports
            .iter()
            .filter(|p| match &p.port_type {
                SerialPortType::UsbPort(info) => {
                    (info.vid, info.pid, info.serial_number.clone()) == target
                }
                _ => false,
            })
            .map(|p| p.port_name.clone())
            .collect(),
        // Unidentifiable or already gone.
        None => vec![port_name.to_string()],
    }
}

/// Written straight to the port, to reach a board with no MAVLink connection. Sent as MAVLink
/// v1 and v2, to (1, 1) and (0, 0), since the board's real IDs are unknown; failures are
/// ignored.
fn request_reboot_to_bootloader(port_name: &str) {
    let header = MavHeader { system_id: 255, component_id: 0, sequence: 0 };

    for name in same_device_ports(port_name) {
        let Ok(mut port) = serialport::new(&name, BOOTLOADER_BAUD).timeout(PROBE_TIMEOUT).open() else {
            continue;
        };
        for (target_system, target_component) in [(1u8, 1u8), (0, 0)] {
            let message = MavMessage::COMMAND_LONG(COMMAND_LONG_DATA {
                // Reboot and hold in the bootloader.
                param1: 3.0,
                param2: 0.0,
                param3: 0.0,
                param4: 0.0,
                param5: 0.0,
                param6: 0.0,
                param7: 0.0,
                command: MavCmd::MAV_CMD_PREFLIGHT_REBOOT_SHUTDOWN,
                target_system,
                target_component,
                confirmation: 0,
            });
            let _ = mavlink::write_v2_msg(&mut port, header, &message);
            let _ = mavlink::write_v1_msg(&mut port, header, &message);
        }

        // NSH console fallback, as in `uploader.py`: wake a prompt, `reboot -b` (to
        // bootloader), then `reboot` for firmware without `-b`.
        let _ = std::io::Write::write_all(&mut port, b"\r\r\r");
        let _ = std::io::Write::write_all(&mut port, b"reboot -b\n");
        let _ = std::io::Write::write_all(&mut port, b"\r\r\r");
        let _ = std::io::Write::write_all(&mut port, b"reboot\n");

        let _ = std::io::Write::flush(&mut port);
    }
}

/// Scans every USB port: in bootloader mode a board is a different USB device, usually on a
/// different COM port, than the one selected.
fn connect_to_bootloader(
    preferred: &str,
    deadline: Instant,
) -> Result<(bootloader::SerialTransport, String), String> {
    let mut last_error: Option<String> = None;

    while Instant::now() < deadline {
        // Probe before rebooting: a board already in its bootloader must not get MAVLink/NSH
        // noise.
        let mut candidates = vec![preferred.to_string()];
        candidates.extend(usb_ports().into_iter().map(|p| p.port_name).filter(|n| n != preferred));

        for name in candidates {
            let Ok(raw) = serialport::new(&name, BOOTLOADER_BAUD).timeout(PROBE_TIMEOUT).open() else {
                continue;
            };
            let mut transport = bootloader::SerialTransport::new(raw);

            // A past deadline means exactly one attempt.
            match bootloader::wait_for_bootloader(&mut transport, Instant::now()) {
                Ok(_) => {
                    transport
                        .set_timeout(READ_TIMEOUT)
                        .map_err(|e| format!("found a bootloader on {name} but could not configure it: {e}"))?;
                    return Ok((transport, name));
                }
                Err(e) => last_error = Some(e.to_string()),
            }
        }

        if Instant::now() >= deadline {
            break;
        }

        request_reboot_to_bootloader(preferred);
        std::thread::sleep(REBOOT_SETTLE);
    }

    let secs = FIND_BOOTLOADER_TIMEOUT.as_secs();
    Err(match last_error {
        Some(e) => format!(
            "no bootloader found on any USB port within {secs}s (last: {e}). \
             If the board is running, check it's the right port; otherwise unplug and replug it and try again."
        ),
        None => format!("no USB serial ports were available to scan within {secs}s"),
    })
}

fn run_flash(app: &AppHandle, port: &str, fw: &ApjFirmware, force: bool) -> Result<(), String> {
    let _ = app.emit("flash-progress", FlashProgress::WaitingForBootloader);

    let (mut transport, _found_on) = connect_to_bootloader(port, Instant::now() + FIND_BOOTLOADER_TIMEOUT)?;

    // Only whole-percent changes are emitted; a ~1.6 MB image is ~6,500 chunks.
    let mut last_percent: Option<usize> = None;

    bootloader::upload(&mut transport, fw, force, |stage, done, total| {
        if stage == UploadStage::Program {
            let percent = done * 100 / total.max(1);
            if last_percent == Some(percent) && done != total {
                return;
            }
            last_percent = Some(percent);
        }
        let _ = app.emit("flash-progress", stage_event(stage, done, total));
    })
    .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Real manifest rows. The first two share `platform`, version and `board_id`; only
    /// `mav-type` separates multirotor from heli.
    const SAMPLE_MANIFEST: &str = r#"{
      "firmware": [
        {"vehicletype": "Copter", "platform": "CubeOrange", "format": "apj",
         "mav-type": "HELICOPTER", "mav-firmware-version-type": "OFFICIAL",
         "mav-firmware-version-str": "V4.7.0", "latest": 0,
         "url": "https://firmware.ardupilot.org/Copter/stable/CubeOrange-heli/arducopter-heli.apj"},
        {"vehicletype": "Copter", "platform": "CubeOrange", "format": "apj",
         "mav-type": "Copter", "mav-firmware-version-type": "OFFICIAL",
         "mav-firmware-version-str": "V4.7.0", "latest": 0,
         "url": "https://firmware.ardupilot.org/Copter/stable/CubeOrange/arducopter.apj"},
        {"vehicletype": "Copter", "platform": "CubeOrange", "format": "apj",
         "mav-type": "Copter", "mav-firmware-version-type": "DEV",
         "mav-firmware-version-str": "V4.8.0-dev", "latest": 1,
         "url": "https://firmware.ardupilot.org/Copter/latest/CubeOrange/arducopter.apj"},
        {"vehicletype": "Plane", "platform": "CubeOrange", "format": "apj",
         "mav-type": "FIXED_WING", "mav-firmware-version-type": "OFFICIAL",
         "mav-firmware-version-str": "V4.7.0", "latest": 0, "board_id": 140,
         "USBID": ["0x2DAE/0x1016"],
         "url": "https://firmware.ardupilot.org/Plane/stable/CubeOrange/arduplane.apj"}
      ]
    }"#;

    fn narrow(vehicletype: &str) -> Vec<FirmwareOption> {
        let manifest: Manifest = serde_json::from_str(SAMPLE_MANIFEST).expect("fixture should parse");
        narrow_manifest(manifest, vehicletype)
    }

    /// `board_id` can't catch this mix-up either, so the wrong pick would flash heli firmware
    /// onto a multirotor.
    #[test]
    fn copter_rows_carry_the_frame_class_that_distinguishes_them() {
        let options = narrow("Copter");

        let same_looking: Vec<&FirmwareOption> =
            options.iter().filter(|o| o.platform == "CubeOrange" && o.version == "V4.7.0").collect();
        assert_eq!(same_looking.len(), 2, "the fixture's two V4.7.0 builds should both survive filtering");
        assert_ne!(
            same_looking[0].mav_type, same_looking[1].mav_type,
            "two builds identical in platform, version and version type must differ in frame class"
        );
        assert!(same_looking.iter().any(|o| o.mav_type == "HELICOPTER"));
        assert!(same_looking.iter().any(|o| o.mav_type == "Copter"));
    }

    /// Checked against what the picker actually renders.
    #[test]
    fn no_two_rows_are_indistinguishable_on_screen() {
        for vehicletype in ["Copter", "Plane"] {
            let options = narrow(vehicletype);
            let mut shown: Vec<(String, String, String, String)> = options
                .iter()
                .map(|o| (o.platform.clone(), o.version.clone(), o.version_type.clone(), o.mav_type.clone()))
                .collect();
            let total = shown.len();
            shown.sort();
            shown.dedup();
            assert_eq!(shown.len(), total, "{vehicletype} has rows that render identically");
        }
    }

    #[test]
    fn recommended_builds_sort_above_bleeding_edge_ones() {
        let options = narrow("Copter");
        let cube: Vec<&str> = options
            .iter()
            .filter(|o| o.platform == "CubeOrange")
            .map(|o| o.version_type.as_str())
            .collect();
        assert_eq!(cube, ["OFFICIAL", "OFFICIAL", "DEV"], "OFFICIAL should lead, not sort alphabetically after DEV");
    }

    /// `hex`/`elf` rows lack `USBID` and `board_id`, so they must default rather than fail the
    /// parse.
    #[test]
    fn usb_ids_and_board_id_reach_the_frontend() {
        let plane = narrow("Plane");
        assert_eq!(plane.len(), 1);
        assert_eq!(plane[0].board_id, Some(140));
        // Verbatim: the manifest mixes cases, and the frontend lowercases when comparing.
        assert_eq!(plane[0].usbid, vec!["0x2DAE/0x1016".to_string()]);

        // The Copter fixture rows carry neither field.
        let copter = narrow("Copter");
        assert!(!copter.is_empty());
        assert!(copter.iter().all(|o| o.usbid.is_empty() && o.board_id.is_none()));
    }

    #[test]
    fn other_vehicle_types_are_filtered_out() {
        let plane = narrow("Plane");
        assert_eq!(plane.len(), 1);
        assert_eq!(plane[0].mav_type, "FIXED_WING");
    }
}
