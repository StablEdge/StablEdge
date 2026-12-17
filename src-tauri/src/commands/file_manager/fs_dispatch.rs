//! `fs_*` 命令的本地 / SFTP 分流判定（P2）。
//!
//! 规则：仅当**激活工作区为 SSH 远程**且路径通过 fs_guard 的
//! `(profile_id, 远端项目根)` 白名单校验时才路由到 SFTP；其余一律走本地
//! 实现。命令 wire 签名不变（I4：前端调用方零改动），远程分支复用
//! `state.remote`（ConnectionManager）取会话。

use crate::commands::error::SerializableError;
use crate::remote::codes::SSH_LOCAL_ONLY_OPERATION;
use crate::remote::sftp as remote_sftp;
use crate::state::AppState;

/// 若 `path` 应走 SFTP，返回负责该路径的 profile_id；否则 `None`（走本地）。
/// 支持单 SSH 工作区和激活 composite 中的多个 SSH 成员。
pub(crate) async fn remote_profile_for(state: &AppState, path: &str) -> Option<String> {
    let guard = state.fs_guard.read().await;
    for (profile_id, root) in guard.active_remote_scopes() {
        if crate::security::fs_guard::FileSecurityGuard::validate_remote_path_in_scope(
            profile_id, root, profile_id, path,
        )
        .is_ok()
        {
            return Some(profile_id.clone());
        }
    }
    None
}

/// 取该 profile 的 SFTP 会话，错误映射为 `SerializableError`。
pub(super) async fn sftp_for(
    state: &AppState,
    profile_id: &str,
) -> Result<crate::remote::SftpGuard, SerializableError> {
    state
        .remote
        .sftp(profile_id)
        .await
        .map_err(crate::remote::RemoteError::into_serializable)
}

/// 远端列目录：撞上 russh-sftp handle 上限时丢掉缓存子系统并重试。
pub(super) async fn list_remote_dir(
    state: &AppState,
    profile_id: &str,
    path: &str,
) -> Result<Vec<remote_sftp::RemoteDirEntry>, SerializableError> {
    use crate::remote::constants::{SFTP_HANDLE_LIMIT_RETRIES, SFTP_HANDLE_LIMIT_RETRY_MS};

    let mut last_err = None;
    for attempt in 0..=SFTP_HANDLE_LIMIT_RETRIES {
        let sftp = sftp_for(state, profile_id).await?;
        match remote_sftp::list_dir(&sftp, path).await {
            Ok(entries) => return Ok(entries),
            Err(e) if remote_sftp::is_handle_limit(&e) => {
                drop(sftp);
                tracing::warn!(
                    profile_id,
                    path,
                    attempt,
                    "sftp list_dir handle limit reached; recycling subsystem"
                );
                state.remote.recycle_sftp(profile_id).await;
                tokio::time::sleep(std::time::Duration::from_millis(SFTP_HANDLE_LIMIT_RETRY_MS))
                    .await;
                last_err = Some(e);
            }
            Err(e) => return Err(e.into_serializable()),
        }
    }
    Err(last_err
        .expect("handle-limit retry always records an error")
        .into_serializable())
}

/// 仅本地可用的操作（打开资源管理器等）在远程路径上的结构化拒绝。
pub(crate) fn local_only_error(op: &'static str) -> SerializableError {
    SerializableError::new(
        SSH_LOCAL_ONLY_OPERATION,
        format!("{op}: operation is only available for local projects"),
    )
}
