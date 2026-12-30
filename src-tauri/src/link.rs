use serde::{Deserialize, Serialize};

use mavlink::{
    error::MessageReadError,
    dialects::ardupilotmega::{HEARTBEAT_DATA, MavAutopilot, MavCmd, MavMessage, MavResult, MavType},
    MavConnection,
};

use std::{
    collections::{HashMap, HashSet},
    io::ErrorKind,
    net::{SocketAddr, TcpStream, ToSocketAddrs},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use tauri::{AppHandle, Emitter, Manager};

use tauri_plugin_store::StoreExt;

use crate::dispatch;
use crate::telemetry::VehicleSnapshot;
use crate::commands::{self, AckOrSilence, CommandError};
use crate::params;
use crate::scripting;

const LOSING_AFTER: Duration = Duration::from_millis(2_500);
const SCAN_PROBE_TIMEOUT: Duration = Duration::from_millis(250);
/// Windows' own limit is ~21 seconds of SYN retries, which looks like a hang.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(3);

#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LinkStatus {
    Disconnected,
    Connecting,
    Connected,
    Losing,
    Lost,
    Rebooting,
    Disconnecting,
    Error,
}

/// `tcpout` connects out to a listening peer, which is what SITL is.
fn to_mavlink_address(endpoint: &str) -> String {
    if let Some(rest) = endpoint.strip_prefix("tcp:") {
        format!("tcpout:{rest}")
    } else if let Some(rest) = endpoint.strip_prefix("udp:") {
        format!("udpin:{rest}")
    } else {
        endpoint.to_string()
    }
}

/// Asks for every message the app needs, once the vehicle's first HEARTBEAT gives its IDs and
/// again after a silence (see `read_loop`).
///
/// Nothing can be left to the port's default rates (`MAVn_*`, `SRn_*` before 4.7): a stock
/// Pixhawk6C on Copter 4.7 has them all at 0, unlike SITL.
fn request_data_streams(app: &AppHandle, target_system: u8, target_component: u8, interval_us: f32) {
    const SERVO_OUTPUT_RAW_INTERVAL_US: f32 = 100_000.0;
    // Prearm state and GPS fix come from these, so they need to be prompt.
    const PRIMARY_STATUS_INTERVAL_US: f32 = 500_000.0;
    const STATUS_INTERVAL_US: f32 = 1_000_000.0;

    for (message_id, interval) in [
        (30.0, interval_us),                    // ATTITUDE
        (33.0, interval_us),                    // GLOBAL_POSITION_INT
        (74.0, interval_us),                    // VFR_HUD
        (65.0, interval_us),                    // RC_CHANNELS
        (36.0, SERVO_OUTPUT_RAW_INTERVAL_US),   // SERVO_OUTPUT_RAW
        (1.0, PRIMARY_STATUS_INTERVAL_US),      // SYS_STATUS
        (24.0, PRIMARY_STATUS_INTERVAL_US),     // GPS_RAW_INT
        (193.0, STATUS_INTERVAL_US),            // EKF_STATUS_REPORT
        (241.0, STATUS_INTERVAL_US),            // VIBRATION
        (147.0, STATUS_INTERVAL_US),            // BATTERY_STATUS
        (125.0, STATUS_INTERVAL_US),            // POWER_STATUS
        (42.0, STATUS_INTERVAL_US),             // MISSION_CURRENT
        (62.0, STATUS_INTERVAL_US),             // NAV_CONTROLLER_OUTPUT
        (168.0, STATUS_INTERVAL_US),            // WIND
        // ArduPilot pushes this once when home is set, usually before the GCS connected.
        (242.0, STATUS_INTERVAL_US),            // HOME_POSITION
    ] {
        let _ = commands::send_async(
            app,
            MavCmd::MAV_CMD_SET_MESSAGE_INTERVAL,
            [message_id, interval, 0.0, 0.0, 0.0, 0.0, 0.0],
            (target_system, target_component),
        );
    }
}

