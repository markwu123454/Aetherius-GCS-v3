//! Against a stand-in for ArduPilot's `GCS_FTP.cpp`, on a paused clock.

use std::{collections::BTreeMap, future::Future, sync::Mutex};

use tokio::time::Instant;

use super::*;

struct Session {
    path: String,
    writing: bool,
    last_used: Instant,
}

#[derive(Default)]
struct Card {
    files: BTreeMap<String, Vec<u8>>,
    open: BTreeMap<u8, Session>,
    last_answer: Option<[u8; PAYLOAD_LEN]>,
    sent: usize,
    ops: Vec<u8>,
    full_after: Option<usize>,
    /// The size to give when opening a file, instead of the real one.
    claimed_size: Option<u32>,
    /// Reads at this offset return only 10 bytes.
    short_read: Option<usize>,
    /// Requests the vehicle hasn't got to yet, with their number.
    queue: Vec<(usize, [u8; PAYLOAD_LEN])>,
    longest_queue: usize,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Lose {
    Nothing,
    Request(usize),
    Answer(usize),
    /// The vehicle never hears this one or anything later.
    RequestsFrom(usize),
    /// The vehicle hears everything, but no answer gets back.
    AnswersFrom(usize),
}

/// How long the vehicle takes to answer.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Answers {
    AtOnce,
    /// Everything it has queued, once per `ROUND_TRIP`.
    Slowly,
    /// The same, latest request first.
    Backwards,
}

const ROUND_TRIP: Duration = Duration::from_millis(100);

struct Vehicle {
    ftp: FtpState,
    card: Mutex<Card>,
    lose: Mutex<Lose>,
    /// 4.6 and older: one open file for everyone. Later: one per session.
    old: bool,
    answers: Answers,
    blocks: usize,
}

impl Vehicle {
    fn new(old: bool) -> Self {
        Vehicle {
            ftp: FtpState::default(),
            card: Mutex::default(),
            lose: Mutex::new(Lose::Nothing),
            old,
            answers: Answers::AtOnce,
            blocks: 3,
        }
    }

    fn answering(self, answers: Answers, blocks: usize) -> Self {
        Vehicle { answers, blocks, ..self }
    }

    /// Runs `transfer` with the vehicle answering.
    async fn during<T>(&self, transfer: impl Future<Output = T>) -> T {
        let answering = async {
            loop {
                tokio::time::sleep(ROUND_TRIP).await;
                let mut answers: Vec<_> = {
                    let mut card = lock(&self.card);
                    let queue = std::mem::take(&mut card.queue);
                    queue.into_iter().filter_map(|(n, request)| self.handle(&mut card, n, &request)).collect()
                };
                if self.answers == Answers::Backwards {
                    answers.reverse();
                }
                answers.iter().for_each(|answer| self.ftp.on_reply(answer));
            }
        };
        tokio::select! {
            result = transfer => result,
            () = answering => unreachable!(),
        }
    }

    /// `None` if the answer gets lost.
    fn handle(&self, card: &mut Card, n: usize, request: &[u8; PAYLOAD_LEN]) -> Option<[u8; PAYLOAD_LEN]> {
        let answer = self.answer(card, request);
        let lose = *lock(&self.lose);
        let lost = lose == Lose::Answer(n) || matches!(lose, Lose::AnswersFrom(from) if n >= from);
        (!lost).then_some(answer)
    }

    fn with(self, path: &str, bytes: &[u8]) -> Self {
        lock(&self.card).files.insert(format!("{VEHICLE_ROOT}/{path}"), bytes.to_vec());
        self
    }

