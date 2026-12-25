use std::{
    collections::HashMap,
    io,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use mavlink::{
    dialects::ardupilotmega::{
        LOG_DATA_DATA, LOG_ENTRY_DATA, LOG_REQUEST_DATA_DATA, LOG_REQUEST_END_DATA, LOG_REQUEST_LIST_DATA,
        MavMessage,
    },
    MavConnection,
};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::mpsc;

use crate::{link::LinkState, vehicle_profile};

pub mod analysis;
pub mod parser;

/// Fixed by the protocol.
const LOG_CHUNK_BYTES: u32 = 90;

const LOG_LIST_POLL_INTERVAL: Duration = Duration::from_millis(200);
/// Wait per round before re-sending `LOG_REQUEST_LIST`.
const LOG_LIST_ROUND_TIMEOUT: Duration = Duration::from_secs(2);
const LOG_LIST_MAX_ROUNDS: u32 = 5;

/// Silence before the missing range is asked for again.
const LOG_STALL_TIMEOUT: Duration = Duration::from_secs(1);
/// Consecutive re-requests that may bring back nothing before giving up.
const LOG_STALL_MAX_RETRIES: u32 = 5;
/// The frontend matches on this to skip showing it as an error.
const CANCELLED: &str = "cancelled";
/// A log can be tens of thousands of chunks; one event each would flood IPC.
const PROGRESS_EMIT_INTERVAL: Duration = Duration::from_millis(150);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogEntry {
    pub id: u16,
    pub time_utc: u32,
    pub size: u32,
}

struct LogChunk {
    ofs: u32,
    id: u16,
    count: u8,
    data: [u8; 90],
}

#[derive(Default)]
pub struct LogsState {
    /// Seen since the current `list_logs` call, keyed by log id.
    entries: Mutex<HashMap<u16, LogEntry>>,
    /// Every `LOG_ENTRY` in a listing reports the same total.
    total: Mutex<Option<u16>>,
    /// One download at a time: a second replaces this, and the first then fails.
    chunk_sink: Mutex<Option<mpsc::UnboundedSender<LogChunk>>>,
    /// Id to stop, set by `cancel_download` and cleared when a download starts.
    cancel: Mutex<Option<u16>>,
}

pub fn on_log_entry(app: &AppHandle, data: &LOG_ENTRY_DATA) {
    let state = app.state::<LogsState>();
    state
        .entries
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(data.id, LogEntry { id: data.id, time_utc: data.time_utc, size: data.size });
    *state.total.lock().unwrap_or_else(|e| e.into_inner()) = Some(data.num_logs);
}

/// Runs on the link's read thread.
pub fn on_log_data(app: &AppHandle, data: &LOG_DATA_DATA) {
    if let Some(sender) = app.state::<LogsState>().chunk_sink.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
        let _ = sender.send(LogChunk { ofs: data.ofs, id: data.id, count: data.count, data: data.data });
    }
}

/// Removes a download's `chunk_sink` on every exit path, unless another download has replaced
/// it.
struct ChunkSinkGuard<'a> {
    app: &'a AppHandle,
    sender: mpsc::UnboundedSender<LogChunk>,
}

impl<'a> ChunkSinkGuard<'a> {
    fn install(app: &'a AppHandle) -> (Self, mpsc::UnboundedReceiver<LogChunk>) {
        let (sender, receiver) = mpsc::unbounded_channel();
        *app.state::<LogsState>().chunk_sink.lock().unwrap_or_else(|e| e.into_inner()) = Some(sender.clone());
        (Self { app, sender }, receiver)
    }
}

impl Drop for ChunkSinkGuard<'_> {
    fn drop(&mut self) {
        let state = self.app.state::<LogsState>();
        let mut sink = state.chunk_sink.lock().unwrap_or_else(|e| e.into_inner());
        if sink.as_ref().is_some_and(|current| current.same_channel(&self.sender)) {
            *sink = None;
        }
    }
}

fn current_link(app: &AppHandle) -> Result<(Arc<dyn MavConnection<MavMessage> + Send + Sync>, (u8, u8)), String> {
    let link = app.state::<LinkState>();
    let connection = link
        .connection
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
        .ok_or_else(|| "no vehicle has been heard from yet".to_string())?;
    let target = link
        .target
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .ok_or_else(|| "no vehicle has been heard from yet".to_string())?;
    Ok((connection, target))
}