/// ArduPilot only sends AUTOPILOT_VERSION when asked.
fn request_autopilot_version(app: &AppHandle, target_system: u8, target_component: u8) {
    let _ = commands::send_async(
        app,
        MavCmd::MAV_CMD_REQUEST_MESSAGE,
        // AUTOPILOT_VERSION
        [148.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
        (target_system, target_component),
    );
}

#[derive(Default)]
pub struct LinkState {
    pub snapshot: Mutex<VehicleSnapshot>,
    pub generation: AtomicU64,
    pub status: Mutex<Option<LinkStatus>>,
    pub connection: Mutex<Option<Arc<dyn MavConnection<MavMessage> + Send + Sync>>>,
    /// (system_id, component_id) from the first HEARTBEAT; `None` until then.
    pub target: Mutex<Option<(u8, u8)>>,
    /// Unix milliseconds, 0 until one arrives. Lets the watchdog judge staleness while `recv()`
    /// blocks forever on an unplugged serial port.
    pub last_heartbeat_ms: AtomicU64,
    /// What a reboot reconnects to. Kept here because any page can ask for a reboot, not just
    /// the one that connected.
    pub endpoint: Mutex<Option<String>>,
    /// Set while `reboot_reconnect_loop` owns the link, so `read_loop` doesn't report a dying
    /// transport as a lost link.
    pub reconnecting: AtomicBool,
    pub available: Mutex<Vec<ScannedLink>>,
    /// Boards (UID, or address if unknown) disconnected by hand this session, which
    /// auto-connect skips. Cleared by connecting to the board or turning its auto-connect on.
    pub muted: Mutex<HashSet<String>>,
    /// What's connected or being connected to; tells a disconnect what to mute.
    pub identity: Mutex<Option<LinkIdentity>>,
    /// Why the last attempt failed, until the next one starts.
    pub error: Mutex<Option<String>>,
}

#[derive(Clone)]
pub struct LinkIdentity {
    address: String,
    candidate_uid: Option<String>,
}

impl LinkIdentity {
    /// The UID follows a board across COM port renumbering; the address is the fallback.
    fn mute_key(&self) -> String {
        self.candidate_uid.clone().unwrap_or_else(|| self.address.clone())
    }
}

/// `mavlink`'s `tcpout` has no timeout, so probe with a deadline first. Tries every resolved
/// address: on Windows `localhost` gives `::1` first, but SITL only listens on IPv4.
fn open_connection(endpoint: &str) -> Result<Arc<dyn MavConnection<MavMessage> + Send + Sync>, String> {
    if let Some(rest) = endpoint.strip_prefix("tcp:") {
        let addresses: Vec<SocketAddr> = rest
            .to_socket_addrs()
            .map_err(|error| format!("{rest} is not a valid host:port: {error}"))?
            .collect();
        if addresses.is_empty() {
            return Err(format!("{rest} did not resolve to any address"));
        }

        let mut last_error = None;
        let reached = addresses.iter().any(|address| match TcpStream::connect_timeout(address, CONNECT_TIMEOUT) {
            Ok(_) => true,
            Err(error) => {
                last_error = Some(error);
                false
            }
        });
        if !reached {
            let error = last_error.map(|e| e.to_string()).unwrap_or_default();
            return Err(format!("could not reach {rest}: {error}"));
        }
    }

    let address = to_mavlink_address(endpoint);
    mavlink::connect::<MavMessage>(&address)
        .map(|connection| Arc::new(connection) as Arc<dyn MavConnection<MavMessage> + Send + Sync>)
        .map_err(|error| format!("could not open {address}: {error}"))
}

/// Resets everything an epoch owns. Every lifecycle transition goes through here: a field one
/// path forgot would leak into the next vehicle.
///
/// Background threads pass their own generation so they can't wipe a newer link; lifecycle
/// commands pass `None` and always win. Returns whether the reset happened.
fn reset_link_state(app: &AppHandle, only_if_generation: Option<u64>) -> bool {
    let state = app.state::<LinkState>();

    // Lock order must match `read_loop` (snapshot, target, connection) to avoid a deadlock.
    let reset = {
        let mut snapshot = state.snapshot.lock().unwrap_or_else(|e| e.into_inner());
        let mut target = state.target.lock().unwrap_or_else(|e| e.into_inner());
        let mut connection = state.connection.lock().unwrap_or_else(|e| e.into_inner());

        match only_if_generation {
            Some(generation) if state.generation.load(Ordering::SeqCst) != generation => false,
            _ => {
                *snapshot = VehicleSnapshot::default();
                *target = None;
                *connection = None;
                state.last_heartbeat_ms.store(0, Ordering::SeqCst);
                true
            }
        }
    };

    if reset {
        params::clear(app);
        scripting::link_gone(app);
    }
    reset
}

/// Returns false if the generation moved on while the transport was opening (a cancel);
/// dropping `connection` then closes the socket.
fn install_link(app: &AppHandle, connection: Arc<dyn MavConnection<MavMessage> + Send + Sync>, generation: u64) -> bool {
    let state = app.state::<LinkState>();

    {
        // Checked under the lock `reset_link_state` clears under, so an attempt can't overwrite
        // the disconnect that cancelled it.
        let mut slot = state.connection.lock().unwrap_or_else(|e| e.into_inner());
        if state.generation.load(Ordering::SeqCst) != generation {
            return false;
        }
        *slot = Some(connection.clone());
        state.last_heartbeat_ms.store(0, Ordering::SeqCst);
    }

    let store = app.store("settings.json").ok();
    let settings = store.as_ref().and_then(|s| s.get("settings"));

    let prearm_interval_secs = settings
        .as_ref()
        .and_then(|s| s.get("prearmCheckInterval"))
        .and_then(|v| v.as_u64())
        .unwrap_or(3)
        .max(1);

    let telem_rate_hz = settings
        .as_ref()
        .and_then(|s| s.get("telemRateHz"))
        .and_then(|v| v.as_u64())
        .unwrap_or(20)
        .clamp(1, 20) as u32;

    let telem_interval_us = 1_000_000.0 / telem_rate_hz as f32;
    let prearm_interval = Duration::from_secs(prearm_interval_secs);

    let handle = app.clone();
    std::thread::spawn(move || read_loop(handle, connection, generation, telem_interval_us));

    let watchdog_handle = app.clone();
    std::thread::spawn(move || watchdog_loop(watchdog_handle, generation));

    let prearm_handle = app.clone();
    std::thread::spawn(move || prearm_check_loop(prearm_handle, generation, prearm_interval));

    let heartbeat_handle = app.clone();
    std::thread::spawn(move || gcs_heartbeat_loop(heartbeat_handle, generation));

    true
}

/// False for another GCS, companion computer or peripheral sharing the link. For example, SITL
/// forwards the heartbeat of `sim_vehicle.py`'s MAVProxy to its other ports. Non-autopilots
/// must send `MAV_AUTOPILOT_INVALID`.
fn is_vehicle_heartbeat(data: &HEARTBEAT_DATA) -> bool {
    data.autopilot != MavAutopilot::MAV_AUTOPILOT_INVALID && data.mavtype != MavType::MAV_TYPE_GCS
}

/// How far the boot clock must step back to count as a reboot rather than out-of-order
/// messages.
const REBOOT_CLOCK_SLACK_MS: u32 = 1_000;

fn boot_time_ms(message: &MavMessage) -> Option<u32> {
    match message {
        MavMessage::ATTITUDE(data) => Some(data.time_boot_ms),
        MavMessage::GLOBAL_POSITION_INT(data) => Some(data.time_boot_ms),
        MavMessage::SYSTEM_TIME(data) => Some(data.time_boot_ms),
        _ => None,
    }
}

fn read_loop(
    app: AppHandle,
    connection: Arc<dyn MavConnection<MavMessage> + Send + Sync>,
    generation: u64,
    telem_interval_us: f32,
) {
    let mut last_emit = Instant::now();
    let mut last_heartbeat: Option<Instant> = None;
    // Per read loop on purpose: an app-initiated reboot starts a fresh loop, and the frontend
    // already reloads on that reconnect.
    let mut last_boot_ms: Option<u32> = None;
    // `None` until known, so only a confirmed true → false transition triggers a check.
    let mut last_prearm_pass: Option<bool> = None;

    loop {
        if app.state::<LinkState>().generation.load(Ordering::SeqCst) != generation {
            return;
        }

        match connection.recv() {
            Ok((header, message)) => {
                let state = app.state::<LinkState>();

                // Drop heartbeats from anything but the vehicle locked in, so a second
                // autopilot can't take over the session. `set_status` below stays outside this
                // guard so a link with only foreign heartbeats still ages into `Losing`.
                let foreign_heartbeat = match &message {
                    MavMessage::HEARTBEAT(data) => {
                        let id = (header.system_id, header.component_id);
                        let locked = *state.target.lock().unwrap_or_else(|e| e.into_inner());
                        !is_vehicle_heartbeat(data) || locked.is_some_and(|target| target != id)
                    }
                    _ => false,
                };

                if !foreign_heartbeat {
                    if matches!(message, MavMessage::HEARTBEAT(_)) {
                        // After a silence the vehicle may have rebooted, which wipes the
                        // requested message intervals, so treat it as a fresh session.
                        let session_start = last_heartbeat.is_none_or(|at| at.elapsed() > LOSING_AFTER);
                        last_heartbeat = Some(Instant::now());
                        state.last_heartbeat_ms.store(
                            SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0),
                            Ordering::SeqCst,
                        );
                        *state.target.lock().unwrap_or_else(|e| e.into_inner()) =
                            Some((header.system_id, header.component_id));

                        if session_start {
                            request_data_streams(&app, header.system_id, header.component_id, telem_interval_us);
                            request_autopilot_version(&app, header.system_id, header.component_id);
                        }
                    }

                    // A power cycle behind an open link looks like a radio dropout; only the
                    // boot clock going backwards tells them apart. The frontend reloads
                    // parameters on this.
                    let from_vehicle = *state.target.lock().unwrap_or_else(|e| e.into_inner())
                        == Some((header.system_id, header.component_id));
                    if let (true, Some(boot_ms)) = (from_vehicle, boot_time_ms(&message)) {
                        if last_boot_ms.is_some_and(|prev| boot_ms.saturating_add(REBOOT_CLOCK_SLACK_MS) < prev) {
                            scripting::scripts_loaded(&app);
                            let _ = app.emit("vehicle-rebooted", ());
                        }
                        last_boot_ms = Some(boot_ms);
                    }

                    let mut snapshot = state.snapshot.lock().unwrap_or_else(|e| e.into_inner());
                    dispatch::route(&app, &mut snapshot, &message);
                    snapshot.since_heartbeat_ms = last_heartbeat.map(|at| at.elapsed().as_millis() as u64);

                    let current_prearm_pass = snapshot.prearm_pass;

                    if last_emit.elapsed() >= Duration::from_millis(50) {
                        last_emit = Instant::now();
                        let payload = snapshot.clone();
                        drop(snapshot);
                        let _ = app.emit("vehicle", payload);

                        if let Some(batch) = params::drain_batch(&app) {
                            let _ = app.emit("param-values", batch);
                        }
                    }

                    // Refreshes the reasons list right away instead of waiting for the periodic
                    // poll.
                    if last_prearm_pass == Some(true) && current_prearm_pass == Some(false) {
                        if let Some(target) = *state.target.lock().unwrap_or_else(|e| e.into_inner()) {
                            let _ = commands::send_async(&app, MavCmd::MAV_CMD_RUN_PREARM_CHECKS, [0.0; 7], target);
                        }
                    }
                    last_prearm_pass = current_prearm_pass;
                }
            }
            Err(MessageReadError::Parse(_)) => continue,
            Err(MessageReadError::Io(error)) => {
                if !matches!(error.kind(), ErrorKind::TimedOut | ErrorKind::WouldBlock) {
                    break;
                }
            }
        }

        if app.state::<LinkState>().generation.load(Ordering::SeqCst) != generation {
            return;
        }

        set_status(
            &app,
            match last_heartbeat {
                None => LinkStatus::Connecting,
                Some(at) if at.elapsed() > LOSING_AFTER => LinkStatus::Losing,
                Some(_) => LinkStatus::Connected,
            },
        );
    }

    // Tear down rather than leave a dead connection installed: sends to it would seem to
    // succeed, and `send_sync` would wait out its timeout. Our generation guards a link that
    // raced us.
    if reset_link_state(&app, Some(generation)) && !app.state::<LinkState>().reconnecting.load(Ordering::SeqCst) {
        set_status(&app, LinkStatus::Lost);
    }
}