    fn client(&self) -> Ftp<'_> {
        Ftp { state: &self.ftp, transport: self, epoch: self.ftp.epoch(), blocks: self.blocks }
    }

    fn file(&self, path: &str) -> Option<Vec<u8>> {
        lock(&self.card).files.get(&format!("{VEHICLE_ROOT}/{path}")).cloned()
    }

    fn open_files(&self) -> usize {
        lock(&self.card).open.len()
    }

    fn sent(&self) -> usize {
        lock(&self.card).sent
    }

    fn lose(&self, lose: Lose) {
        lock(&self.card).sent = 0;
        *lock(&self.lose) = lose;
    }

    fn other_program_opens(&self) {
        lock(&self.card).open.insert(0, Session { path: "/LOG".into(), writing: false, last_used: Instant::now() });
    }

    fn answer(&self, card: &mut Card, request: &[u8; PAYLOAD_LEN]) -> [u8; PAYLOAD_LEN] {
        let seq = u16::from_le_bytes([request[0], request[1]]);
        let (session, opcode, size) = (request[2], request[3], request[4] as usize);
        let offset = u32::from_le_bytes(request[8..12].try_into().unwrap()) as usize;
        let data = &request[12..12 + size];

        if let Some(last) = card.last_answer {
            if last[2] == session && u16::from_le_bytes([last[0], last[1]]) == seq.wrapping_add(1) {
                return last;
            }
        }

        let mut out = [0u8; PAYLOAD_LEN];
        out[0..2].copy_from_slice(&seq.wrapping_add(1).to_le_bytes());
        out[2] = session;
        out[5] = opcode;
        let result = self.run(card, session, opcode, offset, data);
        match &result {
            Ok(reply) => {
                out[3] = OP_ACK;
                out[4] = reply.len() as u8;
                out[12..12 + reply.len()].copy_from_slice(reply);
            }
            Err(nak) => {
                out[3] = OP_NAK;
                out[4] = 1 + nak.errno.is_some() as u8;
                out[12] = nak.code;
                out[13] = nak.errno.unwrap_or(0);
            }
        }
        card.last_answer = Some(out);
        out
    }

    fn run(&self, card: &mut Card, session: u8, opcode: u8, offset: usize, data: &[u8]) -> Result<Vec<u8>, Nak> {
        let nak = |code| Err(Nak { code, errno: None });
        let text = || String::from_utf8_lossy(data).to_string();
        card.ops.push(opcode);

        if self.old && opcode != OP_TERMINATE_SESSION {
            let other = card.open.iter().find(|(id, _)| **id != session).map(|(id, s)| (*id, s.last_used.elapsed()));
            match other {
                Some((_, idle)) if idle < Duration::from_secs(3) => {
                    card.open.values_mut().for_each(|s| s.last_used = Instant::now());
                    return nak(ERR_INVALID_SESSION);
                }
                Some((id, _)) => drop(card.open.remove(&id)),
                None => {}
            }
        }
        if let Some(s) = card.open.get_mut(&session) {
            s.last_used = Instant::now();
        }

        match opcode {
            OP_TERMINATE_SESSION => {
                card.open.remove(&session);
                Ok(Vec::new())
            }
            OP_OPEN_FILE_RO | OP_CREATE_FILE => {
                if card.open.contains_key(&session) {
                    return nak(ERR_FAIL);
                }
                let path = text();
                let writing = opcode == OP_CREATE_FILE;
                if writing {
                    card.files.insert(path.clone(), Vec::new());
                }
                let Some(size) = card.files.get(&path).map(Vec::len) else { return nak(ERR_FILE_NOT_FOUND) };
                card.open.insert(session, Session { path, writing, last_used: Instant::now() });
                Ok(card.claimed_size.unwrap_or(size as u32).to_le_bytes().to_vec())
            }
            OP_READ_FILE => {
                let Some(open) = card.open.get(&session) else { return nak(ERR_FILE_NOT_FOUND) };
                let bytes = &card.files[&open.path];
                if offset >= bytes.len() {
                    return nak(ERR_EOF);
                }
                let len = if card.short_read == Some(offset) { 10 } else { MAX_DATA_LEN };
                Ok(bytes[offset..bytes.len().min(offset + len)].to_vec())
            }
            OP_WRITE_FILE => {
                let Some(open) = card.open.get(&session) else { return nak(ERR_FILE_NOT_FOUND) };
                assert!(open.writing);
                if card.full_after.is_some_and(|limit| offset + data.len() > limit) {
                    return Err(Nak { code: ERR_ERRNO, errno: Some(5) });
                }
                let file = card.files.get_mut(&open.path).unwrap();
                let end = offset + data.len();
                file.resize(file.len().max(end), 0);
                file[offset..end].copy_from_slice(data);
                Ok(Vec::new())
            }
            OP_LIST_DIRECTORY => {
                let dir = text() + "/";
                let mut names: Vec<String> = card
                    .files
                    .iter()
                    .filter_map(|(path, bytes)| {
                        let rest = path.strip_prefix(&dir)?;
                        Some(match rest.split_once('/') {
                            Some((folder, _)) => format!("D{folder}\0"),
                            None => format!("F{rest}\t{}\0", bytes.len()),
                        })
                    })
                    .collect();
                names.dedup();
                let mut out = Vec::new();
                for name in names.iter().skip(offset) {
                    if out.len() + name.len() > MAX_DATA_LEN {
                        break;
                    }
                    out.extend(name.bytes());
                }
                if out.is_empty() { nak(ERR_EOF) } else { Ok(out) }
            }
            OP_CREATE_DIRECTORY => nak(ERR_FILE_EXISTS),
            OP_REMOVE_FILE => match card.files.remove(&text()) {
                Some(_) => Ok(Vec::new()),
                None => nak(ERR_FILE_NOT_FOUND),
            },
            OP_RENAME => {
                let (from, to) = text().split_once('\0').map(|(a, b)| (a.to_string(), b.to_string())).unwrap();
                let Some(bytes) = card.files.remove(&from) else { return nak(ERR_FILE_NOT_FOUND) };
                card.files.insert(to, bytes);
                Ok(Vec::new())
            }
            _ => nak(ERR_UNKNOWN_COMMAND),
        }
    }
}

