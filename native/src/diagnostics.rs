use serde::{Deserialize, Serialize};
use std::{
    env,
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::Path,
};

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    Error,
    Warn,
    #[default]
    Info,
}

impl Level {
    pub fn label(self) -> &'static str {
        match self {
            Self::Error => "ERROR",
            Self::Warn => "WARN",
            Self::Info => "INFO",
        }
    }
}

pub fn redact_log(line: &str) -> String {
    let home = env::var("USERPROFILE").or_else(|_| env::var("HOME")).unwrap_or_default();
    redact_home(line.lines().next().unwrap_or(""), &home)
        .chars()
        .filter(|c| !c.is_control())
        .take(1000)
        .collect()
}

fn redact_home(line: &str, home: &str) -> String {
    if home.is_empty() || home == "/" || home.ends_with(":\\") {
        return line.to_string();
    }
    let home = home.replace('\\', "/");
    let canonical = line.replace('\\', "/");
    let (needle, source) = if home.as_bytes().get(1) == Some(&b':') {
        (home.to_ascii_lowercase(), canonical.to_ascii_lowercase())
    } else {
        (home, canonical)
    };
    let mut redacted = String::with_capacity(line.len());
    let mut offset = 0;
    for (idx, word) in source.match_indices(&needle) {
        redacted.push_str(&line[offset..idx]);
        redacted.push('~');
        offset = idx + word.len();
    }
    redacted.push_str(&line[offset..]);
    redacted
}

pub fn recent_logs(dir: &Path) -> Vec<String> {
    const TAIL_BYTES: u64 = 64 * 1024;
    let mut lines = Vec::new();
    for name in ["debug.log.1", "debug.log"] {
        let Ok(mut file) = File::open(dir.join(name)) else { continue };
        let Ok(meta) = file.metadata() else { continue };
        let start = meta.len().saturating_sub(TAIL_BYTES);
        if file.seek(SeekFrom::Start(start)).is_err() {
            continue;
        }
        let mut bytes = Vec::new();
        if file.take(TAIL_BYTES).read_to_end(&mut bytes).is_err() {
            continue;
        }
        let text = String::from_utf8_lossy(&bytes);
        lines.extend(text.lines().skip(usize::from(start > 0)).map(redact_log));
    }
    lines.drain(..lines.len().saturating_sub(50));
    lines
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn diagnostics_redacts_windows_paths_with_either_separator() {
        assert_eq!(
            redact_home(r"C:\Users\example\one c:/users/EXAMPLE/two", r"C:\Users\example"),
            r"~\one ~/two"
        );
        assert_eq!(redact_home("/home/example/notes", "/home/example"), "~/notes");
    }
}