/// ArduPilot's GCS failsafe relies on this. The connection is looked up each time so a
/// torn-down link, whose port the flasher may own, is never kept open.
fn gcs_heartbeat_loop(app: AppHandle, generation: u64) {
    let heartbeat = MavMessage::HEARTBEAT(HEARTBEAT_DATA {
        mavtype: MavType::MAV_TYPE_GCS,
        autopilot: MavAutopilot::MAV_AUTOPILOT_INVALID,
        mavlink_version: 3,
        ..HEARTBEAT_DATA::DEFAULT
    });

    loop {
        let state = app.state::<LinkState>();
        if state.generation.load(Ordering::SeqCst) != generation {
            return;
        }
        let connection = state.connection.lock().unwrap_or_else(|e| e.into_inner()).clone();
        if let Some(connection) = connection {
            let _ = connection.send_default(&heartbeat);
        }
        std::thread::sleep(Duration::from_secs(1));
    }
}

fn watchdog_loop(app: AppHandle, generation: u64) {
    loop {
        std::thread::sleep(Duration::from_millis(500));

        let state = app.state::<LinkState>();
        if state.generation.load(Ordering::SeqCst) != generation {
            return;
        }

        let last_ms = state.last_heartbeat_ms.load(Ordering::SeqCst);
        if last_ms == 0 {
            continue;
        }

        let now_ms = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
        if Duration::from_millis(now_ms.saturating_sub(last_ms)) > LOSING_AFTER {
            set_status(&app, LinkStatus::Losing);
        }
    }
}