/// Asks for ids 0..0xFFFF (ArduPilot's "everything") and re-sends while entries are missing,
/// since radio links drop packets.
#[tauri::command]
pub async fn list_logs(app: AppHandle) -> Result<Vec<LogEntry>, String> {
    let (connection, target) = current_link(&app)?;
    let state = app.state::<LogsState>();
    state.entries.lock().unwrap_or_else(|e| e.into_inner()).clear();
    *state.total.lock().unwrap_or_else(|e| e.into_inner()) = None;

    for _ in 0..LOG_LIST_MAX_ROUNDS {
        let request =
            LOG_REQUEST_LIST_DATA { start: 0, end: 0xFFFF, target_system: target.0, target_component: target.1 };
        let _ = connection.send_default(&MavMessage::LOG_REQUEST_LIST(request));

        let deadline = Instant::now() + LOG_LIST_ROUND_TIMEOUT;
        while Instant::now() < deadline {
            tokio::time::sleep(LOG_LIST_POLL_INTERVAL).await;
            if list_complete(&app) {
                return Ok(sorted_entries(&app));
            }
        }
    }

    let entries = sorted_entries(&app);
    if entries.is_empty() {
        Err("the vehicle never responded to the log list request".to_string())
    } else {
        // A partial list beats discarding everything.
        Ok(entries)
    }
}

fn list_complete(app: &AppHandle) -> bool {
    let state = app.state::<LogsState>();
    let total = *state.total.lock().unwrap_or_else(|e| e.into_inner());
    match total {
        None => false,
        Some(0) => true,
        Some(n) => state.entries.lock().unwrap_or_else(|e| e.into_inner()).len() == n as usize,
    }
}

fn sorted_entries(app: &AppHandle) -> Vec<LogEntry> {
    let mut entries: Vec<LogEntry> =
        app.state::<LogsState>().entries.lock().unwrap_or_else(|e| e.into_inner()).values().cloned().collect();
    entries.sort_by_key(|e| e.id);
    entries
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DownloadProgress {
    id: u16,
    received: u32,
    total: u32,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadedLog {
    pub id: u16,
    pub path: String,
    /// Bytes on disk. ArduPilot reuses log numbers after an erase, so only id and size together
    /// identify a log.
    pub size: u64,
}

/// `00000042.bin`, then `00000042-2.bin`, `00000042-3.bin`, … for later logs with the same
/// number.
fn log_file_name(id: u16, copy: u32) -> String {
    if copy <= 1 {
        format!("{id:08}.bin")
    } else {
        format!("{id:08}-{copy}.bin")
    }
}

/// Only `.bin`: older builds wrote `<id>.json` sidecars into the same folder.
pub(crate) fn parse_log_file_name(name: &str) -> Option<u16> {
    let stem = name.strip_suffix(".bin")?;
    let id = match stem.split_once('-') {
        Some((id, copy)) => {
            copy.parse::<u32>().ok().filter(|&n| n >= 2)?;
            id
        }
        None => stem,
    };
    id.parse::<u16>().ok()
}

/// ArduPilot reuses log numbers after an erase, so an existing file may be a different flight.
/// Identical bytes return `true` (already saved); any other file is never overwritten.
fn save_path_for(dir: &Path, id: u16, bytes: &[u8]) -> io::Result<(PathBuf, bool)> {
    let mut copy = 1;
    loop {
        let path = dir.join(log_file_name(id, copy));
        match std::fs::metadata(&path) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok((path, false)),
            Err(e) => return Err(e),
            Ok(meta) => {
                if meta.len() == bytes.len() as u64 && std::fs::read(&path)? == bytes {
                    return Ok((path, true));
                }
            }
        }
        copy += 1;
    }
}

/// Sizes are included because an id alone can match a different log.
#[tauri::command]
pub fn list_downloaded_logs(app: AppHandle) -> Result<Vec<DownloadedLog>, String> {
    let dir = vehicle_profile::vehicle_dir(&app)?.join("logs");
    if !dir.is_dir() {
        return Ok(Vec::new());
    }
    let mut out = Vec::new();
    for entry in std::fs::read_dir(&dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path();
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let Some(id) = path.file_name().and_then(|s| s.to_str()).and_then(parse_log_file_name) else {
            continue;
        };
        out.push(DownloadedLog { id, path: path.to_string_lossy().to_string(), size: meta.len() });
    }
    Ok(out)
}

/// No-op unless `id` is the download in progress.
#[tauri::command]
pub fn cancel_download(app: AppHandle, id: u16) {
    *app.state::<LogsState>().cancel.lock().unwrap_or_else(|e| e.into_inner()) = Some(id);
}

fn is_cancelled(app: &AppHandle, id: u16) -> bool {
    *app.state::<LogsState>().cancel.lock().unwrap_or_else(|e| e.into_inner()) == Some(id)
}

/// Saves to `$APPDATA/<vehicle>/logs/`, where `<vehicle>` is the board's UID or `unknown`.
/// `size` comes from `list_logs`.
///
/// `LOG_REQUEST_END` is sent on every exit path so ArduPilot resumes normal logging.
#[tauri::command]
pub async fn download_log(app: AppHandle, id: u16, size: u32) -> Result<String, String> {
    let (path, _) = download(&app, id, size, &|_, _| {}).await?;
    Ok(path.to_string_lossy().to_string())
}

pub(crate) fn logs_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(vehicle_profile::vehicle_dir(app)?.join("logs"))
}

