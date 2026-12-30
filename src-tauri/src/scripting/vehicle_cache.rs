//! The Scripting page's copy of the vehicle's scripts, and every transfer that changes them.
//! Transfers take turns, whether they come from the page or the CLI.

use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, MutexGuard,
    },
    time::{Duration, Instant},
};

use mavlink::{
    dialects::ardupilotmega::{MavMessage, FILE_TRANSFER_PROTOCOL_DATA},
    MavConnection,
};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_store::StoreExt;

use super::error::ScriptError;
use super::ftp_protocol::{Ftp, FtpError, FtpState, Transport, VehicleEntry, WriteError, MAX_BLOCKS};
use super::local_fs::{resolve_local_path, validate_relative_path};
use crate::{link::LinkState, vehicle_profile::UNKNOWN_VEHICLE_DIR};

/// How often a transfer's percentage, and a download's text, are sent to the page.
const PROGRESS_INTERVAL: Duration = Duration::from_millis(100);
/// Fills a default SiK radio's transmit window. Same as in `settings.ts`.
const DEFAULT_BLOCKS: u64 = 3;
const CLOSE_RETRY: Duration = Duration::from_secs(2);
/// For the vehicle to say which one it is. Very old firmware never does.
const UID_WAIT: Duration = Duration::from_secs(3);
/// Disconnecting and quitting wait this long for the vehicle to confirm a close.
const LAST_CLOSE_WAIT: Duration = Duration::from_secs(1);

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Direction {
    Up,
    Down,
}

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Phase {
    Waiting,
    Active,
    Failed,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
struct Mark {
    direction: Direction,
    phase: Phase,
    percent: Option<u8>,
}

#[derive(Default)]
struct Scripts {
    /// Which scan `entries` came from; 0 before the first.
    scan: u64,
    /// Path to whether it's a folder.
    entries: BTreeMap<String, bool>,
    /// Listed but not downloaded.
    missing: BTreeSet<String>,
    /// Files whose last upload stopped partway.
    cut_short: BTreeSet<String>,
    marks: BTreeMap<String, Mark>,
    /// Bumped whenever a file or folder changes.
    revision: u64,
    /// Scripts have changed since the vehicle last loaded them.
    restart_needed: bool,
    /// `download_waiting` is running.
    downloading: bool,
}

impl Scripts {
    fn insert(&mut self, path: &str, is_dir: bool) {
        self.entries.insert(path.to_string(), is_dir);
        self.revision += 1;
    }

    fn uploaded(&mut self, path: &str) {
        // The CLI can upload into a folder made since the scan.
        for (slash, _) in path.match_indices('/') {
            self.entries.entry(path[..slash].to_string()).or_insert(true);
        }
        self.insert(path, false);
        self.missing.remove(path);
        self.cut_short.remove(path);
        self.unmark(path);
        self.restart_needed = true;
    }

    /// With everything inside, for a folder.
    fn remove(&mut self, path: &str) {
        let gone = |p: &String| p == path || is_inside(p, path);
        self.entries.retain(|p, _| !gone(p));
        self.missing.retain(|p| !gone(p));
        self.cut_short.retain(|p| !gone(p));
        self.marks.retain(|p, _| !gone(p));
        self.revision += 1;
    }

    fn rename(&mut self, from: &str, to: &str) {
        let moved = |p: &str| -> Option<String> {
            if p == from {
                Some(to.to_string())
            } else {
                is_inside(p, from).then(|| format!("{to}{}", &p[from.len()..]))
            }
        };
        self.entries = std::mem::take(&mut self.entries).into_iter().map(|(p, d)| (moved(&p).unwrap_or(p), d)).collect();
        self.missing = std::mem::take(&mut self.missing).into_iter().map(|p| moved(&p).unwrap_or(p)).collect();
        self.cut_short = std::mem::take(&mut self.cut_short).into_iter().map(|p| moved(&p).unwrap_or(p)).collect();
        self.marks = std::mem::take(&mut self.marks).into_iter().map(|(p, m)| (moved(&p).unwrap_or(p), m)).collect();
        self.revision += 1;
    }

    fn mark(&mut self, path: &str, direction: Direction, phase: Phase) {
        self.marks.insert(path.to_string(), Mark { direction, phase, percent: None });
    }

    /// A file on its way, unlike the quick requests `mark` shows without a percentage.
    fn mark_moving(&mut self, path: &str, direction: Direction) {
        self.marks.insert(path.to_string(), Mark { direction, phase: Phase::Active, percent: Some(0) });
    }

    /// Back to what the file shows when nothing is happening to it.
    fn unmark(&mut self, path: &str) {
        if self.cut_short.contains(path) {
            self.mark(path, Direction::Up, Phase::Failed);
        } else if self.missing.contains(path) {
            self.mark(path, Direction::Down, Phase::Waiting);
        } else {
            self.marks.remove(path);
        }
    }

    fn next_download(&self) -> Option<String> {
        let waiting = |p: &&String| {
            self.marks.get(*p).is_some_and(|m| m.direction == Direction::Down && m.phase == Phase::Waiting)
        };
        self.missing.iter().find(waiting).cloned()
    }

    fn children(&self, dir: &str) -> Vec<VehicleEntry> {
        let depth = if dir.is_empty() { 0 } else { dir.len() + 1 };
        self.entries
            .iter()
            .filter(|(p, _)| (dir.is_empty() || is_inside(p, dir)) && !p[depth..].contains('/'))
            .map(|(p, is_dir)| VehicleEntry { name: p[depth..].to_string(), is_dir: *is_dir, size: None })
            .collect()
    }
}

fn is_inside(path: &str, dir: &str) -> bool {
    path.strip_prefix(dir).is_some_and(|rest| rest.starts_with('/'))
}

#[derive(Default)]
pub struct VehicleScripts {
    scripts: Mutex<Scripts>,
    closing: AtomicBool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferSnapshot {
    marks: BTreeMap<String, Mark>,
    revision: u64,
    restart_needed: bool,
}

/// A download nobody was waiting for, so its error has no command to come back from.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DownloadFailure {
    path: String,
    /// Not attempted, because the same thing would have stopped them.
    skipped: Vec<String>,
    error: ScriptError,
}

fn scripts(app: &AppHandle) -> MutexGuard<'_, Scripts> {
    app.state::<VehicleScripts>().inner().scripts.lock().unwrap_or_else(|e| e.into_inner())
}

