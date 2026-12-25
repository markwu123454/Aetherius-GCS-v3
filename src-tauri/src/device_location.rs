//! Asks the OS directly: the webview's Geolocation API would show WebView2's own permission
//! prompt. Windows only; `None` elsewhere or when location is off or denied.

use serde::Serialize;

#[derive(Serialize)]
pub struct DeviceLocation {
    lat: f64,
    lon: f64,
}

/// Even an old fix places a vehicle sitting on the bench.
#[cfg(windows)]
const MAX_AGE: std::time::Duration = std::time::Duration::from_secs(10 * 60);

#[cfg(windows)]
const TIMEOUT: std::time::Duration = std::time::Duration::from_secs(10);

#[tauri::command]
pub async fn device_location() -> Option<DeviceLocation> {
    tauri::async_runtime::spawn_blocking(look_up).await.ok().flatten()
}

#[cfg(windows)]
fn look_up() -> Option<DeviceLocation> {
    use windows::Devices::Geolocation::Geolocator;
    use windows::Foundation::TimeSpan;

    // TimeSpan counts 100 ns ticks.
    let ticks = |d: std::time::Duration| TimeSpan {Duration: (d.as_nanos() / 100) as i64};

    let locator = Geolocator::new().ok()?;
    let position = locator
        .GetGeopositionAsyncWithAgeAndTimeout(ticks(MAX_AGE), ticks(TIMEOUT))
        .ok()?
        .get()
        .ok()?;
    let point = position.Coordinate().ok()?.Point().ok()?.Position().ok()?;
    Some(DeviceLocation {lat: point.Latitude, lon: point.Longitude})
}

#[cfg(not(windows))]
fn look_up() -> Option<DeviceLocation> {
    None
}
