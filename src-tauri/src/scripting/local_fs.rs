use std::{
    fs,
    path::{Component, Path, PathBuf},
};

use serde::Serialize;
use tauri::{AppHandle, Manager};

use super::error::ScriptError;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalEntry {
    pub name: String,
    pub is_dir: bool,
}

fn scripts_dir(app: &AppHandle) -> Result<PathBuf, ScriptError> {
    let dir = app.path().app_data_dir().map_err(|e| ScriptError::global("disk", e.to_string()))?.join("scripts");
    fs::create_dir_all(&dir)?;
    Ok(dir)
}

/// Every frontend path must pass this before touching a filesystem or FTP request. Paths are
/// relative and forward-slash separated (`""` is the root); `..`, drive prefixes and root
/// anchors are rejected so nothing escapes the tree.
pub(super) fn validate_relative_path(relative: &str) -> Result<(), ScriptError> {
    for component in Path::new(relative).components() {
        if !matches!(component, Component::Normal(_)) {
            return Err(ScriptError::file("badName", "has a name that can't be used"));
        }
    }
    Ok(())
}

pub(super) fn resolve_local_path(app: &AppHandle, relative: &str) -> Result<PathBuf, ScriptError> {
    validate_relative_path(relative)?;
    let mut resolved = scripts_dir(app)?;
    for component in Path::new(relative).components() {
        resolved.push(component);
    }
    Ok(resolved)
}

#[tauri::command]
pub fn list_local_dir(app: AppHandle, path: String) -> Result<Vec<LocalEntry>, ScriptError> {
    let dir = resolve_local_path(&app, &path)?;
    let mut entries = Vec::new();
    for entry in fs::read_dir(&dir)? {
        let entry = entry?;
        let is_dir = entry.metadata()?.is_dir();
        entries.push(LocalEntry {name: entry.file_name().to_string_lossy().to_string(), is_dir});
    }
    Ok(entries)
}

#[tauri::command]
pub fn read_local_file(app: AppHandle, path: String) -> Result<String, ScriptError> {
    Ok(fs::read_to_string(resolve_local_path(&app, &path)?)?)
}

#[tauri::command]
pub fn write_local_file(app: AppHandle, path: String, content: String) -> Result<(), ScriptError> {
    let resolved = resolve_local_path(&app, &path)?;
    // An unsaved script outlives its folder.
    if let Some(parent) = resolved.parent() {
        fs::create_dir_all(parent)?;
    }
    Ok(fs::write(resolved, content)?)
}

/// For files dropped in from outside, which may not be text.
#[tauri::command]
pub fn import_local_file(app: AppHandle, path: String, bytes: Vec<u8>, overwrite: bool) -> Result<(), ScriptError> {
    let resolved = resolve_local_path(&app, &path)?;
    if resolved.is_dir() || (resolved.exists() && !overwrite) {
        return Err(ScriptError::exists());
    }
    Ok(fs::write(resolved, bytes)?)
}

#[tauri::command]
pub fn create_local_file(app: AppHandle, path: String) -> Result<(), ScriptError> {
    let resolved = resolve_local_path(&app, &path)?;
    if resolved.exists() {
        return Err(ScriptError::exists());
    }
    Ok(fs::write(resolved, "")?)
}

#[tauri::command]
pub fn create_local_dir(app: AppHandle, path: String) -> Result<(), ScriptError> {
    let resolved = resolve_local_path(&app, &path)?;
    if resolved.exists() {
        return Err(ScriptError::exists());
    }
    Ok(fs::create_dir(resolved)?)
}

#[tauri::command]
pub fn delete_local(app: AppHandle, path: String) -> Result<(), ScriptError> {
    let resolved = resolve_local_path(&app, &path)?;
    if resolved.is_dir() {
        Ok(fs::remove_dir_all(resolved)?)
    } else {
        Ok(fs::remove_file(resolved)?)
    }
}

#[tauri::command]
pub fn rename_local(app: AppHandle, old_path: String, new_path: String, overwrite: bool) -> Result<(), ScriptError> {
    let old_resolved = resolve_local_path(&app, &old_path)?;
    let new_resolved = resolve_local_path(&app, &new_path)?;
    if new_resolved.exists() {
        if !overwrite || new_resolved.is_dir() {
            return Err(ScriptError::exists());
        }
        fs::remove_file(&new_resolved)?;
    }
    Ok(fs::rename(old_resolved, new_resolved)?)
}

#[tauri::command]
pub fn absolute_local_path(app: AppHandle, path: String) -> Result<String, ScriptError> {
    Ok(resolve_local_path(&app, &path)?.to_string_lossy().to_string())
}
