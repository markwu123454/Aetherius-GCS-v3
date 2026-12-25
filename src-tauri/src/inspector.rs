use std::{
    collections::{HashMap, VecDeque},
    sync::Mutex,
    time::{Duration, Instant},
};

use mavlink::{dialects::ardupilotmega::MavMessage, Message};
use tauri::{AppHandle, Emitter, Manager};

/// Caps the emit rate regardless of link traffic.
const EMIT_INTERVAL: Duration = Duration::from_millis(200);

/// Long enough to smooth bursts, short enough that a stopped type reads as stopped within a
/// couple of seconds.
const HZ_WINDOW: Duration = Duration::from_secs(2);

const MAX_HISTORY: usize = 10;

struct TypeStats {
    count: u64,
    /// Arrival times within `HZ_WINDOW`, oldest first.
    recent: VecDeque<Instant>,
    last_seen: Instant,
    /// Oldest first. `MavMessage` serializes with a `type` tag, so entries carry the variant
    /// name and every field.
    history: VecDeque<serde_json::Value>,
}

#[derive(Default)]
pub struct InspectorState {
    stats: Mutex<HashMap<&'static str, TypeStats>>,
    last_emit: Mutex<Option<Instant>>,
}

pub fn observe(app: &AppHandle, message: &MavMessage) {
    {
        let state = app.state::<InspectorState>();
        let mut stats = state.stats.lock().unwrap_or_else(|e| e.into_inner());
        let now = Instant::now();
        let entry = stats.entry(message.message_name()).or_insert_with(|| TypeStats {
            count: 0,
            recent: VecDeque::new(),
            last_seen: now,
            history: VecDeque::new(),
        });
        entry.count += 1;
        entry.last_seen = now;
        entry.recent.push_back(now);
        while let Some(&front) = entry.recent.front() {
            if now.duration_since(front) > HZ_WINDOW {
                entry.recent.pop_front();
            } else {
                break;
            }
        }
        entry.history.push_back(serde_json::to_value(message).unwrap_or(serde_json::Value::Null));
        if entry.history.len() > MAX_HISTORY {
            entry.history.pop_front();
        }
    }
    maybe_emit(app);
}

/// `0.0` until there are two arrivals. Divides by the span actually covered, since dividing by
/// `HZ_WINDOW` would understate a fast sender until the window fills.
fn type_hz(recent: &VecDeque<Instant>) -> f32 {
    let (Some(&oldest), Some(&newest)) = (recent.front(), recent.back()) else {
        return 0.0;
    };
    let span = newest.duration_since(oldest).as_secs_f32();
    if span <= 0.0 {
        return 0.0;
    }
    (recent.len() - 1) as f32 / span
}

fn maybe_emit(app: &AppHandle) {
    let state = app.state::<InspectorState>();
    {
        let mut last_emit = state.last_emit.lock().unwrap_or_else(|e| e.into_inner());
        let now = Instant::now();
        if let Some(previous) = *last_emit {
            if now.duration_since(previous) < EMIT_INTERVAL {
                return;
            }
        }
        *last_emit = Some(now);
    }

    let stats = state.stats.lock().unwrap_or_else(|e| e.into_inner());
    let now = Instant::now();
    let rows: Vec<serde_json::Value> = stats
        .iter()
        .map(|(name, s)| {
            // Newest first, as in the console.
            let history: Vec<&serde_json::Value> = s.history.iter().rev().collect();
            serde_json::json!({
                "name": name,
                "count": s.count,
                "hz": type_hz(&s.recent),
                "ageMs": now.duration_since(s.last_seen).as_millis() as u64,
                "history": history,
            })
        })
        .collect();
    let _ = app.emit("inspector-stats", rows);
}

/// Drops the message types too, so ones that stopped arriving disappear.
#[tauri::command]
pub fn reset_inspector_stats(app: AppHandle) {
    let state = app.state::<InspectorState>();
    state.stats.lock().unwrap_or_else(|e| e.into_inner()).clear();
    let _ = app.emit("inspector-stats", Vec::<serde_json::Value>::new());
}
