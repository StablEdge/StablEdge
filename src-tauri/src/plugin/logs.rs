use serde::Serialize;
use std::io::Write;
use std::path::Path;

const LOG_FILE: &str = "plugin.ndjson";
const MAX_LOG_BYTES: u64 = 2 * 1024 * 1024;

#[derive(Serialize)]
pub struct PluginLogEntry<'a> {
    pub timestamp: String,
    pub code: &'a str,
    pub message: String,
    pub tier: &'a str,
    pub plugin_id: &'a str,
    pub source_id: Option<&'a str>,
    pub request_id: Option<&'a str>,
}

pub fn append(
    logs_dir: &Path,
    code: &str,
    message: &str,
    tier: &str,
    plugin_id: &str,
    source_id: Option<&str>,
    request_id: Option<&str>,
) -> std::io::Result<()> {
    std::fs::create_dir_all(logs_dir)?;
    let path = logs_dir.join(LOG_FILE);
    if path.metadata().map(|m| m.len()).unwrap_or(0) >= MAX_LOG_BYTES {
        let previous = logs_dir.join("plugin.1.ndjson");
        let _ = std::fs::remove_file(&previous);
        std::fs::rename(&path, previous)?;
    }
    let entry = PluginLogEntry {
        timestamp: chrono::Utc::now().to_rfc3339(),
        code,
        message: crate::security::redaction::redact_and_truncate(message, 500),
        tier,
        plugin_id,
        source_id,
        request_id,
    };
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)?;
    serde_json::to_writer(&mut file, &entry)?;
    file.write_all(b"\n")
}
