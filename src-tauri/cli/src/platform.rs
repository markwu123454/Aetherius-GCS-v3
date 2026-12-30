use std::sync::atomic::{AtomicBool, Ordering};

static INTERRUPTED: AtomicBool = AtomicBool::new(false);

pub fn interrupted() -> bool {
    INTERRUPTED.load(Ordering::SeqCst)
}

#[cfg(windows)]
mod imp {
    use super::INTERRUPTED;
    use std::sync::atomic::Ordering;
    use windows_sys::Win32::Foundation::{CloseHandle, BOOL, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Console::SetConsoleCtrlHandler;
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
    };
    use windows_sys::Win32::System::Time::{GetTimeZoneInformation, TIME_ZONE_INFORMATION};

    pub fn process_chain() -> Vec<String> {
        let mut table: Vec<(u32, u32, String)> = Vec::new();
        unsafe {
            let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if snapshot == INVALID_HANDLE_VALUE {
                return Vec::new();
            }
            let mut entry: PROCESSENTRY32W = std::mem::zeroed();
            entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
            if Process32FirstW(snapshot, &mut entry) != 0 {
                loop {
                    let len = entry.szExeFile.iter().position(|&c| c == 0).unwrap_or(entry.szExeFile.len());
                    let name = String::from_utf16_lossy(&entry.szExeFile[..len]);
                    table.push((entry.th32ProcessID, entry.th32ParentProcessID, name));
                    if Process32NextW(snapshot, &mut entry) == 0 {
                        break;
                    }
                }
            }
            CloseHandle(snapshot);
        }
        let mut chain = Vec::new();
        let mut pid = std::process::id();
        for _ in 0..6 {
            let Some((_, parent, name)) = table.iter().find(|(p, _, _)| *p == pid) else { break };
            chain.push(name.clone());
            if *parent == 0 || *parent == pid {
                break;
            }
            pid = *parent;
        }
        chain
    }

    pub fn utc_offset_minutes() -> i32 {
        unsafe {
            let mut info: TIME_ZONE_INFORMATION = std::mem::zeroed();
            let mode = GetTimeZoneInformation(&mut info);
            // TIME_ZONE_ID_DAYLIGHT
            let bias = info.Bias + if mode == 2 { info.DaylightBias } else { info.StandardBias };
            -bias
        }
    }

    unsafe extern "system" fn on_ctrl(_ctrl_type: u32) -> BOOL {
        INTERRUPTED.store(true, Ordering::SeqCst);
        1
    }

    pub fn catch_ctrl_c() {
        unsafe {
            SetConsoleCtrlHandler(Some(on_ctrl), 1);
        }
    }
}

#[cfg(unix)]
mod imp {
    use super::INTERRUPTED;
    use std::sync::atomic::Ordering;

    /// From `/proc`, so empty outside Linux.
    pub fn process_chain() -> Vec<String> {
        let mut chain = Vec::new();
        let mut pid = std::process::id();
        for _ in 0..6 {
            let Ok(status) = std::fs::read_to_string(format!("/proc/{pid}/status")) else { break };
            let field = |name: &str| status.lines().find_map(|line| line.strip_prefix(name)).map(str::trim);
            let Some(name) = field("Name:") else { break };
            chain.push(name.to_string());
            match field("PPid:").and_then(|parent| parent.parse().ok()) {
                Some(parent) if parent != 0 => pid = parent,
                _ => break,
            }
        }
        chain
    }

    pub fn utc_offset_minutes() -> i32 {
        unsafe {
            let now = libc::time(std::ptr::null_mut());
            let mut local: libc::tm = std::mem::zeroed();
            if libc::localtime_r(&now, &mut local).is_null() {
                return 0;
            }
            (local.tm_gmtoff / 60) as i32
        }
    }

    extern "C" fn on_interrupt(_signal: libc::c_int) {
        INTERRUPTED.store(true, Ordering::SeqCst);
    }

    pub fn catch_ctrl_c() {
        unsafe {
            libc::signal(libc::SIGINT, on_interrupt as *const () as libc::sighandler_t);
        }
    }
}

pub use imp::{catch_ctrl_c, process_chain, utc_offset_minutes};

/// The folder Tauri puts the app's own data folder in.
#[cfg(windows)]
pub fn app_data_dir() -> Option<std::path::PathBuf> {
    std::env::var_os("APPDATA").map(std::path::PathBuf::from)
}

/// The folder Tauri puts the app's own data folder in.
#[cfg(unix)]
pub fn app_data_dir() -> Option<std::path::PathBuf> {
    let set = std::env::var_os("XDG_DATA_HOME").map(std::path::PathBuf::from).filter(|dir| dir.is_absolute());
    set.or_else(|| Some(std::path::PathBuf::from(std::env::var_os("HOME")?).join(".local/share")))
}