impl From<&Scripts> for TransferSnapshot {
    fn from(s: &Scripts) -> Self {
        TransferSnapshot { marks: s.marks.clone(), revision: s.revision, restart_needed: s.restart_needed }
    }
}

/// Every change the page should see goes through here.
fn change<T>(app: &AppHandle, f: impl FnOnce(&mut Scripts) -> T) -> T {
    let mut s = scripts(app);
    let result = f(&mut s);
    // Still locked, so two changes can't arrive in the wrong order.
    let _ = app.emit("script-transfers", TransferSnapshot::from(&*s));
    result
}

/// The vehicle is running what's on its card, after a restart or reboot.
pub fn scripts_loaded(app: &AppHandle) {
    change(app, |s| s.restart_needed = false);
}

fn cache_dir(app: &AppHandle) -> Result<PathBuf, ScriptError> {
    let cache = app.path().app_cache_dir().map_err(|e| ScriptError::global("disk", e.to_string()))?;
    Ok(cache.join("vehicle_scripts"))
}

fn cache_path(app: &AppHandle, relative: &str) -> Result<PathBuf, ScriptError> {
    validate_relative_path(relative)?;
    let mut resolved = cache_dir(app)?;
    resolved.extend(Path::new(relative).components());
    Ok(resolved)
}