impl Transport for Vehicle {
    fn send(&self, payload: [u8; PAYLOAD_LEN]) -> Result<(), FtpError> {
        let answer = {
            let mut card = lock(&self.card);
            let n = card.sent;
            card.sent += 1;
            let lose = *lock(&self.lose);
            if lose == Lose::Request(n) || matches!(lose, Lose::RequestsFrom(from) if n >= from) {
                return Ok(());
            }
            if self.answers != Answers::AtOnce {
                card.queue.push((n, payload));
                card.longest_queue = card.longest_queue.max(card.queue.len());
                return Ok(());
            }
            let Some(answer) = self.handle(&mut card, n, &payload) else { return Ok(()) };
            answer
        };
        self.ftp.on_reply(&answer);
        Ok(())
    }
}

const QUIET: Progress<'static> = &|_, _| {};
const IGNORE: Arrived<'static> = &|_, _| {};

/// Every way of answering, with every number of blocks.
fn links() -> impl Iterator<Item = (Answers, usize)> {
    [Answers::AtOnce, Answers::Slowly, Answers::Backwards]
        .into_iter()
        .flat_map(|answers| (1..=MAX_BLOCKS).map(move |blocks| (answers, blocks)))
}

fn script() -> Vec<u8> {
    (0..1000u32).map(|n| n as u8).collect()
}

/// How many packets a clean run of each transfer takes, so every one of them can be lost.
async fn packets(old: bool, write: bool, (answers, blocks): (Answers, usize)) -> usize {
    let vehicle = Vehicle::new(old).with("a.lua", &script()).answering(answers, blocks);
    if write {
        vehicle.during(vehicle.client().write("a.lua", &script(), QUIET)).await.unwrap();
    } else {
        vehicle.during(vehicle.client().read("a.lua", IGNORE)).await.unwrap();
    }
    vehicle.sent()
}

#[tokio::test(start_paused = true)]
async fn reads_and_writes() {
    for old in [true, false] {
        let vehicle = Vehicle::new(old).with("a.lua", b"old");
        vehicle.client().write("a.lua", &script(), QUIET).await.unwrap();
        assert_eq!(vehicle.file("a.lua"), Some(script()));
        assert_eq!(vehicle.client().read("a.lua", IGNORE).await, Ok(Some(script())));
        assert_eq!(vehicle.client().read("nope.lua", IGNORE).await, Ok(None));
        vehicle.client().write("empty.lua", b"", QUIET).await.unwrap();
        assert_eq!(vehicle.file("empty.lua"), Some(Vec::new()));
        assert_eq!(vehicle.open_files(), 0);
    }
}

