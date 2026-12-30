//! Per-vehicle storage: each board's folder and its `fc.json`. Keyed by hardware UID, since
//! `sysid` is often left at its default and collides.

use std::{
    fs,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::link::LinkState;

/// For boards that haven't reported a UID; very old firmware never does.
pub const UNKNOWN_VEHICLE_DIR: &str = "unknown";

/// `$APPDATA/<uid-hex>/`, created if missing. Needs no live link, so a board known only from a
/// USB scan works too.
pub fn dir_for_uid(app: &AppHandle, uid: &str) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?.join(uid);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

/// `$APPDATA/unknown/` without a UID. Doesn't check for a link.
pub fn vehicle_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let uid = {
        let link = app.state::<LinkState>();
        let snapshot = link.snapshot.lock().unwrap_or_else(|e| e.into_inner());
        snapshot.board_uid.clone()
    };
    dir_for_uid(app, &uid.unwrap_or_else(|| UNKNOWN_VEHICLE_DIR.to_string()))
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VehicleProfile {
    pub display_name: Option<String>,
    /// Matched by the UID `link::scan_links` derives. Defaults so older profiles still load.
    #[serde(default)]
    pub auto_connect: bool,
}

fn profile_path_for_uid(app: &AppHandle, uid: &str) -> Result<PathBuf, String> {
    Ok(dir_for_uid(app, uid)?.join("fc.json"))
}

/// Returns an empty profile if none is saved. Takes a UID because the Connect dropdown needs
/// profiles before connecting.
#[tauri::command]
pub fn get_board_profile(app: AppHandle, uid: String) -> Result<VehicleProfile, String> {
    let path = profile_path_for_uid(&app, &uid)?;
    if !path.exists() {
        return Ok(VehicleProfile::default());
    }
    let content = fs::read_to_string(&path).map_err(|e| e.to_string())?;
    serde_json::from_str(&content).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_board_profile(app: AppHandle, uid: String, profile: VehicleProfile) -> Result<(), String> {
    let path = profile_path_for_uid(&app, &uid)?;
    let content = serde_json::to_string_pretty(&profile).map_err(|e| e.to_string())?;
    fs::write(&path, content).map_err(|e| e.to_string())?;
    // Should override an earlier manual disconnect.
    if profile.auto_connect {
        crate::link::unmute(&app, &uid);
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KnownBoard {
    pub uid: String,
    pub display_name: Option<String>,
    pub auto_connect: bool,
}

/// One per `$APPDATA/<uid>/`, except `unknown/`. A folder without `fc.json` gets a default
/// profile.
#[tauri::command]
pub fn list_known_boards(app: AppHandle) -> Result<Vec<KnownBoard>, String> {
    let app_data = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let Ok(entries) = fs::read_dir(&app_data) else {
        return Ok(Vec::new());
    };

    let mut boards: Vec<KnownBoard> = entries
        .flatten()
        .filter(|entry| entry.file_type().is_ok_and(|t| t.is_dir()))
        .filter_map(|entry| entry.file_name().into_string().ok())
        .filter(|name| name != UNKNOWN_VEHICLE_DIR)
        .map(|uid| {
            let profile = get_board_profile(app.clone(), uid.clone()).unwrap_or_default();
            KnownBoard {uid, display_name: profile.display_name, auto_connect: profile.auto_connect}
        })
        .collect();

    boards.sort_by(|a, b| a.uid.cmp(&b.uid));
    Ok(boards)
}

/// Moves logs from the old flat `$APPDATA/logs/` into `unknown/logs/`, since their vehicle
/// isn't recorded.
pub fn migrate_legacy_logs(app: &AppHandle) {
    let Ok(app_data) = app.path().app_data_dir() else { return };
    migrate_legacy_logs_in(&app_data);
}

/// Takes a directory so tests can use a temp one.
fn migrate_legacy_logs_in(app_data: &Path) {
    let old_dir = app_data.join("logs");
    if !old_dir.is_dir() {
        return;
    }
    let new_dir = app_data.join(UNKNOWN_VEHICLE_DIR).join("logs");
    if fs::create_dir_all(&new_dir).is_err() {
        return;
    }
    let Ok(entries) = fs::read_dir(&old_dir) else { return };
    for entry in entries.flatten() {
        let from = entry.path();
        if from.is_file() {
            let _ = fs::rename(&from, new_dir.join(entry.file_name()));
        }
    }
    // Fails unless empty, so stray files or failed renames aren't lost.
    let _ = fs::remove_dir(&old_dir);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn moves_flat_logs_into_unknown_bucket() {
        let root = std::env::temp_dir().join(format!("aetherius-migrate-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let old_dir = root.join("logs");
        fs::create_dir_all(&old_dir).unwrap();
        fs::write(old_dir.join("00000021.bin"), b"flight data").unwrap();

        migrate_legacy_logs_in(&root);

        let moved = root.join(UNKNOWN_VEHICLE_DIR).join("logs").join("00000021.bin");
        assert!(moved.exists(), "log should have moved into unknown/logs/");
        assert_eq!(fs::read(&moved).unwrap(), b"flight data");
        assert!(!old_dir.exists(), "old flat logs/ dir should be removed once empty");

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn is_a_no_op_when_there_is_nothing_to_migrate() {
        let root = std::env::temp_dir().join(format!("aetherius-migrate-test-empty-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();

        migrate_legacy_logs_in(&root); // shouldn't panic or create anything

        assert!(!root.join(UNKNOWN_VEHICLE_DIR).exists());

        fs::remove_dir_all(&root).ok();
    }
}
