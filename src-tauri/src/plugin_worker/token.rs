use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio::sync::RwLock;
use uuid::Uuid;

use super::types::WorkerCaller;

const MAX_TOKEN_TTL: Duration = Duration::from_secs(15 * 60);
const MAX_CHUNK_BYTES: u64 = 1024 * 1024;

struct FileGrant {
    caller_key: String,
    root: PathBuf,
    expires_at: Instant,
    remaining_bytes: u64,
}

#[derive(Default)]
pub struct WorkerTokenBroker {
    file_tokens: RwLock<HashMap<String, FileGrant>>,
}

impl WorkerTokenBroker {
    /// Revoke every account-bound capability before an account scope switch.
    pub async fn clear_all(&self) {
        self.file_tokens.write().await.clear();
    }

    pub async fn transfer_tokens(
        &self,
        source: &WorkerCaller,
        target: &WorkerCaller,
        value: &mut Value,
    ) -> Result<(), String> {
        let mut file_values = Vec::new();
        collect_token_values(value, &mut file_values);
        let source_key = caller_key(source);
        let target_key = caller_key(target);
        let mut replacements = HashMap::new();
        let mut file_tokens = self.file_tokens.write().await;
        for token in &file_values {
            match file_tokens.get(token) {
                Some(grant)
                    if grant.caller_key == source_key && grant.expires_at > Instant::now() => {}
                Some(_) => return Err("PLUGIN_WORKER_FILE_TOKEN_EXPIRED".to_owned()),
                None => return Err("PLUGIN_WORKER_FILE_TOKEN_INVALID".to_owned()),
            }
        }
        for token in file_values {
            let mut grant = file_tokens.remove(&token).expect("validated file token");
            let replacement = Uuid::new_v4().to_string();
            grant.caller_key = target_key.clone();
            file_tokens.insert(replacement.clone(), grant);
            replacements.insert(token, replacement);
        }
        drop(file_tokens);
        replace_token_values(value, &replacements);
        Ok(())
    }

    pub async fn revoke_worker(&self, plugin_id: &str, worker_id: &str) {
        let prefix = format!("{plugin_id}@");
        let marker = format!(":{worker_id}:");
        self.file_tokens.write().await.retain(|_, grant| {
            !(grant.caller_key.starts_with(&prefix) && grant.caller_key.contains(&marker))
        });
    }

    pub async fn revoke_plugin(&self, plugin_id: &str) {
        let prefix = format!("{plugin_id}@");
        self.file_tokens
            .write()
            .await
            .retain(|_, grant| !grant.caller_key.starts_with(&prefix));
    }

    pub async fn issue_file(
        &self,
        caller: &WorkerCaller,
        root: PathBuf,
        ttl: Duration,
        byte_budget: u64,
        _epoch: u64,
    ) -> Result<String, String> {
        let root = root
            .canonicalize()
            .map_err(|_| "PLUGIN_WORKER_FILE_ROOT_INVALID".to_owned())?;
        let token = Uuid::new_v4().to_string();
        self.file_tokens.write().await.insert(
            token.clone(),
            FileGrant {
                caller_key: caller_key(caller),
                root,
                expires_at: Instant::now() + ttl.min(MAX_TOKEN_TTL),
                remaining_bytes: byte_budget,
            },
        );
        Ok(token)
    }

    pub async fn read_file_chunk(
        &self,
        caller: &WorkerCaller,
        token: &str,
        relative_path: &str,
        offset: u64,
        max_bytes: u64,
    ) -> Result<Vec<u8>, String> {
        let mut tokens = self.file_tokens.write().await;
        let grant = tokens
            .get_mut(token)
            .ok_or_else(|| "PLUGIN_WORKER_FILE_TOKEN_INVALID".to_owned())?;
        if grant.caller_key != caller_key(caller) || grant.expires_at <= Instant::now() {
            tokens.remove(token);
            return Err("PLUGIN_WORKER_FILE_TOKEN_EXPIRED".to_owned());
        }
        let relative = Path::new(relative_path);
        if relative.is_absolute()
            || relative
                .components()
                .any(|part| !matches!(part, Component::Normal(_)))
        {
            return Err("PLUGIN_WORKER_FILE_PATH_DENIED".to_owned());
        }
        let path = grant.root.join(relative);
        reject_symlink_path(&grant.root, &path)?;
        let canonical = path
            .canonicalize()
            .map_err(|_| "PLUGIN_WORKER_FILE_NOT_FOUND".to_owned())?;
        if !canonical.starts_with(&grant.root) {
            return Err("PLUGIN_WORKER_FILE_PATH_DENIED".to_owned());
        }
        let amount = max_bytes.min(MAX_CHUNK_BYTES).min(grant.remaining_bytes);
        if amount == 0 {
            return Err("PLUGIN_WORKER_FILE_BUDGET_EXHAUSTED".to_owned());
        }
        let mut file = tokio::fs::File::open(canonical)
            .await
            .map_err(|_| "PLUGIN_WORKER_FILE_NOT_FOUND".to_owned())?;
        file.seek(std::io::SeekFrom::Start(offset))
            .await
            .map_err(|_| "PLUGIN_WORKER_FILE_READ_FAILED".to_owned())?;
        let mut bytes = vec![0_u8; amount as usize];
        let read = file
            .read(&mut bytes)
            .await
            .map_err(|_| "PLUGIN_WORKER_FILE_READ_FAILED".to_owned())?;
        bytes.truncate(read);
        grant.remaining_bytes = grant.remaining_bytes.saturating_sub(read as u64);
        Ok(bytes)
    }

