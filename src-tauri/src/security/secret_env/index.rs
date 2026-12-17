//! 密钥变量的非机密元数据索引：`{user_root}/secret_env/index.json`。

use crate::security::error::SecurityError;
use serde::{Deserialize, Serialize};
use specta::Type;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

const DIR: &str = "secret_env";
const FILE: &str = "index.json";
const VERSION: u32 = 1;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SecretEnvEntry {
    pub name: String,
    pub description: String,
    /// 所属命名组的组名。v66 起以 user.db 组表为准、列表时填入；落盘里的旧组串
    /// （0.4.4 及以前成对录入时写的 `A + B`）只在首次转换时读一次，之后不再生效、也不再写。
    #[serde(default)]
    pub group: Option<String>,
    /// 所属命名组的 id（只在列表时填，不落盘）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group_id: Option<String>,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
    /// 钥匙串里是否有值；只在列表时计算，落盘恒为 false。
    #[serde(default)]
    pub available: bool,
    /// 来源：空为用户录入；`forge` 为代码托管账号的预置条目（值在账号里，不可查看）。
    /// 预置条目只在列表时生成，不落盘。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct IndexFile {
    version: u32,
    entries: Vec<SecretEnvEntry>,
}

/// 同进程内串行"读-改-写"，避免设置页与卡片同时写丢更新。
pub(super) fn lock() -> MutexGuard<'static, ()> {
    static LOCK: Mutex<()> = Mutex::new(());
    LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub(super) fn path(user_root: &Path) -> PathBuf {
    user_root.join(DIR).join(FILE)
}

fn io_error(error: impl std::fmt::Display) -> SecurityError {
    SecurityError::Validation(format!("secret env index: {error}"))
}

pub(super) fn read(user_root: &Path) -> Result<Vec<SecretEnvEntry>, SecurityError> {
    let bytes = match std::fs::read(path(user_root)) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(io_error(error)),
    };
    let mut entries = serde_json::from_slice::<IndexFile>(&bytes)
        .map_err(io_error)?
        .entries;
    entries.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(entries)
}

pub(super) fn write(user_root: &Path, entries: &[SecretEnvEntry]) -> Result<(), SecurityError> {
    let target = path(user_root);
    let dir = target.parent().expect("index path has a parent");
    std::fs::create_dir_all(dir).map_err(io_error)?;
    let body = serde_json::to_vec_pretty(&IndexFile {
        version: VERSION,
        entries: entries
            .iter()
            .map(|entry| SecretEnvEntry {
                available: false,
                group_id: None,
                ..entry.clone()
            })
            .collect(),
    })
    .map_err(io_error)?;
    let tmp = dir.join(format!("{FILE}.tmp"));
    std::fs::write(&tmp, body).map_err(io_error)?;
    std::fs::rename(&tmp, &target).map_err(io_error)
}

pub(super) fn upsert(entries: &mut Vec<SecretEnvEntry>, name: &str, description: &str) {
    let now = chrono::Utc::now().timestamp_millis();
    if let Some(entry) = entries.iter_mut().find(|entry| entry.name == name) {
        if !description.is_empty() {
            entry.description = description.to_owned();
        }
        entry.updated_at_ms = now;
        return;
    }
    entries.push(SecretEnvEntry {
        name: name.to_owned(),
        description: description.to_owned(),
        group: None,
        group_id: None,
        created_at_ms: now,
        updated_at_ms: now,
        available: false,
        source: None,
    });
    entries.sort_by(|a, b| a.name.cmp(&b.name));
}
