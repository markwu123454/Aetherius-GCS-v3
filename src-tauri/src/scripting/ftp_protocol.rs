//! MAVLink FTP for /APM/scripts: https://mavlink.io/en/services/ftp.html
//!
//! ArduPilot holds one open file per session and refuses every later open until it's closed
//! (`GCS_FTP.cpp`), so `FtpState::open` tracks what might be open: set before an open is sent,
//! cleared only once the vehicle answers a close.

use std::{
    collections::BTreeMap,
    sync::{
        atomic::{AtomicU16, AtomicU64, Ordering},
        Mutex, MutexGuard,
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use futures_util::{stream::FuturesUnordered, TryStreamExt};
use mavlink::dialects::ardupilotmega::FILE_TRANSFER_PROTOCOL_DATA;
use serde::Serialize;
use tauri::{AppHandle, Manager};
use tokio::sync::oneshot;

use super::error::ScriptError;

const OP_TERMINATE_SESSION: u8 = 1;
const OP_LIST_DIRECTORY: u8 = 3;
const OP_OPEN_FILE_RO: u8 = 4;
const OP_READ_FILE: u8 = 5;
const OP_CREATE_FILE: u8 = 6;
const OP_WRITE_FILE: u8 = 7;
const OP_REMOVE_FILE: u8 = 8;
const OP_CREATE_DIRECTORY: u8 = 9;
const OP_REMOVE_DIRECTORY: u8 = 10;
const OP_RENAME: u8 = 13;
const OP_ACK: u8 = 128;
const OP_NAK: u8 = 129;

const ERR_FAIL: u8 = 1;
const ERR_ERRNO: u8 = 2;
const ERR_DATA_SIZE: u8 = 3;
const ERR_INVALID_SESSION: u8 = 4;
const ERR_NO_SESSIONS: u8 = 5;
const ERR_EOF: u8 = 6;
const ERR_UNKNOWN_COMMAND: u8 = 7;
const ERR_FILE_EXISTS: u8 = 8;
const ERR_FILE_PROTECTED: u8 = 9;
const ERR_FILE_NOT_FOUND: u8 = 10;

const MAX_DATA_LEN: usize = 239;
const PAYLOAD_LEN: usize = 251;
/// ArduPilot queues this many requests and drops any more (`GCS_FTP.h`).
pub(super) const MAX_BLOCKS: usize = 5;
const VEHICLE_ROOT: &str = "/APM/scripts";

/// Ours alone, so closing it can't close another program's file; most use 0. Fixed, so a file
/// left open by a crash is closed by the next run.
const SESSION: u8 = 0xA7;

/// ArduPilot repeats its last answer to a repeated sequence number, so resending is safe.
const ATTEMPTS: u32 = 4;
const REPLY_TIMEOUT: Duration = Duration::from_millis(1500);
/// ArduPilot takes over another program's file after 3 s idle, and 4.6 restarts that timer on
/// every request, so a retry has to stay quiet for longer than that.
const BUSY_WAIT: Duration = Duration::from_millis(3300);
const BUSY_RETRIES: u32 = 2;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VehicleEntry {
    pub name: String,
    pub is_dir: bool,
    /// `None` for folders and entries from the local cache, which doesn't keep sizes.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Nak {
    code: u8,
    errno: Option<u8>,
}

impl Nak {
    /// ArduPilot sends the first two as codes of their own, other firmware as an errno.
    fn exists(self) -> bool {
        self.code == ERR_FILE_EXISTS || self.errno == Some(17)
    }

    fn missing(self) -> bool {
        self.code == ERR_FILE_NOT_FOUND || self.errno == Some(2)
    }

    /// A read or write whose session no longer has a file open, or belongs to someone else.
    fn mid_transfer(self) -> Nak {
        if self.missing() { Nak { code: ERR_INVALID_SESSION, errno: None } } else { self }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum FtpError {
    NoVehicle,
    /// Disconnected, or stopped because the app is about to.
    LinkLost,
    NoReply,
    Refused(Nak),
}

/// `unfinished` once the vehicle may have emptied its old copy.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct WriteError {
    pub cause: FtpError,
    pub unfinished: bool,
}

impl From<FtpError> for WriteError {
    fn from(cause: FtpError) -> Self {
        WriteError { cause, unfinished: false }
    }
}

impl From<WriteError> for ScriptError {
    fn from(error: WriteError) -> Self {
        ScriptError { unfinished: error.unfinished, ..error.cause.into() }
    }
}

impl From<FtpError> for ScriptError {
    fn from(error: FtpError) -> Self {
        let nak = match error {
            FtpError::NoVehicle => return ScriptError::global("noVehicle", "No vehicle connected"),
            FtpError::LinkLost => return ScriptError::global("linkLost", "The vehicle disconnected"),
            FtpError::NoReply => return ScriptError::global("noReply", "The vehicle stopped answering"),
            FtpError::Refused(nak) => nak,
        };
        if nak.exists() {
            return ScriptError::exists();
        }
        if nak.missing() {
            return ScriptError::file("missing", "isn't on the vehicle anymore");
        }
        match nak.code {
            ERR_FAIL => ScriptError::global("stillOpen", "The vehicle still has another file open"),
            ERR_DATA_SIZE => ScriptError::file("longPath", "has a name or folder path that's too long"),
            ERR_INVALID_SESSION | ERR_NO_SESSIONS => {
                ScriptError::global("inUse", "Another program is using the vehicle's files")
            }
            ERR_UNKNOWN_COMMAND => ScriptError::global("unsupported", "This firmware can't do that"),
            ERR_FILE_PROTECTED => ScriptError::file("protected", "is write-protected"),
            // `fatfs_to_errno` in AP_Filesystem_FATFS.cpp, and 39 from `delete`.
            _ => match nak.errno {
                Some(5) => ScriptError::global("sdFailed", "The SD card couldn't be read"),
                Some(6) => ScriptError::global("noSd", "The vehicle has no usable SD card"),
                Some(12) => ScriptError::global("noMemory", "The vehicle is out of memory"),
                Some(13) => ScriptError::global("sdRefused", "The SD card refused the change"),
                Some(16) => ScriptError::global("sdBusy", "The SD card is busy"),
                Some(22) => ScriptError::file("badName", "has a name the SD card doesn't allow"),
                Some(24) => ScriptError::global("tooManyOpen", "The vehicle has too many files open"),
                Some(28) => ScriptError::global("sdFull", "The SD card is full or not working"),
                Some(30) => ScriptError::global("sdProtected", "The SD card is write-protected"),
                Some(39) => ScriptError::file("notEmpty", "isn't empty"),
                Some(errno) => ScriptError::global("sdError", format!("The SD card reported error {errno}")),
                None => ScriptError::global("refused", format!("The vehicle refused (FTP error {})", nak.code)),
            },
        }
    }
}

struct FtpRequest {
    seq_number: u16,
    session: u8,
    opcode: u8,
    offset: u32,
    data: Vec<u8>,
}

impl FtpRequest {
    /// 12-byte header (seq, session, opcode, size, offset), then `data`.
    fn encode(&self) -> Result<[u8; PAYLOAD_LEN], FtpError> {
        if self.data.len() > MAX_DATA_LEN {
            return Err(FtpError::Refused(Nak { code: ERR_DATA_SIZE, errno: None }));
        }
        let mut payload = [0u8; PAYLOAD_LEN];
        payload[0..2].copy_from_slice(&self.seq_number.to_le_bytes());
        payload[2] = self.session;
        payload[3] = self.opcode;
        payload[4] = self.data.len() as u8;
        payload[8..12].copy_from_slice(&self.offset.to_le_bytes());
        payload[12..12 + self.data.len()].copy_from_slice(&self.data);
        Ok(payload)
    }
}

struct FtpReply {
    seq_number: u16,
    opcode: u8,
    req_opcode: u8,
    session: u8,
    data: Vec<u8>,
}

impl FtpReply {
    fn decode(payload: &[u8; PAYLOAD_LEN]) -> Self {
        let size = (payload[4] as usize).min(MAX_DATA_LEN);
        FtpReply {
            seq_number: u16::from_le_bytes([payload[0], payload[1]]),
            session: payload[2],
            opcode: payload[3],
            req_opcode: payload[5],
            data: payload[12..12 + size].to_vec(),
        }
    }

    fn nak(&self) -> Option<Nak> {
        (self.opcode == OP_NAK)
            .then(|| Nak { code: self.data.first().copied().unwrap_or(0), errno: self.data.get(1).copied() })
    }

    /// Not for listings or reads, where an EOF Nak is the normal end of data.
    fn acked(self) -> Result<FtpReply, FtpError> {
        match self.nak() {
            Some(nak) => Err(FtpError::Refused(nak)),
            None => Ok(self),
        }
    }
}

struct Pending {
    seq_number: u16,
    opcode: u8,
    sender: oneshot::Sender<FtpReply>,
}

/// Stops waiting when dropped, for a request abandoned with its transfer.
struct Waiting<'s> {
    state: &'s FtpState,
    seq_number: u16,
}

impl Drop for Waiting<'_> {
    fn drop(&mut self) {
        lock(&self.state.pending).retain(|p| p.seq_number != self.seq_number);
    }
}

pub struct FtpState {
    pending: Mutex<Vec<Pending>>,
    next_seq: AtomicU16,
    /// The session that might have a file open on the vehicle.
    open: Mutex<Option<u8>>,
    /// Held for a whole transfer; others queue for it in order.
    pub(super) turn: tokio::sync::Mutex<()>,
    /// Moves on when the link goes away, ending the transfer in progress and everything queued.
    epoch: AtomicU64,
    reply_timeout: Duration,
    busy_wait: Duration,
}

impl Default for FtpState {
    fn default() -> Self {
        // Not from 0: the vehicle may still hold its answer to an earlier run's request.
        let seed = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.subsec_nanos() as u16).unwrap_or(0);
        FtpState {
            pending: Mutex::default(),
            next_seq: AtomicU16::new(seed),
            open: Mutex::new(Some(SESSION)),
            turn: tokio::sync::Mutex::default(),
            epoch: AtomicU64::new(0),
            reply_timeout: REPLY_TIMEOUT,
            busy_wait: BUSY_WAIT,
        }
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

impl FtpState {
    pub(super) fn maybe_open(&self) -> bool {
        lock(&self.open).is_some()
    }

    pub(super) fn epoch(&self) -> u64 {
        self.epoch.load(Ordering::SeqCst)
    }

    pub(super) fn interrupt(&self) {
        self.epoch.fetch_add(1, Ordering::SeqCst);
        lock(&self.pending).clear();
    }

    fn next_seq(&self) -> u16 {
        self.next_seq.fetch_add(1, Ordering::Relaxed)
    }

    /// Ignores anything but the answers being waited for, such as a late repeat.
    fn on_reply(&self, payload: &[u8; PAYLOAD_LEN]) {
        let reply = FtpReply::decode(payload);
        let mut pending = lock(&self.pending);
        let found = pending.iter().position(|p| p.seq_number == reply.seq_number && p.opcode == reply.req_opcode);
        if let Some(index) = found {
            let _ = pending.swap_remove(index).sender.send(reply);
        }
    }
}

pub fn on_ftp_reply(app: &AppHandle, data: &FILE_TRANSFER_PROTOCOL_DATA) {
    app.state::<FtpState>().on_reply(&data.payload);
}

pub(super) trait Transport: Send + Sync {
    fn send(&self, payload: [u8; PAYLOAD_LEN]) -> Result<(), FtpError>;
}

/// `(done, total)` bytes.
pub(super) type Progress<'p> = &'p (dyn Fn(usize, usize) + Send + Sync);
/// The file so far, without gaps, and its total size.
pub(super) type Arrived<'p> = &'p (dyn Fn(&[u8], usize) + Send + Sync);

/// Paths are relative to `VEHICLE_ROOT`. Hold `FtpState::turn` while using it.
pub(super) struct Ftp<'a> {
    pub state: &'a FtpState,
    pub transport: &'a dyn Transport,
    /// From before queueing for `turn`.
    pub epoch: u64,
    /// How many blocks of a file to have on the way at once, up to `MAX_BLOCKS`.
    pub blocks: usize,
}

/// Closes on drop too, for a transfer abandoned partway.
struct OpenFile<'f> {
    ftp: &'f Ftp<'f>,
    session: u8,
    closed: bool,
}

