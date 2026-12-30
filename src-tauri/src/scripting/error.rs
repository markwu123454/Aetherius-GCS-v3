use std::{fmt, io};

use serde::Serialize;

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptError {
    /// The same for every file stopped by the same cause, so the page can group them.
    pub code: String,
    /// A sentence of its own, or if `about_file`, one that follows the file's name.
    pub message: String,
    pub about_file: bool,
    /// The vehicle's copy is now cut short.
    pub unfinished: bool,
}

impl ScriptError {
    pub fn global(code: &str, message: impl Into<String>) -> Self {
        ScriptError { code: code.to_string(), message: message.into(), about_file: false, unfinished: false }
    }

    pub fn file(code: &str, message: impl Into<String>) -> Self {
        ScriptError { about_file: true, ..ScriptError::global(code, message) }
    }

    pub fn exists() -> Self {
        ScriptError::file("exists", "already exists there")
    }
}

/// For the CLI, whose messages start in lower case.
impl fmt::Display for ScriptError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if self.about_file {
            write!(f, "the file {}", self.message)?;
        } else {
            let mut chars = self.message.chars();
            let first = chars.next().map(|c| c.to_lowercase().to_string()).unwrap_or_default();
            write!(f, "{first}{}", chars.as_str())?;
        }
        if self.unfinished {
            write!(f, ", so the file didn't finish uploading")?;
        }
        Ok(())
    }
}

/// Files on this computer.
impl From<io::Error> for ScriptError {
    fn from(error: io::Error) -> Self {
        match error.kind() {
            io::ErrorKind::NotFound => ScriptError::file("missing", "doesn't exist anymore"),
            io::ErrorKind::AlreadyExists => ScriptError::exists(),
            io::ErrorKind::PermissionDenied => ScriptError::file("denied", "is open in another program or read-only"),
            io::ErrorKind::IsADirectory => ScriptError::file("folder", "is a folder"),
            io::ErrorKind::DirectoryNotEmpty => ScriptError::file("notEmpty", "isn't empty"),
            io::ErrorKind::InvalidData => ScriptError::file("notText", "isn't a text file"),
            io::ErrorKind::InvalidFilename => ScriptError::file("badName", "has a name this computer doesn't allow"),
            io::ErrorKind::StorageFull => ScriptError::global("diskFull", "This computer's disk is full"),
            _ => ScriptError::global("disk", format!("This computer couldn't read or write the file ({error})")),
        }
    }
}
