//! Unsaved edits and where each file was left off, kept beside the saved scripts. The Scripting
//! page decides what's in them.

use std::{
    fs::{self, File},
    io::Write,
    path::PathBuf,
};

use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use super::error::ScriptError;
use crate::vehicle_profile::dir_for_uid;

const FILE_NAME: &str = "script_drafts.json";

/// `vehicle` is what `scan_vehicle_scripts` returned; without one, this computer's scripts.
fn state_path(app: &AppHandle, vehicle: Option<&str>) -> Result<PathBuf, ScriptError> {
    let dir = match vehicle {
        Some(uid) => dir_for_uid(app, uid),
        None => app.path().app_data_dir().map_err(|e| e.to_string()),
    };
    Ok(dir.map_err(|e| ScriptError::global("disk", e))?.join(FILE_NAME))
}

#[tauri::command]
pub fn load_script_editor_state(app: AppHandle, vehicle: Option<String>) -> Result<Value, ScriptError> {
    let path = state_path(&app, vehicle.as_deref())?;
    if !path.exists() {
        return Ok(json!({}));
    }
    match serde_json::from_slice(&fs::read(&path)?) {
        Ok(state) => Ok(state),
        Err(_) => {
            // Set aside, so the next save doesn't replace what might be someone's only copy.
            fs::rename(&path, path.with_extension("unreadable.json"))?;
            Ok(json!({}))
        }
    }
}

#[tauri::command]
pub fn save_script_editor_state(app: AppHandle, vehicle: Option<String>, state: Value) -> Result<(), ScriptError> {
    let path = state_path(&app, vehicle.as_deref())?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    // Swapped in whole, so a crash or power cut leaves the last version intact.
    let temporary = path.with_extension("json.new");
    let mut file = File::create(&temporary)?;
    file.write_all(state.to_string().as_bytes())?;
    file.sync_all()?;
    drop(file);
    Ok(fs::rename(temporary, path)?)
}