    pub async fn stat_file(
        &self,
        caller: &WorkerCaller,
        token: &str,
        relative_path: &str,
    ) -> Result<Value, String> {
        let mut tokens = self.file_tokens.write().await;
        let grant = tokens
            .get_mut(token)
            .ok_or_else(|| "PLUGIN_WORKER_FILE_TOKEN_INVALID".to_owned())?;
        if grant.caller_key != caller_key(caller) || grant.expires_at <= Instant::now() {
            tokens.remove(token);
            return Err("PLUGIN_WORKER_FILE_TOKEN_EXPIRED".to_owned());
        }
        let relative = Path::new(relative_path);
        if relative.is_absolute()
            || relative
                .components()
                .any(|part| !matches!(part, Component::Normal(_)))
        {
            return Err("PLUGIN_WORKER_FILE_PATH_DENIED".to_owned());
        }
        let path = grant.root.join(relative);
        reject_symlink_path(&grant.root, &path)?;
        let metadata = path
            .metadata()
            .map_err(|_| "PLUGIN_WORKER_FILE_NOT_FOUND".to_owned())?;
        Ok(json!({
            "kind": if metadata.is_file() { "file" } else { "directory" },
            "size": metadata.len(),
            "modified_ms": metadata.modified().ok()
                .and_then(|value| value.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|value| value.as_millis() as u64)
                .unwrap_or(0),
        }))
    }
}

fn caller_key(caller: &WorkerCaller) -> String {
    format!(
        "{}@{}:{}:{}",
        caller.plugin_id, caller.plugin_version, caller.worker_id, caller.worker_instance_id
    )
}

fn collect_token_values(value: &Value, file_tokens: &mut Vec<String>) {
    match value {
        Value::Object(object) => {
            for (key, value) in object {
                if let Some(token) = value.as_str() {
                    if key == "file_token" && !file_tokens.iter().any(|item| item == token) {
                        file_tokens.push(token.to_owned());
                    }
                }
                collect_token_values(value, file_tokens);
            }
        }
        Value::Array(items) => {
            for item in items {
                collect_token_values(item, file_tokens);
            }
        }
        _ => {}
    }
}

fn replace_token_values(value: &mut Value, replacements: &HashMap<String, String>) {
    match value {
        Value::Object(object) => {
            for (key, value) in object {
                if key == "file_token" {
                    if let Some(current) = value.as_str() {
                        if let Some(replacement) = replacements.get(current) {
                            *value = Value::String(replacement.clone());
                            continue;
                        }
                    }
                }
                replace_token_values(value, replacements);
            }
        }
        Value::Array(items) => {
            for item in items {
                replace_token_values(item, replacements);
            }
        }
        _ => {}
    }
}

fn reject_symlink_path(root: &Path, path: &Path) -> Result<(), String> {
    let relative = path
        .strip_prefix(root)
        .map_err(|_| "PLUGIN_WORKER_FILE_PATH_DENIED".to_owned())?;
    let mut current = root.to_path_buf();
    for part in relative.components() {
        current.push(part);
        if std::fs::symlink_metadata(&current)
            .map(|metadata| metadata.file_type().is_symlink())
            .unwrap_or(false)
        {
            return Err("PLUGIN_WORKER_FILE_SYMLINK_DENIED".to_owned());
        }
    }
    Ok(())
}

#[cfg(test)]
#[path = "token/tests.rs"]
mod tests;