/// What the last `list_logs` found, without asking the vehicle again.
pub(crate) fn cached_entries(app: &AppHandle) -> Vec<LogEntry> {
    sorted_entries(app)
}

/// Returns the path and whether that exact log was already on disk. `on_progress` gets
/// `(received, total)`.
pub(crate) async fn download(
    app: &AppHandle,
    id: u16,
    size: u32,
    on_progress: &(dyn Fn(u32, u32) + Sync),
) -> Result<(PathBuf, bool), String> {
    let (connection, target) = current_link(app)?;
    *app.state::<LogsState>().cancel.lock().unwrap_or_else(|e| e.into_inner()) = None;

    let result = fetch_all_chunks(app, &connection, target, id, size, on_progress).await;

    let _ = connection.send_default(&MavMessage::LOG_REQUEST_END(LOG_REQUEST_END_DATA {
        target_system: target.0,
        target_component: target.1,
    }));

    let bytes = result?;

    let dir = logs_dir(app)?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let (path, already_saved) = save_path_for(&dir, id, &bytes).map_err(|e| e.to_string())?;
    if !already_saved {
        std::fs::write(&path, &bytes).map_err(|e| e.to_string())?;
    }
    Ok((path, already_saved))
}

/// Half-open `[start, end)` chunk indices; `None` once all are in.
fn next_missing_run(have: &[bool], chunks: usize) -> Option<(usize, usize)> {
    let have = &have[..chunks.min(have.len())];
    let start = have.iter().position(|&got| !got)?;
    let end = have[start..].iter().position(|&got| got).map_or(have.len(), |n| start + n);
    Some((start, end))
}

/// The byte range to ask for and the chunk index just past it.
#[derive(Debug, PartialEq)]
struct RangeRequest {
    ofs: u32,
    count: u32,
    last: usize,
}

/// Rebuilds a log from `LOG_DATA` replies that may arrive out of order, twice, or not at all.
/// No I/O, so it's testable.
struct LogAssembly {
    id: u16,
    bytes: Vec<u8>,
    have: Vec<bool>,
    /// `LOG_ENTRY`'s size, until a short reply shows the data ends sooner.
    end: u32,
    received: u32,
}

impl LogAssembly {
    fn new(id: u16, size: u32) -> Self {
        Self {
            id,
            bytes: vec![0; size as usize],
            have: vec![false; (size as usize).div_ceil(LOG_CHUNK_BYTES as usize)],
            end: size,
            received: 0,
        }
    }

    fn next_request(&self) -> Option<RangeRequest> {
        let chunk = LOG_CHUNK_BYTES as usize;
        let (first, last) = next_missing_run(&self.have, (self.end as usize).div_ceil(chunk))?;
        let ofs = (first * chunk) as u32;
        Some(RangeRequest { ofs, count: ((last * chunk) as u32).min(self.end) - ofs, last })
    }

    /// Returns whether it added anything new, and whether it ends the wait for `request`. A
    /// late reply to an earlier request never ends the wait.
    fn accept(&mut self, chunk: &LogChunk, request: &RangeRequest) -> (bool, bool) {
        if chunk.id != self.id || chunk.ofs % LOG_CHUNK_BYTES != 0 || chunk.ofs >= self.end {
            return (false, false);
        }

        let index = (chunk.ofs / LOG_CHUNK_BYTES) as usize;
        let got = (chunk.count as usize).min(LOG_CHUNK_BYTES as usize);
        let end_of_log = got < LOG_CHUNK_BYTES as usize;
        if end_of_log {
            self.end = self.end.min(chunk.ofs + got as u32);
        }

        let mut added = false;
        if got > 0 && !self.have[index] {
            let start = chunk.ofs as usize;
            let got = got.min(self.bytes.len() - start);
            self.bytes[start..start + got].copy_from_slice(&chunk.data[..got]);
            self.have[index] = true;
            self.received += got as u32;
            added = true;
        }

        (added, end_of_log || index + 1 == request.last)
    }