/// Keeps SYS_STATUS and `PreArm:` messages current. Skipped while armed, when ArduPilot rejects
/// it.
fn prearm_check_loop(app: AppHandle, generation: u64, interval: Duration) {
    loop {
        std::thread::sleep(interval);

        let state = app.state::<LinkState>();
        if state.generation.load(Ordering::SeqCst) != generation {
            return;
        }

        let Some(target) = *state.target.lock().unwrap_or_else(|e| e.into_inner()) else {
            continue;
        };

        let armed = state.snapshot.lock().unwrap_or_else(|e| e.into_inner()).armed;
        if armed == Some(true) {
            continue;
        }

        let _ = commands::send_async(&app, MavCmd::MAV_CMD_RUN_PREARM_CHECKS, [0.0; 7], target);
    }
}

fn set_status(app: &AppHandle, status: LinkStatus) {
    let state = app.state::<LinkState>();
    let mut current = state.status.lock().unwrap_or_else(|e| e.into_inner());

    if *current == Some(status) {
        return;
    }
    *current = Some(status);
    let _ = app.emit("link-status", status);
    drop(current);
    publish(app);
}

/// `rename_all` is `serialize`-only: `usb_boards.json` spells the variants as written here.
/// `SiKRadio` needs an explicit name because camelCase would give `siKRadio`, unlike
/// `UsbBoardClass` in `connection.ts`.
#[derive(Clone, Copy, Deserialize, Serialize, PartialEq, Eq, Debug)]
#[serde(rename_all(serialize = "camelCase"))]
pub enum UsbBoardClass {
    Pixhawk,
    #[serde(rename(serialize = "sikRadio"))]
    SiKRadio,
    RtkGps,
    OpenPilot,
}

#[derive(Deserialize)]
struct UsbBoard {
    vendor_id: u16,
    product_id: u16,
    class: UsbBoardClass,
    name: String,
}

/// Cached because `scan_links` runs every few seconds. A malformed file is a build mistake, so
/// panicking is fine.
fn usb_boards() -> &'static [UsbBoard] {
    static BOARDS: std::sync::OnceLock<Vec<UsbBoard>> = std::sync::OnceLock::new();
    BOARDS.get_or_init(|| {
        serde_json::from_str(include_str!("usb_boards.json")).expect("usb_boards.json is malformed")
    })
}

/// `product_id: 0` matches any product from that vendor, for vendors that only ship flight
/// controllers.
fn identify_usb_board(vendor_id: u16, product_id: u16) -> Option<&'static UsbBoard> {
    usb_boards()
        .iter()
        .find(|board| board.vendor_id == vendor_id && (board.product_id == product_id || board.product_id == 0))
}

fn board_baud(class: UsbBoardClass) -> u32 {
    match class {
        UsbBoardClass::SiKRadio => 57_600,
        _ => 115_200,
    }
}