fn write_cache(app: &AppHandle, relative: &str, bytes: &[u8]) -> Result<(), ScriptError> {
    let path = cache_path(app, relative)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    Ok(fs::write(path, bytes)?)
}

struct LinkTransport {
    connection: Arc<dyn MavConnection<MavMessage> + Send + Sync>,
    target: (u8, u8),
}

impl Transport for LinkTransport {
    fn send(&self, payload: [u8; 251]) -> Result<(), FtpError> {
        self.connection
            .send_default(&MavMessage::FILE_TRANSFER_PROTOCOL(FILE_TRANSFER_PROTOCOL_DATA {
                target_network: 0,
                target_system: self.target.0,
                target_component: self.target.1,
                payload,
            }))
            .map(|_| ())
            .map_err(|_| FtpError::LinkLost)
    }
}

fn transport(app: &AppHandle) -> Option<LinkTransport> {
    let link = app.state::<LinkState>();
    let target = (*link.target.lock().unwrap_or_else(|e| e.into_inner()))?;
    let connection = link.connection.lock().unwrap_or_else(|e| e.into_inner()).clone()?;
    Some(LinkTransport { connection, target })
}

fn blocks_at_once(app: &AppHandle) -> usize {
    let settings = app.store("settings.json").ok().and_then(|store| store.get("settings"));
    let blocks = settings.and_then(|s| s.get("scriptTransferBlocks")?.as_u64()).unwrap_or(DEFAULT_BLOCKS);
    blocks.clamp(1, MAX_BLOCKS as u64) as usize
}

/// Sole use of the vehicle's files until dropped.
struct Turn<'a> {
    app: &'a AppHandle,
    state: State<'a, FtpState>,
    transport: LinkTransport,
    epoch: u64,
    held: Option<tokio::sync::MutexGuard<'a, ()>>,
}

impl Turn<'_> {
    fn ftp(&self) -> Ftp<'_> {
        let blocks = blocks_at_once(self.app);
        Ftp { state: self.state.inner(), transport: &self.transport, epoch: self.epoch, blocks }
    }
}

impl Drop for Turn<'_> {
    fn drop(&mut self) {
        self.held.take();
        if self.state.maybe_open() && self.state.epoch() == self.epoch {
            keep_closing(self.app);
        }
    }
}

async fn take_turn(app: &AppHandle) -> Result<Turn<'_>, FtpError> {
    let state = app.state::<FtpState>();
    if transport(app).is_none() {
        return Err(FtpError::NoVehicle);
    }
    let epoch = state.epoch();
    let held = app.state::<FtpState>().inner().turn.lock().await;
    if state.epoch() != epoch {
        return Err(FtpError::LinkLost);
    }
    let transport = transport(app).ok_or(FtpError::LinkLost)?;
    Ok(Turn { app, state, transport, epoch, held: Some(held) })
}

/// A transfer ended without the vehicle confirming that its file is closed. Ask until it does,
/// so nothing stays open just because no other transfer comes along.
fn keep_closing(app: &AppHandle) {
    if app.state::<VehicleScripts>().closing.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<FtpState>();
        let epoch = state.epoch();
        while state.maybe_open() && state.epoch() == epoch {
            tokio::time::sleep(CLOSE_RETRY).await;
            let _turn = state.turn.lock().await;
            let Some(transport) = transport(&app) else { break };
            let _ = Ftp { state: state.inner(), transport: &transport, epoch, blocks: 1 }.close_leftover().await;
        }
        app.state::<VehicleScripts>().closing.store(false, Ordering::SeqCst);
    });
}

/// Before the link closes on purpose: stops the transfer in progress and anything queued, then
/// waits briefly for the vehicle to confirm that nothing is open.
pub async fn close_open_file(app: &AppHandle) {
    let state = app.state::<FtpState>();
    state.interrupt();
    if !state.maybe_open() {
        return;
    }
    let close = async {
        if let Ok(turn) = take_turn(app).await {
            let _ = turn.ftp().close_leftover().await;
        }
    };
    let _ = tokio::time::timeout(LAST_CLOSE_WAIT, close).await;
}