#[tokio::test(start_paused = true)]
async fn any_single_lost_packet_is_recovered() {
    for old in [true, false] {
        for write in [true, false] {
            for link in links() {
                for n in 0..packets(old, write, link).await {
                    for lose in [Lose::Request(n), Lose::Answer(n)] {
                        let context = format!("{lose:?} {link:?} write={write} old={old}");
                        let vehicle = Vehicle::new(old).with("a.lua", &script()).answering(link.0, link.1);
                        vehicle.lose(lose);
                        if write {
                            vehicle.during(vehicle.client().write("a.lua", &script(), QUIET)).await.unwrap();
                        } else {
                            let read = vehicle.during(vehicle.client().read("a.lua", IGNORE)).await;
                            assert_eq!(read, Ok(Some(script())), "{context}");
                        }
                        assert_eq!(vehicle.file("a.lua"), Some(script()), "{context}");
                        assert_eq!(vehicle.open_files(), 0, "{context}");
                        assert!(lock(&vehicle.ftp.pending).is_empty(), "{context}");
                    }
                }
            }
        }
    }
}

#[tokio::test(start_paused = true)]
async fn a_dead_link_never_leaves_a_file_open() {
    for old in [true, false] {
        for write in [true, false] {
            for link in links() {
                for n in 0..packets(old, write, link).await {
                    for lose in [Lose::RequestsFrom(n), Lose::AnswersFrom(n)] {
                        let context = format!("{lose:?} {link:?} write={write} old={old}");
                        let vehicle = Vehicle::new(old).with("a.lua", &script()).answering(link.0, link.1);
                        vehicle.lose(lose);
                        if write {
                            let error =
                                vehicle.during(vehicle.client().write("a.lua", &script(), QUIET)).await.unwrap_err();
                            assert_eq!(error.cause, FtpError::NoReply, "{context}");
                            // Whatever the vehicle did, a changed copy is always reported.
                            assert!(error.unfinished || vehicle.file("a.lua") == Some(script()), "{context}");
                        } else {
                            let result = vehicle.during(vehicle.client().read("a.lua", IGNORE)).await;
                            assert!(matches!(result, Err(FtpError::NoReply) | Ok(Some(_))), "{context} {result:?}");
                        }
                        assert!(vehicle.open_files() == 0 || vehicle.ftp.maybe_open(), "{context} forgot an open file");
                        assert!(lock(&vehicle.ftp.pending).is_empty(), "{context}");

                        vehicle.lose(Lose::Nothing);
                        vehicle.during(vehicle.client().close_leftover()).await.unwrap();
                        assert_eq!(vehicle.open_files(), 0, "{context}");
                        assert!(!vehicle.ftp.maybe_open());
                    }
                }
            }
        }
    }
}

#[tokio::test(start_paused = true)]
async fn the_next_transfer_closes_what_the_last_one_could_not() {
    for old in [true, false] {
        let vehicle = Vehicle::new(old).with("a.lua", &script());
        vehicle.lose(Lose::RequestsFrom(3));
        vehicle.client().read("a.lua", IGNORE).await.unwrap_err();
        assert_eq!(vehicle.open_files(), 1);

        vehicle.lose(Lose::Nothing);
        let started = Instant::now();
        vehicle.client().write("b.lua", b"new", QUIET).await.unwrap();
        assert_eq!(started.elapsed(), Duration::ZERO, "shouldn't have to wait out our own file");
        assert_eq!(vehicle.open_files(), 0);
    }
}

#[tokio::test(start_paused = true)]
async fn an_abandoned_transfer_closes_its_file() {
    for old in [true, false] {
        let vehicle = Vehicle::new(old).with("a.lua", &script());
        vehicle.lose(Lose::Answer(3));
        let client = vehicle.client();
        let read = client.read("a.lua", IGNORE);
        assert!(tokio::time::timeout(Duration::from_millis(500), read).await.is_err());
        assert_eq!(vehicle.open_files(), 0);
    }
}

