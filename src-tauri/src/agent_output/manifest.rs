use super::error::AgentOutputError;
use serde::Deserialize;
use std::path::{Path, PathBuf};

const OUT_DIR: &str = "out";
const MANIFEST_FILE: &str = "manifest.json";

#[derive(Debug, Deserialize)]
pub(crate) struct LegacyOutput {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub stored_path: String,
    #[serde(default)]
    pub turn_id: String,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub source: String,
    #[serde(default = "default_primary")]
    pub primary: bool,
}

fn default_primary() -> bool {
    true
}

pub(crate) fn read_thread(
    conversations_dir: &Path,
    thread_id: &str,
) -> Result<Vec<LegacyOutput>, AgentOutputError> {
    let path = manifest_path(conversations_dir, thread_id);
    if !path.is_file() {
        return Ok(Vec::new());
    }
    let raw = std::fs::read_to_string(&path)?;
    serde_json::from_str(&raw).map_err(|error| {
        AgentOutputError::Manifest(format!(
            "thread_id_len={}, manifest_path_len={}, error={error}",
            thread_id.len(),
            path.to_string_lossy().len()
        ))
    })
}

pub(crate) fn thread_ids(conversations_dir: &Path) -> Result<Vec<String>, AgentOutputError> {
    let mut ids = Vec::new();
    if !conversations_dir.is_dir() {
        return Ok(ids);
    }
    for entry in std::fs::read_dir(conversations_dir)? {
        let entry = entry?;
        if !entry.file_type()?.is_dir() {
            continue;
        }
        let thread_id = entry.file_name().to_string_lossy().to_string();
        if manifest_path(conversations_dir, &thread_id).is_file() {
            ids.push(thread_id);
        }
    }
    Ok(ids)
}

pub(crate) fn resolve_path(
    conversations_dir: &Path,
    thread_id: &str,
    stored_path: &str,
) -> PathBuf {
    let path = PathBuf::from(stored_path);
    if path.is_absolute() {
        return path;
    }
    let from_conversations = conversations_dir.join(&path);
    if from_conversations.exists() {
        return from_conversations;
    }
    conversations_dir.join(thread_id).join(path)
}

fn manifest_path(conversations_dir: &Path, thread_id: &str) -> PathBuf {
    conversations_dir
        .join(thread_id)
        .join(OUT_DIR)
        .join(MANIFEST_FILE)
}