/// `label` is shown; `address` is what `connect_link` takes.
#[derive(Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScannedLink {
    pub label: String,
    pub address: String,
    /// `None` for SITL. Lets the flashing port picker filter out radios and GPS units.
    pub class: Option<UsbBoardClass>,
    /// `None` for SITL. Matched against the firmware manifest's `USBID`.
    pub vid: Option<u16>,
    pub pid: Option<u16>,
    /// Bare name (e.g. `COM5`): flashing opens the port directly, not via `address`.
    pub port_name: Option<String>,
    /// From `chibios_uid_from_serial`; `None` means the board can't be recognized until it has
    /// connected once.
    pub candidate_uid: Option<String>,
}

/// ChibiOS reports the STM32's 96-bit unique ID in hex as its USB serial number, the same bytes
/// as `AUTOPILOT_VERSION.uid2`, which zero-pads to 18 bytes. Padding the serial the same way
/// gives `board_uid` before connecting.
///
/// `None` for serials that don't look like that, e.g. a human-readable string.
fn chibios_uid_from_serial(serial: &str) -> Option<String> {
    const UID2_HEX_LEN: usize = 36; // 18 bytes
    if serial.is_empty()
        || serial.len() > UID2_HEX_LEN
        || serial.len() % 2 != 0
        || !serial.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return None;
    }
    let mut uid = serial.to_ascii_lowercase();
    uid.push_str(&"0".repeat(UID2_HEX_LEN - uid.len()));
    Some(uid)
}

/// A flight controller shows up as several COM ports with the same serial number; the lowest
/// interface carries MAVLink and the others never answer.
///
/// Boards without a serial number aren't deduplicated: hiding a second real board is worse than
/// listing one twice.
fn primary_interface_only(ports: Vec<serialport::SerialPortInfo>) -> Vec<serialport::SerialPortInfo> {
    // key -> (lowest interface seen, index of the port that had it)
    let mut best: HashMap<(u16, u16, String), (u8, usize)> = HashMap::new();
    let mut keep = vec![true; ports.len()];

    for (index, port) in ports.iter().enumerate() {
        let serialport::SerialPortType::UsbPort(usb) = &port.port_type else {
            continue;
        };
        let Some(serial) = usb.serial_number.clone() else {
            continue;
        };
        // No interface number sorts last.
        let interface = usb.interface.unwrap_or(u8::MAX);
        let key = (usb.vid, usb.pid, serial);

        match best.get(&key).copied() {
            Some((best_interface, _)) if best_interface <= interface => keep[index] = false,
            Some((_, previous_index)) => {
                keep[previous_index] = false;
                best.insert(key, (interface, index));
            }
            None => {
                best.insert(key, (interface, index));
            }
        }
    }

    ports.into_iter().zip(keep).filter_map(|(port, keep)| keep.then_some(port)).collect()
}

/// Blocks, so only call it from the scanner thread or an async command.
fn scan_links() -> Vec<ScannedLink> {
    let mut found = Vec::new();

    if let Ok(ports) = serialport::available_ports().map(primary_interface_only) {
        for port in ports {
            let usb = match &port.port_type {
                serialport::SerialPortType::UsbPort(usb) => Some(usb),
                _ => None,
            };
            let matched = usb.and_then(|usb| identify_usb_board(usb.vid, usb.pid));
            if let Some(board) = matched {
                let address = format!("serial:{}:{}", port.port_name, board_baud(board.class));
                found.push(ScannedLink {
                    label: board.name.clone(),
                    address,
                    class: Some(board.class),
                    vid: usb.map(|u| u.vid),
                    pid: usb.map(|u| u.pid),
                    port_name: Some(port.port_name.clone()),
                    candidate_uid: usb
                        .and_then(|usb| usb.serial_number.as_deref())
                        .and_then(chibios_uid_from_serial),
                });
            }
        }
    }

    let sitl: SocketAddr = "127.0.0.1:5760".parse().unwrap();
    if TcpStream::connect_timeout(&sitl, SCAN_PROBE_TIMEOUT).is_ok() {
        found.push(ScannedLink {
            label: "SITL".to_string(),
            address: "tcp:127.0.0.1:5760".to_string(),
            class: None,
            vid: None,
            pid: None,
            port_name: None,
            candidate_uid: None,
        });
    }

    found
}

/* Which link exists is decided only here; the frontend sends intents and renders the published
   snapshot. */

const SCAN_INTERVAL: Duration = Duration::from_secs(3);

/// Published as `link-state` on every change, and returned by `link_state` for components that
/// mount later.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkSnapshot {
    status: LinkStatus,
    endpoint: Option<String>,
    error: Option<String>,
    available: Vec<ScannedLink>,
}

fn snapshot_of(app: &AppHandle) -> LinkSnapshot {
    let state = app.state::<LinkState>();
    let status = state.status.lock().unwrap_or_else(|e| e.into_inner()).unwrap_or(LinkStatus::Disconnected);
    let endpoint = state.endpoint.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let error = state.error.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let available = state.available.lock().unwrap_or_else(|e| e.into_inner()).clone();
    LinkSnapshot {status, endpoint, error, available}
}