/// The next vehicle may have different files at the same paths.
pub fn link_gone(app: &AppHandle) {
    app.state::<FtpState>().interrupt();
    change(app, |s| *s = Scripts { scan: s.scan + 1, revision: s.revision + 1, ..Scripts::default() });
    if let Ok(dir) = cache_dir(app) {
        let _ = fs::remove_dir_all(dir);
    }
}

fn reporter(app: &AppHandle, path: &str) -> impl Fn(usize, usize) + Send + Sync {
    let (app, path) = (app.clone(), path.to_string());
    let last = Mutex::new(None::<Instant>);
    move |done, total| {
        let mut last = last.lock().unwrap_or_else(|e| e.into_inner());
        if done < total && last.is_some_and(|at| at.elapsed() < PROGRESS_INTERVAL) {
            return;
        }
        *last = Some(Instant::now());
        let percent = (done * 100).checked_div(total).unwrap_or(0) as u8;
        change(&app, |s| {
            if let Some(mark) = s.marks.get_mut(&path) {
                mark.percent = Some(percent);
            }
        });
    }
}

/// Part of the script being downloaded, in order. The first has `start` 0.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ArrivedText<'a> {
    path: &'a str,
    /// In bytes, so the page can tell if it missed one.
    start: usize,
    end: usize,
    text: &'a str,
}

/// What can be shown of `bytes` before the rest arrives. Leaves out a character or line ending
/// that's cut in half, and anything that isn't text.
fn whole_text(bytes: &[u8]) -> &str {
    let text = match std::str::from_utf8(bytes) {
        Ok(text) => text,
        Err(error) => std::str::from_utf8(&bytes[..error.valid_up_to()]).unwrap_or_default(),
    };
    text.strip_suffix('\r').unwrap_or(text)
}

/// Sends the page a script's text as it arrives, so it can be read before it's all here.
fn text_sender(app: &AppHandle, path: &str) -> impl Fn(&[u8], usize) + Send + Sync {
    let (app, path) = (app.clone(), path.to_string());
    let last = Mutex::new(None::<(Instant, usize)>);
    move |bytes, total| {
        let mut last = last.lock().unwrap_or_else(|e| e.into_inner());
        let start = match *last {
            Some((at, _)) if bytes.len() < total && at.elapsed() < PROGRESS_INTERVAL => return,
            Some((_, end)) => end,
            None => 0,
        };
        let text = whole_text(&bytes[start..]);
        let end = start + text.len();
        *last = Some((Instant::now(), end));
        if start > 0 && text.is_empty() {
            return;
        }
        let _ = app.emit("script-download-text", ArrivedText { path: &path, start, end, text });
    }
}

/// Does nothing if it's already here.
async fn download(app: &AppHandle, path: &str) -> Result<(), ScriptError> {
    if !scripts(app).missing.contains(path) {
        return Ok(());
    }
    let result = async {
        let turn = take_turn(app).await?;
        // The background download may have got here first.
        if !scripts(app).missing.contains(path) {
            return Ok(());
        }
        change(app, |s| s.mark_moving(path, Direction::Down));
        let (report, send_text) = (reporter(app, path), text_sender(app, path));
        let arrived = |bytes: &[u8], total: usize| {
            report(bytes.len(), total);
            send_text(bytes, total);
        };
        match turn.ftp().read(path, &arrived).await? {
            Some(bytes) => {
                write_cache(app, path, &bytes)?;
                change(app, |s| {
                    s.missing.remove(path);
                    s.unmark(path);
                });
                Ok(())
            }
            None => {
                change(app, |s| s.remove(path));
                Err(ScriptError::file("missing", "isn't on the vehicle anymore"))
            }
        }
    }
    .await;
    if result.is_err() {
        change(app, |s| {
            if s.missing.contains(path) {
                s.mark(path, Direction::Down, Phase::Failed);
            }
        });
    }
    result
}