impl OpenFile<'_> {
    async fn close(mut self) -> Result<(), FtpError> {
        self.closed = true;
        self.ftp.terminate(self.session).await
    }
}

impl Drop for OpenFile<'_> {
    fn drop(&mut self) {
        if !self.closed {
            self.ftp.send_close();
        }
    }
}

fn vehicle_path(relative: &str) -> Vec<u8> {
    if relative.is_empty() { VEHICLE_ROOT.to_string() } else { format!("{VEHICLE_ROOT}/{relative}") }.into_bytes()
}

impl Ftp<'_> {
    async fn exchange(&self, opcode: u8, session: u8, offset: u32, data: Vec<u8>) -> Result<FtpReply, FtpError> {
        let request = FtpRequest { seq_number: self.state.next_seq(), session, opcode, offset, data };
        let payload = request.encode()?;
        let (sender, mut receiver) = oneshot::channel();
        let seq_number = request.seq_number.wrapping_add(1);
        lock(&self.state.pending).push(Pending { seq_number, opcode, sender });
        let _waiting = Waiting { state: self.state, seq_number };
        // After setting `pending`, so an `interrupt` either finds it there or is seen here.
        if self.state.epoch() != self.epoch {
            return Err(FtpError::LinkLost);
        }

        for _ in 0..ATTEMPTS {
            self.transport.send(payload)?;
            match tokio::time::timeout(self.state.reply_timeout, &mut receiver).await {
                Ok(Ok(reply)) => {
                    return match reply.opcode {
                        OP_ACK | OP_NAK => Ok(reply),
                        _ => Err(FtpError::Refused(Nak { code: 0, errno: None })),
                    }
                }
                Ok(Err(_)) => return Err(FtpError::LinkLost),
                Err(_) => {}
            }
        }
        Err(FtpError::NoReply)
    }

    /// Waits out another program's transfer.
    async fn request(&self, opcode: u8, session: u8, offset: u32, data: Vec<u8>) -> Result<FtpReply, FtpError> {
        let mut retries = 0;
        loop {
            let reply = self.exchange(opcode, session, offset, data.clone()).await?;
            let busy = reply.nak().is_some_and(|n| matches!(n.code, ERR_INVALID_SESSION | ERR_NO_SESSIONS));
            if !busy || retries == BUSY_RETRIES {
                return Ok(reply);
            }
            retries += 1;
            tokio::time::sleep(self.state.busy_wait).await;
        }
    }

    async fn terminate(&self, session: u8) -> Result<(), FtpError> {
        let reply = self.exchange(OP_TERMINATE_SESSION, session, 0, Vec::new()).await?;
        // Even a refusal closes it: ArduPilot reports a failed flush this way.
        *lock(&self.state.open) = None;
        reply.acked().map(|_| ())
    }

    /// Unconfirmed, for when nothing can wait for the answer.
    pub(super) fn send_close(&self) {
        let Some(session) = *lock(&self.state.open) else { return };
        let request =
            FtpRequest { seq_number: self.state.next_seq(), session, opcode: OP_TERMINATE_SESSION, offset: 0, data: Vec::new() };
        if let Ok(payload) = request.encode() {
            let _ = self.transport.send(payload);
        }
    }

    pub(super) async fn close_leftover(&self) -> Result<(), FtpError> {
        let session = *lock(&self.state.open);
        match session {
            // The file is closed even if the vehicle complains about it.
            Some(session) => match self.terminate(session).await {
                Err(FtpError::Refused(_)) => Ok(()),
                result => result,
            },
            None => Ok(()),
        }
    }

    async fn open(&self, opcode: u8, path: &str) -> Result<(OpenFile<'_>, FtpReply), FtpError> {
        let mut reopened = false;
        loop {
            self.close_leftover().await?;
            *lock(&self.state.open) = Some(SESSION);
            let reply = match self.request(opcode, SESSION, 0, vehicle_path(path)).await {
                Ok(reply) => reply,
                Err(error) => {
                    // It may have opened with only the answer lost.
                    self.send_close();
                    return Err(error);
                }
            };
            match reply.nak() {
                None => {
                    *lock(&self.state.open) = Some(reply.session);
                    return Ok((OpenFile { ftp: self, session: reply.session, closed: false }, reply));
                }
                // Our session has a file open after all.
                Some(nak) if nak.code == ERR_FAIL && !reopened => reopened = true,
                Some(nak) => {
                    if nak.code != ERR_FAIL {
                        *lock(&self.state.open) = None;
                    }
                    return Err(FtpError::Refused(nak));
                }
            }
        }
    }

    /// Closes `file` whatever `result` is, and returns the first error.
    async fn finish<T>(&self, file: OpenFile<'_>, result: Result<T, FtpError>) -> Result<T, FtpError> {
        match result {
            Ok(value) => file.close().await.map(|()| value),
            // Waiting for an answer again would only delay the error; dropping `file` sends the
            // close, and `open` stays set until it's confirmed.
            Err(error @ (FtpError::NoReply | FtpError::LinkLost)) => Err(error),
            Err(error) => {
                let _ = file.close().await;
                Err(error)
            }
        }
    }

    // Blocks don't use `request`: a program that takes over partway also closes our file, so
    // there's nothing to wait for.

    /// Returns `offset` too, since blocks can arrive in any order. Empty at the end of the file.
    async fn read_block(&self, session: u8, offset: usize) -> Result<(usize, Vec<u8>), FtpError> {
        let reply = self.exchange(OP_READ_FILE, session, offset as u32, vec![0u8; MAX_DATA_LEN]).await?;
        match reply.nak() {
            None => Ok((offset, reply.data)),
            Some(nak) if nak.code == ERR_EOF => Ok((offset, Vec::new())),
            Some(nak) => Err(FtpError::Refused(nak.mid_transfer())),
        }
    }

    /// Returns how many bytes it wrote.
    async fn write_block(&self, session: u8, offset: usize, block: &[u8]) -> Result<usize, FtpError> {
        let reply = self.exchange(OP_WRITE_FILE, session, offset as u32, block.to_vec()).await?;
        match reply.nak() {
            None => Ok(block.len()),
            // ArduPilot reports a full card as an I/O error.
            Some(nak) if nak.errno == Some(5) => Err(FtpError::Refused(Nak { errno: Some(28), ..nak })),
            Some(nak) => Err(FtpError::Refused(nak.mid_transfer())),
        }
    }

    /// `None` if there's no such file.
    pub(super) async fn read(&self, path: &str, arrived: Arrived<'_>) -> Result<Option<Vec<u8>>, FtpError> {
        let (file, reply) = match self.open(OP_OPEN_FILE_RO, path).await {
            Err(FtpError::Refused(nak)) if nak.missing() => return Ok(None),
            result => result?,
        };
        let size = reply.data.first_chunk::<4>().map_or(0, |b| u32::from_le_bytes(*b) as usize);

        let read = async {
            let mut bytes = Vec::new();
            arrived(&bytes, size);
            // The last one confirms the end.
            let mut offsets = (0..size).step_by(MAX_DATA_LEN).chain([size]);
            let mut reading = FuturesUnordered::new();
            // Arrived ahead of a block that's still missing.
            let mut early = BTreeMap::new();
            loop {
                let room = self.blocks.saturating_sub(reading.len());
                reading.extend(offsets.by_ref().take(room).map(|offset| self.read_block(file.session, offset)));
                if reading.is_empty() {
                    // A block came back short, or the file is longer than the vehicle said.
                    reading.push(self.read_block(file.session, bytes.len()));
                }
                let Some((offset, block)) = reading.try_next().await? else { continue };
                early.insert(offset, block);
                while let Some(block) = early.remove(&bytes.len()) {
                    if block.is_empty() {
                        return Ok(bytes);
                    }
                    bytes.extend(block);
                    arrived(&bytes, size.max(bytes.len()));
                }
            }
        }
        .await;

        match read {
            // Nothing is lost if closing a file that was only read goes wrong.
            Ok(bytes) => {
                let _ = file.close().await;
                Ok(Some(bytes))
            }
            Err(error) => self.finish(file, Err(error)).await,
        }
    }

    pub(super) async fn write(&self, path: &str, bytes: &[u8], progress: Progress<'_>) -> Result<(), WriteError> {
        self.close_leftover().await?;
        progress(0, bytes.len());
        let file = match self.open(OP_CREATE_FILE, path).await {
            Ok((file, _)) => file,
            // Creating empties the old copy, and only the answer may have been lost.
            Err(cause) => return Err(WriteError { cause, unfinished: !matches!(cause, FtpError::Refused(_)) }),
        };
        let result = async {
            let mut blocks = bytes.chunks(MAX_DATA_LEN).enumerate();
            let mut writing = FuturesUnordered::new();
            let mut written = 0;
            loop {
                let room = self.blocks.saturating_sub(writing.len());
                writing.extend(
                    blocks.by_ref().take(room).map(|(n, block)| self.write_block(file.session, n * MAX_DATA_LEN, block)),
                );
                let Some(len) = writing.try_next().await? else { return Ok(()) };
                written += len;
                progress(written, bytes.len());
            }
        }
        .await;
        self.finish(file, result).await.map_err(|cause| WriteError { cause, unfinished: true })
    }

    pub(super) async fn list(&self, path: &str) -> Result<Vec<VehicleEntry>, FtpError> {
        let mut entries = Vec::new();
        let mut offset: u32 = 0;
        loop {
            let reply = self.request(OP_LIST_DIRECTORY, SESSION, offset, vehicle_path(path)).await?;
            match reply.nak() {
                Some(nak) if nak.code == ERR_EOF || nak.missing() => return Ok(entries),
                Some(nak) => return Err(FtpError::Refused(nak)),
                None => {}
            }

            // NUL-separated entries: 'D' + name, or 'F' + name, tab, size. Skip anything else.
            let mut received = 0;
            for raw in reply.data.split(|&b| b == 0).filter(|raw| !raw.is_empty()) {
                received += 1;
                let Ok(text) = std::str::from_utf8(raw) else { continue };
                let Some((prefix, rest)) = text.split_at_checked(1) else { continue };
                match prefix {
                    "D" if rest != "." && rest != ".." => {
                        entries.push(VehicleEntry { name: rest.to_string(), is_dir: true, size: None })
                    }
                    "F" => {
                        let mut parts = rest.split('\t');
                        let name = parts.next().unwrap_or(rest);
                        let size = parts.next().and_then(|s| s.trim().parse::<u64>().ok());
                        entries.push(VehicleEntry { name: name.to_string(), is_dir: false, size });
                    }
                    _ => {}
                }
            }
            if received == 0 {
                return Ok(entries);
            }
            offset += received;
        }
    }

    pub(super) async fn ensure_root(&self) -> Result<(), FtpError> {
        let mut path = String::new();
        for component in VEHICLE_ROOT.split('/').filter(|c| !c.is_empty()) {
            path.push('/');
            path.push_str(component);
            let reply = self.request(OP_CREATE_DIRECTORY, SESSION, 0, path.clone().into_bytes()).await?;
            match reply.nak() {
                Some(nak) if !nak.exists() => return Err(FtpError::Refused(nak)),
                _ => {}
            }
        }
        Ok(())
    }

    pub(super) async fn create_dir(&self, path: &str) -> Result<(), FtpError> {
        self.request(OP_CREATE_DIRECTORY, SESSION, 0, vehicle_path(path)).await?.acked().map(|_| ())
    }

    pub(super) async fn delete(&self, path: &str, is_dir: bool) -> Result<(), FtpError> {
        let opcode = if is_dir { OP_REMOVE_DIRECTORY } else { OP_REMOVE_FILE };
        let reply = self.request(opcode, SESSION, 0, vehicle_path(path)).await?;
        match reply.nak() {
            // What the SD card driver says for a folder with something in it. 21 is SITL's.
            Some(Nak { errno: Some(13 | 21), .. }) if is_dir => {
                Err(FtpError::Refused(Nak { code: ERR_ERRNO, errno: Some(39) }))
            }
            _ => reply.acked().map(|_| ()),
        }
    }

    pub(super) async fn rename(&self, old_path: &str, new_path: &str) -> Result<(), FtpError> {
        let mut data = vehicle_path(old_path);
        data.push(0);
        data.extend(vehicle_path(new_path));
        self.request(OP_RENAME, SESSION, 0, data).await?.acked().map(|_| ())
    }
}

#[cfg(test)]
#[path = "ftp_tests.rs"]
mod tests;
