//! 登记 SSH 远程项目的主体（调用方已持作用域写守卫）。
//!
//! 流程：校验 profile → SFTP 确认远端目录存在 → 复用 / 写入远端 `.sd` 标记（uuid 逻辑与本地一致）→
//! workspace 行落库（kind=ssh）→ 设为当前项目 →（`before_sync`：图形版登记窗口）→ 同步 fs_guard
//! 远程白名单。

use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::workspace_sync::sync_runtime;
use crate::remote::{sftp, RemoteError};
use crate::state::AppState;
use crate::storage::db::constants::{SD_MARKER_VERSION, WORKSPACE_MARKER_FILE};
use crate::storage::workspace_marker::SdMarker;
use crate::storage::workspace_ops::{register_remote_workspace, set_active_uuid};
use russh_sftp::client::SftpSession;

use super::{list_changed, row_to_info, ws_err, WorkspaceInfo};

/// 远端目录里已有的 `.sd` uuid；缺失 / 损坏时生成新 uuid 并经 SFTP 写回。
async fn marker_uuid(session: &SftpSession, remote_path: &str) -> CommandResult<String> {
    let marker_path = sftp::join_remote(remote_path, WORKSPACE_MARKER_FILE);
    let existing = match sftp::exists(session, &marker_path).await {
        Ok(true) => sftp::read_bytes(session, &marker_path)
            .await
            .ok()
            .and_then(|bytes| serde_json::from_slice::<SdMarker>(&bytes).ok())
            .filter(|m| m.version == SD_MARKER_VERSION && !m.uuid.is_empty())
            .map(|m| m.uuid),
        _ => None,
    };
    if let Some(uuid) = existing {
        return Ok(uuid);
    }
    let uuid = uuid::Uuid::new_v4().to_string();
    let marker = SdMarker {
        uuid: uuid.clone(),
        version: SD_MARKER_VERSION,
    };
    let json =
        serde_json::to_vec_pretty(&marker).map_err(|e| ws_err("register_remote.marker", e))?;
    sftp::write_bytes(session, &marker_path, &json)
        .await
        .map_err(RemoteError::into_serializable)?;
    Ok(uuid)
}

/// 注册 SSH 远程项目并设为激活工作区；`before_sync` 在同步运行时之前拿到项目 uuid。
/// 落库后广播 `workspace_order_changed`。
pub(crate) async fn register(
    state: &AppState,
    profile_id: &str,
    remote_path: &str,
    name: Option<String>,
    before_sync: impl FnOnce(&str),
) -> CommandResult<WorkspaceInfo> {
    // profile 必须存在（错误码 SSH_PROFILE_NOT_FOUND）。
    crate::remote::profile::get_profile(&state.user_root(), profile_id)
        .map_err(RemoteError::into_serializable)?;
    let session = state
        .remote
        .sftp(profile_id)
        .await
        .map_err(RemoteError::into_serializable)?;
    let meta = sftp::stat(&session, remote_path)
        .await
        .map_err(RemoteError::into_serializable)?;
    if meta.is_file {
        return Err(SerializableError::validation(format!(
            "register_remote.path: 不是目录: {remote_path}"
        )));
    }
    let uuid = marker_uuid(&session, remote_path).await?;
    let row = register_remote_workspace(&state.user_root(), profile_id, remote_path, name, uuid)
        .map_err(|e| ws_err("register_remote", e))?;
    list_changed("workspace_register_remote");
    set_active_uuid(&state.user_root(), Some(&row.uuid))
        .map_err(|e| ws_err("register_remote.active", e))?;
    before_sync(&row.uuid);
    sync_runtime(state)
        .await
        .map_err(|e| ws_err("register_remote.sync", e))?;
    Ok(row_to_info(&row))
}