    /// `(received, total)`
    fn progress(&self) -> (u32, u32) {
        (self.received.min(self.end), self.end)
    }

    fn finish(mut self) -> Vec<u8> {
        self.bytes.truncate(self.end as usize);
        self.bytes
    }
}

/// Requests byte ranges, not single chunks: a round trip per 90-byte chunk caps a SiK radio at
/// ~300 B/s. The first request covers the whole log, then missing runs are re-requested.
///
/// A reply shorter than a full chunk is ArduPilot's end-of-log, which can come before the size
/// `LOG_ENTRY` gave.
async fn fetch_all_chunks(
    app: &AppHandle,
    connection: &Arc<dyn MavConnection<MavMessage> + Send + Sync>,
    target: (u8, u8),
    id: u16,
    size: u32,
    on_progress: &(dyn Fn(u32, u32) + Sync),
) -> Result<Vec<u8>, String> {
    let mut log = LogAssembly::new(id, size);
    let mut last_emit = Instant::now();
    let mut stalls = 0;

    let (_sink, mut replies) = ChunkSinkGuard::install(app);

    let mut report = |(received, total): (u32, u32), force: bool| {
        if force || last_emit.elapsed() >= PROGRESS_EMIT_INTERVAL {
            let _ = app.emit("log-download-progress", DownloadProgress { id, received, total });
            on_progress(received, total);
            last_emit = Instant::now();
        }
    };

    while let Some(request) = log.next_request() {
        if is_cancelled(app, id) {
            return Err(CANCELLED.to_string());
        }

        let _ = connection.send_default(&MavMessage::LOG_REQUEST_DATA(LOG_REQUEST_DATA_DATA {
            ofs: request.ofs,
            count: request.count,
            id,
            target_system: target.0,
            target_component: target.1,
        }));

        // Collect until the range's last chunk arrives, or silence if that one was lost.
        let mut progressed = false;
        while let Ok(reply) = tokio::time::timeout(LOG_STALL_TIMEOUT, replies.recv()).await {
            // The sender lives in `_sink` for as long as this loop does.
            let Some(chunk) = reply else { break };
            if is_cancelled(app, id) {
                return Err(CANCELLED.to_string());
            }
            let (added, done) = log.accept(&chunk, &request);
            if added {
                progressed = true;
                report(log.progress(), false);
            }
            if done {
                break;
            }
        }

        if progressed {
            stalls = 0;
        } else {
            stalls += 1;
            if stalls >= LOG_STALL_MAX_RETRIES {
                return Err(format!("timed out reading log {id} at offset {}", request.ofs));
            }
        }
    }

    report(log.progress(), true);
    Ok(log.finish())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Removed when the guard drops.
    struct TempDir(PathBuf);

    impl TempDir {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("aetherius-logs-{}-{name}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            TempDir(dir)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn save(dir: &Path, id: u16, bytes: &[u8]) -> (String, bool) {
        let (path, already_saved) = save_path_for(dir, id, bytes).unwrap();
        if !already_saved {
            std::fs::write(&path, bytes).unwrap();
        }
        (path.file_name().unwrap().to_string_lossy().to_string(), already_saved)
    }

    fn test_log(len: usize) -> Vec<u8> {
        (0..len).map(|i| (i * 31 % 251) as u8).collect()
    }

    /// Answers like ArduPilot: back-to-back chunks, the one at the end of the log short (or
    /// empty if past it).
    fn serve(log: &[u8], id: u16, request: &RangeRequest) -> Vec<LogChunk> {
        let real_end = log.len() as u32;
        let remaining = request.count.min(real_end.saturating_sub(request.ofs));
        let mut out = Vec::new();
        let mut ofs = request.ofs;
        loop {
            let len = real_end.saturating_sub(ofs).min(LOG_CHUNK_BYTES) as usize;
            let mut data = [0u8; 90];
            data[..len].copy_from_slice(&log[ofs as usize..ofs as usize + len]);
            out.push(LogChunk { ofs, id, count: len as u8, data });
            ofs += LOG_CHUNK_BYTES;
            if len < LOG_CHUNK_BYTES as usize || ofs >= request.ofs + remaining {
                return out;
            }
        }
    }

    /// Drops every reply `drop(n)` picks, and delivers what was in flight when a wait ended
    /// during the next one. Returns the bytes and the request count.
    fn download_over(log: &[u8], reported_size: u32, drop: impl Fn(usize) -> bool) -> (Vec<u8>, usize) {
        let id = 7;
        let mut assembly = LogAssembly::new(id, reported_size);
        let mut late: Vec<LogChunk> = Vec::new();
        let mut sent = 0;
        let mut requests = 0;

        while let Some(request) = assembly.next_request() {
            requests += 1;
            assert!(requests < 1000, "download never finished");

            let mut arriving: Vec<LogChunk> = std::mem::take(&mut late);
            for chunk in serve(log, id, &request) {
                sent += 1;
                if !drop(sent) {
                    arriving.push(chunk);
                }
            }
            let mut arriving = arriving.into_iter();
            for chunk in arriving.by_ref() {
                if assembly.accept(&chunk, &request).1 {
                    break;
                }
            }
            late.extend(arriving);
        }
        (assembly.finish(), requests)
    }

    #[test]
    fn a_clean_link_takes_one_request() {
        let log = test_log(9_000);
        let first = LogAssembly::new(7, 9_000).next_request();
        assert_eq!(first, Some(RangeRequest { ofs: 0, count: 9_000, last: 100 }));

        let (bytes, requests) = download_over(&log, 9_000, |_| false);
        assert_eq!(bytes, log);
        assert_eq!(requests, 1);
    }

    #[test]
    fn dropped_replies_are_asked_for_again() {
        // Not a multiple of 90, so the last chunk is short; every 7th reply is lost, including
        // the first pass's last.
        let log = test_log(10_000);
        let (bytes, requests) = download_over(&log, 10_000, |n| n % 7 == 3 || n == 112);
        assert_eq!(bytes, log);
        assert!(requests > 1);
    }

    #[test]
    fn a_log_shorter_than_its_entry_is_cut_at_the_real_end() {
        let log = test_log(9_050);
        let (bytes, _) = download_over(&log, 10_000, |n| n % 11 == 5);
        assert_eq!(bytes, log);
    }

    #[test]
    fn missing_runs_are_found_in_order() {
        assert_eq!(next_missing_run(&[false; 5], 5), Some((0, 5)));
        assert_eq!(next_missing_run(&[true, false, false, true, false], 5), Some((1, 3)));
        assert_eq!(next_missing_run(&[true, true, true, true, false], 5), Some((4, 5)));
        assert_eq!(next_missing_run(&[true, true, false, false], 2), None);
        assert_eq!(next_missing_run(&[true; 4], 4), None);
        assert_eq!(next_missing_run(&[], 0), None);
    }

    #[test]
    fn file_names_round_trip() {
        assert_eq!(log_file_name(42, 1), "00000042.bin");
        assert_eq!(log_file_name(42, 3), "00000042-3.bin");
        assert_eq!(parse_log_file_name("00000042.bin"), Some(42));
        assert_eq!(parse_log_file_name("00000042-3.bin"), Some(42));
        assert_eq!(parse_log_file_name("42.bin"), Some(42));
    }

    #[test]
    fn other_files_in_the_folder_are_ignored() {
        assert_eq!(parse_log_file_name("00000042.bin.analysis.json"), None);
        assert_eq!(parse_log_file_name("00000042.json"), None);
        assert_eq!(parse_log_file_name("00000042-1.bin"), None);
        assert_eq!(parse_log_file_name("00000042-x.bin"), None);
        assert_eq!(parse_log_file_name("flight.bin"), None);
    }

    #[test]
    fn a_reused_log_number_gets_its_own_file() {
        let dir = TempDir::new("reused");
        assert_eq!(save(&dir.0, 42, b"first flight"), ("00000042.bin".into(), false));
        assert_eq!(save(&dir.0, 42, b"second flight, longer"), ("00000042-2.bin".into(), false));
        assert_eq!(save(&dir.0, 42, b"third flight"), ("00000042-3.bin".into(), false));
        assert_eq!(std::fs::read(dir.0.join("00000042.bin")).unwrap(), b"first flight");
        assert_eq!(std::fs::read(dir.0.join("00000042-2.bin")).unwrap(), b"second flight, longer");
    }

    #[test]
    fn same_size_but_different_bytes_is_a_different_log() {
        let dir = TempDir::new("same-size");
        save(&dir.0, 7, b"aaaa");
        assert_eq!(save(&dir.0, 7, b"bbbb"), ("00000007-2.bin".into(), false));
    }

    #[test]
    fn downloading_the_same_log_again_reuses_its_file() {
        let dir = TempDir::new("again");
        save(&dir.0, 42, b"first flight");
        save(&dir.0, 42, b"second flight");
        assert_eq!(save(&dir.0, 42, b"second flight"), ("00000042-2.bin".into(), true));
        assert_eq!(save(&dir.0, 42, b"first flight"), ("00000042.bin".into(), true));
        assert_eq!(std::fs::read_dir(&dir.0).unwrap().count(), 2);
    }
}