fn download_waiting(app: &AppHandle) {
    if std::mem::replace(&mut scripts(app).downloading, true) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            let (path, scan) = {
                let mut s = scripts(&app);
                let Some(path) = s.next_download() else {
                    s.downloading = false;
                    return;
                };
                (path, s.scan)
            };
            let Err(error) = download(&app, &path).await else { continue };
            let skipped = change(&app, |s| {
                if s.scan != scan {
                    return None;
                }
                let mut skipped = Vec::new();
                while let Some(path) = s.next_download().filter(|_| !error.about_file) {
                    s.mark(&path, Direction::Down, Phase::Failed);
                    skipped.push(path);
                }
                Some(skipped)
            });
            // Nothing to report if the vehicle is gone.
            if let Some(skipped) = skipped {
                let _ = app.emit("script-download-failed", DownloadFailure { path, skipped, error });
            }
        }
    });
}

/// `extra` also gets the progress.
async fn upload(
    app: &AppHandle,
    path: &str,
    bytes: &[u8],
    overwrite: bool,
    extra: Option<&(dyn Fn(usize, usize) + Send + Sync)>,
) -> Result<(), ScriptError> {
    validate_relative_path(path)?;
    let existing = scripts(app).entries.get(path).copied();
    if existing == Some(true) || (existing.is_some() && !overwrite) {
        return Err(ScriptError::exists());
    }
    change(app, |s| {
        s.insert(path, false);
        s.mark(path, Direction::Up, Phase::Waiting);
    });

    let result: Result<(), WriteError> = async {
        let turn = take_turn(app).await?;
        change(app, |s| s.mark_moving(path, Direction::Up));
        let ftp = turn.ftp();
        ftp.ensure_root().await?;
        let report = reporter(app, path);
        let progress = |done: usize, total: usize| {
            report(done, total);
            if let Some(extra) = extra {
                extra(done, total);
            }
        };
        ftp.write(path, bytes, &progress).await
    }
    .await;

    match result {
        Ok(()) => {
            write_cache(app, path, bytes)?;
            change(app, |s| s.uploaded(path));
            Ok(())
        }
        Err(error) => {
            change(app, |s| {
                // Gone after a disconnect.
                if !s.entries.contains_key(path) {
                    return;
                }
                if error.unfinished {
                    s.cut_short.insert(path.to_string());
                    s.missing.insert(path.to_string());
                }
                if existing.is_none() && !error.unfinished {
                    s.remove(path);
                } else {
                    s.unmark(path);
                }
            });
            download_waiting(app);
            Err(match ScriptError::from(error) {
                e if e.code == "missing" => ScriptError::file("missingFolder", "is in a folder that isn't on the vehicle"),
                e => e,
            })
        }
    }
}

/// Shows a path as busy, for the quick requests that have no percentage.
struct Busy<'a> {
    app: &'a AppHandle,
    path: String,
    before: Option<Mark>,
}

impl Drop for Busy<'_> {
    fn drop(&mut self) {
        change(self.app, |s| match self.before {
            Some(mark) if mark.phase == Phase::Failed => drop(s.marks.insert(self.path.clone(), mark)),
            _ => s.unmark(&self.path),
        });
        download_waiting(self.app);
    }
}

async fn take_quick_turn<'a>(app: &'a AppHandle, path: &str) -> Result<(Turn<'a>, Busy<'a>), FtpError> {
    let before = change(app, |s| {
        let before = s.marks.get(path).copied();
        s.mark(path, Direction::Up, Phase::Waiting);
        before
    });
    let busy = Busy { app, path: path.to_string(), before };
    let turn = take_turn(app).await?;
    change(app, |s| s.mark(path, Direction::Up, Phase::Active));
    Ok((turn, busy))
}