#[tokio::test(start_paused = true)]
async fn disconnecting_stops_the_transfer_and_closes_its_file() {
    for write in [true, false] {
        // Several blocks are on their way at the time.
        let vehicle = Vehicle::new(false).with("a.lua", &script()).answering(Answers::Slowly, 3);
        let client = vehicle.client();
        let transfer = async {
            if write {
                client.write("a.lua", &script(), QUIET).await.map_err(|e| e.cause)
            } else {
                client.read("a.lua", IGNORE).await.map(|_| ())
            }
        };
        let started = Instant::now();
        let (result, ()) = vehicle
            .during(async {
                tokio::join!(transfer, async {
                    tokio::time::sleep(Duration::from_millis(250)).await;
                    assert_eq!(lock(&vehicle.ftp.pending).len(), 3);
                    vehicle.ftp.interrupt();
                })
            })
            .await;
        assert_eq!(result, Err(FtpError::LinkLost));
        assert_eq!(started.elapsed(), Duration::from_millis(250));
        vehicle.during(tokio::time::sleep(ROUND_TRIP * 2)).await;
        assert_eq!(vehicle.open_files(), 0);
        // Anything still queued from before belongs to the old link.
        assert_eq!(client.read("a.lua", IGNORE).await, Err(FtpError::LinkLost));
    }
}

#[tokio::test(start_paused = true)]
async fn another_programs_forgotten_file_is_waited_out() {
    let vehicle = Vehicle::new(true).with("a.lua", b"x");
    vehicle.other_program_opens();
    vehicle.client().write("a.lua", b"y", QUIET).await.unwrap();
    assert_eq!(vehicle.file("a.lua"), Some(b"y".to_vec()));
    assert_eq!(vehicle.open_files(), 0);
}

#[tokio::test(start_paused = true)]
async fn another_program_in_the_middle_of_a_transfer_is_left_alone() {
    let vehicle = Vehicle::new(true).with("a.lua", b"x");
    vehicle.other_program_opens();
    let client = vehicle.client();
    let busy = async {
        loop {
            tokio::time::sleep(Duration::from_millis(500)).await;
            lock(&vehicle.card).open.get_mut(&0).unwrap().last_used = Instant::now();
        }
    };
    let error = tokio::select! {
        result = client.write("a.lua", b"y", QUIET) => result.unwrap_err(),
        () = busy => unreachable!(),
    };
    assert_eq!(ScriptError::from(error).code, "inUse");
    assert!(!error.unfinished);
    assert_eq!(vehicle.file("a.lua"), Some(b"x".to_vec()));
    assert_eq!(vehicle.open_files(), 1);
}

#[tokio::test(start_paused = true)]
async fn another_program_taking_over_partway_is_reported_at_once() {
    for write in [true, false] {
        let vehicle = Vehicle::new(true).with("a.lua", &script()).answering(Answers::Slowly, 3);
        let client = vehicle.client();
        let started = Instant::now();
        let transfer = async {
            let result = if write {
                client.write("a.lua", &script(), QUIET).await.map_err(ScriptError::from)
            } else {
                client.read("a.lua", IGNORE).await.map(|_| ()).map_err(ScriptError::from)
            };
            assert!(started.elapsed() < Duration::from_secs(1));
            result
        };
        let takeover = async {
            tokio::time::sleep(Duration::from_millis(250)).await;
            lock(&vehicle.card).open.clear();
            vehicle.other_program_opens();
        };
        let (result, ()) = vehicle.during(async { tokio::join!(transfer, takeover) }).await;
        assert_eq!(result.unwrap_err().code, "inUse");
        assert_eq!(vehicle.open_files(), 1, "the other program's file is left alone");
    }
}

#[tokio::test(start_paused = true)]
async fn more_blocks_take_fewer_round_trips() {
    for write in [true, false] {
        let mut trips = Vec::new();
        for blocks in 1..=MAX_BLOCKS {
            let vehicle = Vehicle::new(false).with("a.lua", &script()).answering(Answers::Slowly, blocks);
            vehicle.during(vehicle.client().close_leftover()).await.unwrap();
            let started = Instant::now();
            if write {
                vehicle.during(vehicle.client().write("a.lua", &script(), QUIET)).await.unwrap();
            } else {
                vehicle.during(vehicle.client().read("a.lua", IGNORE)).await.unwrap();
            }
            trips.push(started.elapsed().as_millis() / ROUND_TRIP.as_millis());
            assert_eq!(lock(&vehicle.card).longest_queue, blocks);
        }
        // Opening and closing take one each. A read also has to find the end.
        assert_eq!(trips, if write { [7, 5, 4, 4, 3] } else { [8, 5, 4, 4, 4] });
    }
}