/// Always the whole snapshot, read fresh, so racing publishes can't leave the frontend
/// half-updated.
fn publish(app: &AppHandle) {
    let _ = app.emit("link-state", snapshot_of(app));
}

fn set_error(app: &AppHandle, error: Option<String>) {
    *app.state::<LinkState>().error.lock().unwrap_or_else(|e| e.into_inner()) = error;
    publish(app);
}

fn is_idle(app: &AppHandle) -> bool {
    matches!(
        *app.state::<LinkState>().status.lock().unwrap_or_else(|e| e.into_inner()),
        None | Some(LinkStatus::Disconnected)
    )
}

fn rescan(app: &AppHandle) -> Vec<ScannedLink> {
    let found = scan_links();
    let state = app.state::<LinkState>();
    let changed = {
        let mut available = state.available.lock().unwrap_or_else(|e| e.into_inner());
        let changed = *available != found;
        *available = found.clone();
        changed
    };
    if changed {
        publish(app);
    }
    found
}

/// Connects only when exactly one saved board is present, rather than guess between several.
/// Never while flashing.
fn try_auto_connect(app: &AppHandle) {
    if crate::firmware::flash::is_busy(app) || !is_idle(app) {
        return;
    }
    let state = app.state::<LinkState>();
    let candidates: Vec<String> = {
        let available = state.available.lock().unwrap_or_else(|e| e.into_inner());
        let muted = state.muted.lock().unwrap_or_else(|e| e.into_inner());
        available
            .iter()
            .filter(|link| {
                let Some(uid) = &link.candidate_uid else { return false };
                !muted.contains(uid)
                    && crate::vehicle_profile::get_board_profile(app.clone(), uid.clone()).is_ok_and(|p| p.auto_connect)
            })
            .map(|link| link.address.clone())
            .collect()
    };
    if let [address] = candidates.as_slice() {
        begin_connect(app, address.clone());
    }
}

/// Scans only while "disconnected": a live link's port shouldn't be probed, and after
/// "lost"/"error" reconnecting would fight the operator.
pub fn start_link_manager(app: AppHandle) {
    std::thread::spawn(move || loop {
        if is_idle(&app) {
            rescan(&app);
            try_auto_connect(&app);
        }
        std::thread::sleep(SCAN_INTERVAL);
    });
}

/// The one path every connect goes through. Returns immediately; the outcome arrives in the
/// published snapshot. Un-mutes the board.
fn begin_connect(app: &AppHandle, endpoint: String) {
    let state = app.state::<LinkState>();
    // The previous epoch must end before the worker starts; only the blocking open is handed
    // off.
    let generation = state.generation.fetch_add(1, Ordering::SeqCst) + 1;
    reset_link_state(app, None);

    let candidate_uid = state
        .available
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .iter()
        .find(|link| link.address == endpoint)
        .and_then(|link| link.candidate_uid.clone());
    let identity = LinkIdentity {address: endpoint.clone(), candidate_uid};
    state.muted.lock().unwrap_or_else(|e| e.into_inner()).remove(&identity.mute_key());
    *state.identity.lock().unwrap_or_else(|e| e.into_inner()) = Some(identity);
    *state.endpoint.lock().unwrap_or_else(|e| e.into_inner()) = Some(endpoint.clone());
    *state.error.lock().unwrap_or_else(|e| e.into_inner()) = None;
    set_status(app, LinkStatus::Connecting);
    publish(app);

    let handle = app.clone();
    std::thread::spawn(move || {
        let connection = match open_connection(&endpoint) {
            Ok(connection) => connection,
            Err(error) => {
                let state = handle.state::<LinkState>();
                if state.generation.load(Ordering::SeqCst) == generation {
                    *state.identity.lock().unwrap_or_else(|e| e.into_inner()) = None;
                    *state.error.lock().unwrap_or_else(|e| e.into_inner()) = Some(error);
                    set_status(&handle, LinkStatus::Error);
                    publish(&handle);
                }
                return;
            }
        };

        // Returns false if cancelled while the open blocked.
        install_link(&handle, connection, generation);
    });
}

#[tauri::command]
pub async fn connect_link(endpoint: String, app: AppHandle) {
    scripting::close_open_file(&app).await;
    begin_connect(&app, endpoint);
}

#[tauri::command]
pub fn link_state(app: AppHandle) -> LinkSnapshot {
    snapshot_of(&app)
}

/// Runs now instead of at the next tick; the firmware page's port picker uses the return value.
#[tauri::command(async)]
pub fn refresh_links(app: AppHandle) -> Vec<ScannedLink> {
    rescan(&app)
}

/// Called when auto-connect is turned on, which should override an earlier manual disconnect.
pub fn unmute(app: &AppHandle, uid: &str) {
    app.state::<LinkState>().muted.lock().unwrap_or_else(|e| e.into_inner()).remove(uid);
}