async fn delete(app: &AppHandle, path: &str, is_dir: bool) -> Result<(), ScriptError> {
    validate_relative_path(path)?;
    let (turn, busy) = take_quick_turn(app, path).await?;
    turn.ftp().delete(path, is_dir).await?;
    drop((turn, busy));
    let cached = cache_path(app, path)?;
    let _ = if is_dir { fs::remove_dir_all(cached) } else { fs::remove_file(cached) };
    change(app, |s| {
        s.remove(path);
        s.restart_needed = true;
    });
    Ok(())
}

/// Lists everything, then downloads it in the background. Returns which vehicle this is, for
/// `drafts`.
#[tauri::command]
pub async fn scan_vehicle_scripts(app: AppHandle) -> Result<String, ScriptError> {
    let started = Instant::now();
    let scan = change(&app, |s| {
        s.scan += 1;
        s.scan
    });

    let mut entries = BTreeMap::new();
    {
        let turn = take_turn(&app).await?;
        let ftp = turn.ftp();
        ftp.ensure_root().await?;
        let mut folders = vec![String::new()];
        while let Some(folder) = folders.pop() {
            for entry in ftp.list(&folder).await? {
                let path = if folder.is_empty() { entry.name } else { format!("{folder}/{}", entry.name) };
                if validate_relative_path(&path).is_err() {
                    continue;
                }
                if entry.is_dir {
                    folders.push(path.clone());
                }
                entries.insert(path, entry.is_dir);
            }
        }

        let dir = cache_dir(&app)?;
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir)?;
        for (path, _) in entries.iter().filter(|(_, is_dir)| **is_dir) {
            fs::create_dir_all(cache_path(&app, path)?)?;
        }

        // Before giving up the turn, so nothing changes between listing and storing it.
        change(&app, |s| {
            if s.scan != scan {
                return Err(FtpError::LinkLost);
            }
            s.missing = entries.iter().filter(|(_, is_dir)| !**is_dir).map(|(path, _)| path.clone()).collect();
            s.cut_short.retain(|path| s.missing.contains(path));
            // Uploads still queued keep their place.
            s.marks.retain(|_, m| m.direction == Direction::Up && m.phase == Phase::Waiting);
            for path in s.marks.keys() {
                entries.entry(path.clone()).or_insert(false);
            }
            for path in s.missing.clone() {
                if !s.marks.contains_key(&path) {
                    s.unmark(&path);
                }
            }
            s.entries = entries;
            s.revision += 1;
            Ok(())
        })?;
    }
    download_waiting(&app);

    let id = || app.state::<LinkState>().snapshot.lock().unwrap_or_else(|e| e.into_inner()).board_uid.clone();
    while id().is_none() && started.elapsed() < UID_WAIT {
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    Ok(id().unwrap_or_else(|| UNKNOWN_VEHICLE_DIR.to_string()))
}

#[tauri::command]
pub fn script_transfers(app: AppHandle) -> TransferSnapshot {
    TransferSnapshot::from(&*scripts(&app))
}

#[tauri::command]
pub fn retry_script_downloads(app: AppHandle) {
    change(&app, |s| {
        for path in s.missing.clone() {
            if s.marks.get(&path).is_some_and(|m| m.direction == Direction::Down && m.phase == Phase::Failed) {
                s.mark(&path, Direction::Down, Phase::Waiting);
            }
        }
    });
    download_waiting(&app);
}

#[tauri::command]
pub fn list_vehicle_dir(app: AppHandle, path: String) -> Vec<VehicleEntry> {
    scripts(&app).children(&path)
}

/// Goes next in line if it hasn't been downloaded.
#[tauri::command]
pub async fn read_vehicle_file(app: AppHandle, path: String) -> Result<String, ScriptError> {
    download(&app, &path).await?;
    Ok(fs::read_to_string(cache_path(&app, &path)?)?)
}