#[tokio::test(start_paused = true)]
async fn what_has_arrived_never_has_gaps() {
    for link in links() {
        let vehicle = Vehicle::new(false).with("a.lua", &script()).answering(link.0, link.1);
        vehicle.lose(Lose::Answer(3));
        let seen = Mutex::new(Vec::new());
        let arrived = |bytes: &[u8], total: usize| {
            assert_eq!(total, 1000);
            assert_eq!(bytes, &script()[..bytes.len()], "{link:?}");
            lock(&seen).push(bytes.len());
        };
        vehicle.during(vehicle.client().read("a.lua", &arrived)).await.unwrap();
        assert_eq!(*lock(&seen), [0, 239, 478, 717, 956, 1000], "{link:?}");
    }
}

#[tokio::test(start_paused = true)]
async fn reads_a_file_of_another_size_than_it_was_told() {
    for link in links() {
        for claimed in [0, 1, 239, 999, 5000] {
            let vehicle = Vehicle::new(false).with("a.lua", &script()).answering(link.0, link.1);
            lock(&vehicle.card).claimed_size = Some(claimed);
            let read = vehicle.during(vehicle.client().read("a.lua", IGNORE)).await;
            assert_eq!(read, Ok(Some(script())), "{link:?} {claimed}");
        }
    }
}

#[tokio::test(start_paused = true)]
async fn a_block_that_comes_back_short_is_filled_in() {
    for link in links() {
        for offset in [0, 239, 956] {
            let vehicle = Vehicle::new(false).with("a.lua", &script()).answering(link.0, link.1);
            lock(&vehicle.card).short_read = Some(offset);
            let read = vehicle.during(vehicle.client().read("a.lua", IGNORE)).await;
            assert_eq!(read, Ok(Some(script())), "{link:?} {offset}");
        }
    }
}

#[tokio::test(start_paused = true)]
async fn a_full_card_is_named_and_closed() {
    let vehicle = Vehicle::new(false).answering(Answers::Slowly, 3);
    lock(&vehicle.card).full_after = Some(500);
    let error = vehicle.during(vehicle.client().write("a.lua", &script(), QUIET)).await.unwrap_err();
    assert!(error.unfinished);
    let error = ScriptError::from(error);
    assert_eq!(error.message, "The SD card is full or not working");
    assert_eq!(error.to_string(), "the SD card is full or not working, so the file didn't finish uploading");
    assert_eq!(vehicle.open_files(), 0);
}

#[tokio::test(start_paused = true)]
async fn a_late_answer_is_ignored() {
    let vehicle = Vehicle::new(false).with("a.lua", b"x");
    vehicle.lose(Lose::Answer(1));
    assert_eq!(vehicle.client().read("a.lua", IGNORE).await, Ok(Some(b"x".to_vec())));
    let late = lock(&vehicle.card).last_answer.unwrap();
    vehicle.ftp.on_reply(&late);
    assert_eq!(vehicle.client().read("a.lua", IGNORE).await, Ok(Some(b"x".to_vec())));
}

#[tokio::test(start_paused = true)]
async fn lists_past_one_packet() {
    let mut vehicle = Vehicle::new(false).with("lib/pid.lua", b"x");
    for n in 0..40 {
        vehicle = vehicle.with(&format!("script_{n:02}.lua"), b"abc");
    }
    let entries = vehicle.client().list("").await.unwrap();
    assert_eq!(entries.len(), 41);
    assert!(entries[0].is_dir && entries[0].name == "lib");
    assert_eq!((entries[40].name.as_str(), entries[40].size), ("script_39.lua", Some(3)));
}

#[tokio::test(start_paused = true)]
async fn progress_reaches_the_end() {
    let vehicle = Vehicle::new(false);
    let seen = Mutex::new(Vec::new());
    vehicle.client().write("a.lua", &script(), &|done, total| lock(&seen).push((done, total))).await.unwrap();
    let seen = seen.into_inner().unwrap();
    assert_eq!((seen[0], *seen.last().unwrap()), ((0, 1000), (1000, 1000)));
}