/// Mutes the board so auto-connect doesn't put it straight back. Bumping the generation first
/// also cancels a connect in flight.
#[tauri::command]
pub async fn disconnect_link(app: AppHandle) {
    scripting::close_open_file(&app).await;
    let state = app.state::<LinkState>();
    set_status(&app, LinkStatus::Disconnecting);
    state.generation.fetch_add(1, Ordering::SeqCst);
    reset_link_state(&app, None);
    if let Some(identity) = state.identity.lock().unwrap_or_else(|e| e.into_inner()).take() {
        state.muted.lock().unwrap_or_else(|e| e.into_inner()).insert(identity.mute_key());
    }
    *state.endpoint.lock().unwrap_or_else(|e| e.into_inner()) = None;
    *state.error.lock().unwrap_or_else(|e| e.into_inner()) = None;
    set_status(&app, LinkStatus::Disconnected);
    publish(&app);
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `usb_boards.json` is parsed lazily, so a type mismatch would otherwise abort at runtime.
    #[test]
    fn usb_boards_json_matches_the_types_it_deserializes_into() {
        let boards = usb_boards();
        assert!(!boards.is_empty(), "the board table should not be empty");
        assert!(
            boards.iter().any(|b| b.class == UsbBoardClass::Pixhawk),
            "the board table should contain at least one flashable flight controller"
        );
    }

    /// Only reaches the board table if this machine has a serial port, so it can't replace the
    /// test above. Asserts shape only, since what's plugged in varies.
    #[test]
    fn scan_links_serializes_for_the_frontend_without_panicking() {
        let json = serde_json::to_value(scan_links()).expect("scanned links should serialize");
        for link in json.as_array().expect("an array") {
            assert!(link.get("label").is_some_and(|v| v.is_string()));
            assert!(link.get("address").is_some_and(|v| v.is_string()));
            // `FirmwarePage` reads `portName`.
            assert!(link.get("portName").is_some());
            assert!(link.get("class").is_some());
        }
    }

    fn usb_port(name: &str, vid: u16, pid: u16, interface: Option<u8>, serial: Option<&str>) -> serialport::SerialPortInfo {
        serialport::SerialPortInfo {
            port_name: name.to_string(),
            port_type: serialport::SerialPortType::UsbPort(serialport::UsbPortInfo {
                vid,
                pid,
                serial_number: serial.map(str::to_string),
                manufacturer: None,
                product: None,
                interface,
            }),
        }
    }

    fn names(ports: Vec<serialport::SerialPortInfo>) -> Vec<String> {
        ports.into_iter().map(|p| p.port_name).collect()
    }

    /// What a real Pixhawk 6C reports: one serial number, two COM ports. Only interface 0
    /// speaks MAVLink.
    #[test]
    fn a_boards_second_usb_interface_is_not_offered_as_a_second_board() {
        let ports = vec![
            usb_port("COM12", 0x3162, 0x0053, Some(2), Some("350048001451333531333639")),
            usb_port("COM11", 0x3162, 0x0053, Some(0), Some("350048001451333531333639")),
        ];
        assert_eq!(names(primary_interface_only(ports)), ["COM11"]);
    }

    /// Enumeration order must not decide the winner.
    #[test]
    fn the_lowest_interface_wins_regardless_of_enumeration_order() {
        let low_first = vec![
            usb_port("COM11", 0x3162, 0x0053, Some(0), Some("A")),
            usb_port("COM12", 0x3162, 0x0053, Some(2), Some("A")),
        ];
        assert_eq!(names(primary_interface_only(low_first)), ["COM11"]);
    }

    /// Two of the same board differ only by serial number.
    #[test]
    fn two_identical_boards_both_survive() {
        let ports = vec![
            usb_port("COM11", 0x3162, 0x0053, Some(0), Some("BOARD-A")),
            usb_port("COM12", 0x3162, 0x0053, Some(2), Some("BOARD-A")),
            usb_port("COM21", 0x3162, 0x0053, Some(0), Some("BOARD-B")),
            usb_port("COM22", 0x3162, 0x0053, Some(2), Some("BOARD-B")),
        ];
        assert_eq!(names(primary_interface_only(ports)), ["COM11", "COM21"]);
    }

    /// Listing a board twice is recoverable; hiding a real one is not.
    #[test]
    fn ports_without_a_serial_number_are_left_alone() {
        let ports = vec![
            usb_port("COM3", 0x1209, 0x5741, Some(0), None),
            usb_port("COM4", 0x1209, 0x5741, Some(2), None),
        ];
        assert_eq!(names(primary_interface_only(ports)), ["COM3", "COM4"]);
    }

    /// `connection.ts` matches these strings.
    #[test]
    fn usb_board_class_serializes_to_the_names_the_frontend_declares() {
        let names: Vec<String> = [
            UsbBoardClass::Pixhawk,
            UsbBoardClass::SiKRadio,
            UsbBoardClass::RtkGps,
            UsbBoardClass::OpenPilot,
        ]
        .iter()
        .map(|c| serde_json::to_string(c).unwrap())
        .collect();
        assert_eq!(names, [r#""pixhawk""#, r#""sikRadio""#, r#""rtkGps""#, r#""openPilot""#]);
    }

    /// A real Pixhawk 6C serial number. The result must equal what `autopilot_version::apply`
    /// derives from `uid2`, or saved auto-connect breaks.
    #[test]
    fn derives_the_same_uid_a_real_pixhawk_6c_reports_over_mavlink() {
        assert_eq!(
            chibios_uid_from_serial("350048001451333531333639").as_deref(),
            Some("350048001451333531333639000000000000"),
        );
    }

    #[test]
    fn rejects_serials_that_dont_look_like_a_chip_uid() {
        assert_eq!(chibios_uid_from_serial(""), None); // empty
        assert_eq!(chibios_uid_from_serial("NOTHEX12345678901234567"), None); // non-hex
        assert_eq!(chibios_uid_from_serial("abc"), None); // odd length
        // Longer than the 18-byte uid2 field.
        assert_eq!(chibios_uid_from_serial(&"ab".repeat(19)), None);
    }

    #[test]
    fn is_case_insensitive() {
        assert_eq!(
            chibios_uid_from_serial("350048001451333531333639"),
            chibios_uid_from_serial("350048001451333531333639".to_uppercase().as_str()),
        );
    }
}

const REBOOT_DEADLINE: Duration = Duration::from_secs(20);
/// ArduPilot's override for refusing to reboot while armed (param 6, `handle_preflight_reboot`
/// in GCS_Common.cpp). Only sent after the operator confirms.
const FORCE_REBOOT_MAGIC: f32 = 20190226.0;

/// Done only when a HEARTBEAT arrives: a port can open mid-boot and drop again as USB
/// re-enumerates, which means retry, not lost.
fn reboot_reconnect_loop(app: AppHandle, endpoint: String, mut generation: u64) {
    let deadline = Instant::now() + REBOOT_DEADLINE;
    let state = app.state::<LinkState>();

    let outcome = 'outer: loop {
        std::thread::sleep(Duration::from_secs(2));

        // A connect_link or disconnect_link call superseded us.
        if state.generation.load(Ordering::SeqCst) != generation {
            break None;
        }
        if Instant::now() >= deadline {
            break Some(LinkStatus::Lost);
        }

        let Ok(connection) = open_connection(&endpoint) else {
            continue;
        };

        // Compare-exchange lets a disconnect that landed during the open win.
        if state
            .generation
            .compare_exchange(generation, generation + 1, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            break None;
        }
        generation += 1;
        if !install_link(&app, connection, generation) {
            break None;
        }

        loop {
            std::thread::sleep(Duration::from_millis(250));
            if state.generation.load(Ordering::SeqCst) != generation {
                break 'outer None;
            }
            if state.last_heartbeat_ms.load(Ordering::SeqCst) != 0 {
                break 'outer None; // read_loop has already published Connected
            }
            let alive = state.connection.lock().unwrap_or_else(|e| e.into_inner()).is_some();
            if !alive {
                // Still coming up; put the status back and reopen.
                set_status(&app, LinkStatus::Rebooting);
                continue 'outer;
            }
            if Instant::now() >= deadline {
                // Open but silent: read_loop keeps listening and publishes Connected if the
                // vehicle turns up.
                break 'outer None;
            }
        }
    };

    state.reconnecting.store(false, Ordering::SeqCst);
    if let Some(status) = outcome {
        if state.generation.load(Ordering::SeqCst) == generation {
            set_status(&app, status);
        }
    }
}

/// Waits for the ack first, since ArduPilot refuses while armed unless forced; silence without
/// an ack counts as rebooting. `force` is only set after the operator confirms.
#[tauri::command]
pub async fn reboot_link(force: bool, app: AppHandle) -> Result<(), String> {
    let state = app.state::<LinkState>();
    let target = state
        .target
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .ok_or_else(|| "no vehicle has been heard from yet".to_string())?;
    let endpoint = state
        .endpoint
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
        .ok_or_else(|| "not connected".to_string())?;

    let params = [1.0, 0.0, 0.0, 0.0, 0.0, if force { FORCE_REBOOT_MAGIC } else { 0.0 }, 0.0];
    let outcome = commands::send_expecting_silence(
        &app,
        MavCmd::MAV_CMD_PREFLIGHT_REBOOT_SHUTDOWN,
        params,
        target,
        3,
        Duration::from_millis(1500),
    )
    .await;

    let refused = match outcome {
        Ok(AckOrSilence::Ack(MavResult::MAV_RESULT_ACCEPTED)) | Ok(AckOrSilence::Silent) => None,
        Ok(AckOrSilence::Ack(MavResult::MAV_RESULT_FAILED)) => {
            let armed = state.snapshot.lock().unwrap_or_else(|e| e.into_inner()).armed == Some(true);
            Some(if armed {
                "The vehicle refused to reboot because it's armed.".to_string()
            } else {
                "The vehicle refused to reboot.".to_string()
            })
        }
        Ok(AckOrSilence::Ack(other)) => Some(format!("The vehicle refused to reboot ({other:?}).")),
        Err(CommandError::Timeout) => {
            Some("No answer from the vehicle, so it didn't reboot. Check the link and try again.".to_string())
        }
        Err(CommandError::NotConnected) => Some("not connected".to_string()),
        Err(CommandError::LinkReset) => Some("The link changed before the vehicle answered.".to_string()),
    };
    if let Some(reason) = refused {
        set_error(&app, Some(reason.clone()));
        return Err(reason);
    }
    set_error(&app, None);

    let generation = state.generation.fetch_add(1, Ordering::SeqCst) + 1;
    state.reconnecting.store(true, Ordering::SeqCst);
    reset_link_state(&app, None);
    set_status(&app, LinkStatus::Rebooting);

    let handle = app.clone();
    std::thread::spawn(move || reboot_reconnect_loop(handle, endpoint, generation));

    Ok(())
}