#[tauri::command]
pub async fn write_vehicle_file(app: AppHandle, path: String, content: String, overwrite: bool) -> Result<(), ScriptError> {
    upload(&app, &path, content.as_bytes(), overwrite, None).await
}

/// For files dropped in from outside, which may not be text.
#[tauri::command]
pub async fn import_vehicle_file(app: AppHandle, path: String, bytes: Vec<u8>, overwrite: bool) -> Result<(), ScriptError> {
    upload(&app, &path, &bytes, overwrite, None).await
}

#[tauri::command]
pub async fn upload_to_vehicle(app: AppHandle, local_path: String, remote_path: String, overwrite: bool) -> Result<(), ScriptError> {
    let bytes = fs::read(resolve_local_path(&app, &local_path)?)?;
    upload(&app, &remote_path, &bytes, overwrite, None).await
}

#[tauri::command]
pub async fn download_vehicle_file(app: AppHandle, remote_path: String, local_path: String, overwrite: bool) -> Result<(), ScriptError> {
    let local = resolve_local_path(&app, &local_path)?;
    if local.is_dir() || (local.exists() && !overwrite) {
        return Err(ScriptError::exists());
    }
    download(&app, &remote_path).await?;
    fs::copy(cache_path(&app, &remote_path)?, local)?;
    Ok(())
}

#[tauri::command]
pub async fn create_vehicle_dir(app: AppHandle, path: String) -> Result<(), ScriptError> {
    validate_relative_path(&path)?;
    if scripts(&app).entries.contains_key(&path) {
        return Err(ScriptError::exists());
    }
    let (turn, busy) = take_quick_turn(&app, &path).await?;
    turn.ftp().create_dir(&path).await?;
    drop((turn, busy));
    fs::create_dir_all(cache_path(&app, &path)?)?;
    change(&app, |s| s.insert(&path, true));
    Ok(())
}

#[tauri::command]
pub async fn delete_vehicle(app: AppHandle, path: String, is_dir: bool) -> Result<(), ScriptError> {
    delete(&app, &path, is_dir).await
}

/// `overwrite` only applies to files.
#[tauri::command]
pub async fn rename_vehicle(app: AppHandle, old_path: String, new_path: String, overwrite: bool) -> Result<(), ScriptError> {
    validate_relative_path(&new_path)?;
    let existing = scripts(&app).entries.get(&new_path).copied();
    if existing == Some(true) || (existing.is_some() && !overwrite) {
        return Err(ScriptError::exists());
    }
    let (turn, busy) = take_quick_turn(&app, &old_path).await?;
    if existing.is_some() {
        turn.ftp().delete(&new_path, false).await?;
        change(&app, |s| s.remove(&new_path));
    }
    turn.ftp().rename(&old_path, &new_path).await?;
    drop((turn, busy));
    let (from, to) = (cache_path(&app, &old_path)?, cache_path(&app, &new_path)?);
    let _ = fs::remove_file(&to);
    // Not there if it hasn't been downloaded.
    let _ = fs::rename(from, to);
    change(&app, |s| {
        s.rename(&old_path, &new_path);
        s.restart_needed = true;
    });
    Ok(())
}

/// In the page's copy, not on the vehicle.
#[tauri::command]
pub fn absolute_vehicle_path(app: AppHandle, path: String) -> Result<String, ScriptError> {
    Ok(cache_path(&app, &path)?.to_string_lossy().to_string())
}

pub(crate) async fn cli_list(app: &AppHandle, dir: &str) -> Result<Vec<VehicleEntry>, ScriptError> {
    validate_relative_path(dir)?;
    Ok(take_turn(app).await?.ftp().list(dir).await?)
}

