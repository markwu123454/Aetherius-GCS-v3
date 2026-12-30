use std::time::Duration;

use mavlink::dialects::ardupilotmega::{MavCmd, MavResult};
use tauri::{AppHandle, Manager};

use super::error::ScriptError;
use super::vehicle_cache::scripts_loaded;
use crate::{
    cli::{console, CliState},
    commands::{self, CommandError},
    link::LinkState,
};

/// `SCRIPTING_CMD_STOP_AND_RESTART`.
const STOP_AND_RESTART: f32 = 3.0;

/// Returns the Lua errors reported within `wait` of restarting.
pub(crate) async fn restart(app: &AppHandle, wait: Duration) -> Result<Vec<String>, ScriptError> {
    let target = (*app.state::<LinkState>().target.lock().unwrap_or_else(|e| e.into_inner()))
        .ok_or_else(|| ScriptError::global("noVehicle", "No vehicle connected"))?;
    let console = &app.state::<CliState>().console;
    let since = console.last_seq();
    let params = [STOP_AND_RESTART, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0];
    match commands::send_sync(app, MavCmd::MAV_CMD_SCRIPTING, params, target, Duration::from_secs(3)).await {
        Ok(MavResult::MAV_RESULT_ACCEPTED) => {}
        Ok(_) => return Err(ScriptError::global("cantRestart", "This firmware can't restart scripting")),
        Err(CommandError::Timeout) => return Err(ScriptError::global("noReply", "The vehicle stopped answering")),
        Err(_) => return Err(ScriptError::global("linkLost", "The vehicle disconnected")),
    }
    scripts_loaded(app);
    tokio::time::sleep(wait).await;
    Ok(console.after(since).into_iter().filter(console::is_lua_error).map(|m| m.text).collect())
}

#[tauri::command]
pub async fn restart_scripts(app: AppHandle) -> Result<Vec<String>, ScriptError> {
    restart(&app, Duration::from_secs(3)).await
}
