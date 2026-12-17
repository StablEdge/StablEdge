//! 每台 SSH 主机的密钥授权与变量白名单：`{user_root}/secret_env/remote_hosts.json`。
//!
//! 只存非机密元数据（profile id、连接目标、授权时间、允许的变量名），不存值。
//! 记录按 `profile_id` 绑定，同时记下授权时的 `user@host:port`：profile 被改指向
//! 另一台机器后视为未授权，必须重新确认，避免白名单被"搬"到别的主机。

use super::constants::{HOSTS_FILE, HOSTS_FILE_VERSION, MAX_HOSTS};
use crate::security::error::SecurityError;
use crate::security::secret_env::MAX_ENTRIES;
use serde::{Deserialize, Serialize};
use specta::Type;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

const DIR: &str = "secret_env";

/// 一台主机的授权记录（前端设置页与授权卡共用）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RemoteHostGrant {
    pub profile_id: String,
    /// 授权时的连接目标 `user@host:port`；与当前 profile 不一致即失效。
    pub target: String,
    pub granted_at_ms: i64,
    pub updated_at_ms: i64,
    /// 允许送往这台主机的变量名（已排序去重）。
    pub allowed: Vec<String>,
}

#[derive(Serialize, Deserialize)]
struct HostsFile {
    version: u32,
    hosts: Vec<RemoteHostGrant>,
}

fn io_error(error: impl std::fmt::Display) -> SecurityError {
    SecurityError::Validation(format!("secret env remote hosts: {error}"))
}

/// 同进程内串行"读-改-写"。
pub(super) fn lock() -> MutexGuard<'static, ()> {
    static LOCK: Mutex<()> = Mutex::new(());
    LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn path(user_root: &Path) -> PathBuf {
    user_root.join(DIR).join(HOSTS_FILE)
}

pub fn read(user_root: &Path) -> Result<Vec<RemoteHostGrant>, SecurityError> {
    let bytes = match std::fs::read(path(user_root)) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(io_error(error)),
    };
    let mut hosts = serde_json::from_slice::<HostsFile>(&bytes)
        .map_err(io_error)?
        .hosts;
    hosts.sort_by(|a, b| a.profile_id.cmp(&b.profile_id));
    Ok(hosts)
}

fn write(user_root: &Path, hosts: &[RemoteHostGrant]) -> Result<(), SecurityError> {
    crate::storage::json_store::write_json_pretty(
        &path(user_root),
        &HostsFile {
            version: HOSTS_FILE_VERSION,
            hosts: hosts.to_vec(),
        },
    )
    .map_err(io_error)
}

fn normalize(names: &[String]) -> Result<Vec<String>, SecurityError> {
    let mut out: Vec<String> = names.to_vec();
    out.sort();
    out.dedup();
    if out.len() > MAX_ENTRIES {
        return Err(SecurityError::Validation(format!(
            "SECRET_ENV_BATCH: 白名单最多 {MAX_ENTRIES} 个变量"
        )));
    }
    for name in &out {
        super::check_remote_name(name)?;
    }
    Ok(out)
}

/// 当前 profile 仍指向授权时的主机才返回记录。
pub fn find(
    user_root: &Path,
    profile_id: &str,
    target: &str,
) -> Result<Option<RemoteHostGrant>, SecurityError> {
    Ok(read(user_root)?
        .into_iter()
        .find(|host| host.profile_id == profile_id && host.target == target))
}

/// 用户在授权卡上确认：记录授权，并把 `names` 并入白名单。
pub fn grant(
    user_root: &Path,
    profile_id: &str,
    target: &str,
    names: &[String],
) -> Result<RemoteHostGrant, SecurityError> {
    let names = normalize(names)?;
    let _lock = lock();
    let mut hosts = read(user_root)?;
    let now = chrono::Utc::now().timestamp_millis();
    let index = match hosts.iter().position(|host| host.profile_id == profile_id) {
        Some(index) => {
            let host = &mut hosts[index];
            if host.target != target {
                // profile 改指向了别的机器：旧白名单作废，从这次确认重新开始。
                host.target = target.to_owned();
                host.granted_at_ms = now;
                host.allowed.clear();
            }
            index
        }
        None => {
            if hosts.len() >= MAX_HOSTS {
                return Err(SecurityError::Validation(format!(
                    "SECRET_ENV_TOO_MANY: 最多授权 {MAX_HOSTS} 台主机；先在设置页撤销不用的主机"
                )));
            }
            hosts.push(RemoteHostGrant {
                profile_id: profile_id.to_owned(),
                target: target.to_owned(),
                granted_at_ms: now,
                updated_at_ms: now,
                allowed: Vec::new(),
            });
            hosts.len() - 1
        }
    };
    let host = &mut hosts[index];
    let mut allowed = host.allowed.clone();
    allowed.extend(names);
    host.allowed = normalize(&allowed)?;
    host.updated_at_ms = now;
    let saved = host.clone();
    write(user_root, &hosts)?;
    tracing::info!(profile_id, allowed = ?saved.allowed, "secret env remote host granted");
    Ok(saved)
}

/// 设置页改白名单（整体替换）；主机必须已授权过。
pub fn set_allowed(
    user_root: &Path,
    profile_id: &str,
    names: &[String],
) -> Result<RemoteHostGrant, SecurityError> {
    let names = normalize(names)?;
    let _lock = lock();
    let mut hosts = read(user_root)?;
    let host = hosts
        .iter_mut()
        .find(|host| host.profile_id == profile_id)
        .ok_or_else(|| {
            SecurityError::Validation(format!(
                "{}: 主机 {profile_id} 还没有授权，先在对话里确认一次",
                super::constants::HOST_NOT_GRANTED
            ))
        })?;
    host.allowed = names;
    host.updated_at_ms = chrono::Utc::now().timestamp_millis();
    let saved = host.clone();
    write(user_root, &hosts)?;
    tracing::info!(profile_id, allowed = ?saved.allowed, "secret env remote allowlist updated");
    Ok(saved)
}

/// 撤销主机授权（连同白名单）；返回是否真的删除了记录。
pub fn revoke(user_root: &Path, profile_id: &str) -> Result<bool, SecurityError> {
    let _lock = lock();
    let mut hosts = read(user_root)?;
    let before = hosts.len();
    hosts.retain(|host| host.profile_id != profile_id);
    let removed = hosts.len() != before;
    if removed {
        write(user_root, &hosts)?;
        tracing::info!(profile_id, "secret env remote host revoked");
    }
    Ok(removed)
}