/// `None` if there isn't one.
pub(crate) async fn cli_read(app: &AppHandle, path: &str) -> Result<Option<Vec<u8>>, ScriptError> {
    validate_relative_path(path)?;
    Ok(take_turn(app).await?.ftp().read(path, &|_, _| {}).await?)
}

pub(crate) async fn cli_write(
    app: &AppHandle,
    path: &str,
    bytes: &[u8],
    progress: &(dyn Fn(usize, usize) + Send + Sync),
) -> Result<(), ScriptError> {
    upload(app, path, bytes, true, Some(progress)).await
}

pub(crate) async fn cli_delete(app: &AppHandle, path: &str) -> Result<(), ScriptError> {
    delete(app, path, false).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scripts(paths: &[&str]) -> Scripts {
        let mut s = Scripts::default();
        for path in paths {
            s.insert(path, !path.ends_with(".lua"));
        }
        s
    }

    fn names(entries: Vec<VehicleEntry>) -> Vec<String> {
        entries.into_iter().map(|e| e.name).collect()
    }

    #[test]
    fn lists_one_folder_at_a_time() {
        let s = scripts(&["a.lua", "lib", "lib/pid.lua", "lib/deep", "lib/deep/x.lua", "library.lua"]);
        assert_eq!(names(s.children("")), ["a.lua", "lib", "library.lua"]);
        assert_eq!(names(s.children("lib")), ["deep", "pid.lua"]);
        assert_eq!(names(s.children("lib/deep")), ["x.lua"]);
    }

    #[test]
    fn folders_take_their_contents_along() {
        let mut s = scripts(&["lib", "lib/pid.lua", "library.lua"]);
        s.missing.insert("lib/pid.lua".into());
        s.mark("lib/pid.lua", Direction::Down, Phase::Waiting);
        s.rename("lib", "old");
        assert_eq!(names(s.children("old")), ["pid.lua"]);
        assert_eq!(s.next_download().as_deref(), Some("old/pid.lua"));
        s.remove("old");
        assert_eq!(names(s.children("")), ["library.lua"]);
        assert_eq!(s.next_download(), None);
    }

    #[test]
    fn a_replaced_mark_falls_back_to_waiting() {
        let mut s = scripts(&["a.lua"]);
        s.missing.insert("a.lua".into());
        s.mark("a.lua", Direction::Up, Phase::Active);
        assert_eq!(s.next_download(), None);
        s.unmark("a.lua");
        assert_eq!(s.next_download().as_deref(), Some("a.lua"));
        s.missing.clear();
        s.unmark("a.lua");
        assert!(s.marks.is_empty());
    }

    #[test]
    fn a_cut_short_file_stays_failed_until_uploaded() {
        let mut s = scripts(&["a.lua"]);
        s.cut_short.insert("a.lua".into());
        s.missing.insert("a.lua".into());
        s.unmark("a.lua");
        assert_eq!(s.next_download(), None);
        s.missing.clear();
        s.unmark("a.lua");
        assert!(s.marks["a.lua"].phase == Phase::Failed);
        s.uploaded("a.lua");
        assert!(s.marks.is_empty() && s.restart_needed);
    }

    #[test]
    fn text_is_cut_where_it_can_be_shown() {
        assert_eq!(whole_text(b"local x\n"), "local x\n");
        assert_eq!(whole_text("-- 20°".as_bytes()), "-- 20°");
        assert_eq!(whole_text(&"-- 20°".as_bytes()[..6]), "-- 20");
        assert_eq!(whole_text(b"local x\r"), "local x");
        assert_eq!(whole_text(b"ok\xff\xfe more"), "ok");
        assert_eq!(whole_text(b"\xff"), "");
    }

    #[test]
    fn uploading_into_an_unlisted_folder_lists_it() {
        let mut s = scripts(&[]);
        s.uploaded("lib/deep/x.lua");
        assert_eq!(names(s.children("")), ["lib"]);
        assert_eq!(names(s.children("lib/deep")), ["x.lua"]);
    }
}
