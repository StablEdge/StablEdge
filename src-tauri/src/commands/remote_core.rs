//! SSH 主机（`ssh_*`）的主体（不挂 gui）：图形版命令 `commands::remote`（薄入口）与终端桥
//! `remote.*` 共用，业务再往下在 `crate::remote`。
//!
//! - [`list`] / [`save`] / [`delete`]：连接配置 CRUD（凭据只进 OS keyring，宿主永不回传）；写操作的
//!   调用方先持作用域读锁并核作用域；
//! - [`test`] / [`test_draft`]：单次建连测试；首次连接返回 `unknown_host` + 指纹供确认，指纹变更返回
//!   `host_key_mismatch` 阻断；
//! - [`trust`]：用户确认指纹后写入 `ssh_known_host`（TOFU）；
//! - [`list_dir`]：远端目录浏览（新建远程项目时选路径；用户驱动、非 agent 通道，不经 fs_guard 远程白名单）。

use crate::commands::error::{CommandResult, SerializableError};
use crate::remote::connection::establish;
use crate::remote::profile::{
    delete_profile, get_profile, list_profiles, load_secret, save_profile, to_info, SshProfileInfo,
    SshProfileRecord, SshProfileSaveRequest, AUTH_METHOD_KEY, AUTH_METHOD_PASSWORD,
};
use crate::remote::{codes, known_hosts, sftp, RemoteError};
use crate::state::AppState;
use serde::Serialize;

/// 草稿测试用的占位 id（不落库）。
const DRAFT_PROFILE_ID: &str = "draft";

/// `ssh_test_connection` 的返回形状。
///
/// `status`：`ok` / `unknown_host` / `host_key_mismatch`。后两者携带
/// `fingerprint` + `key_type` 供前端渲染指纹确认 / 变更告警；认证失败等
/// 其它失败走 `Err(SerializableError)`（code = `SSH_AUTH_FAILED` 等）。
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct SshTestConnectionResult {
    pub status: String,
    pub fingerprint: Option<String>,
    pub key_type: Option<String>,
    pub message: Option<String>,
}

/// `ssh_list_remote_dir` 返回的目录项（与本地 `DirEntry` wire 形状对齐）。
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct RemoteDirEntryInfo {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
}

pub mod status {
    pub const OK: &str = "ok";
    pub const UNKNOWN_HOST: &str = "unknown_host";
    pub const HOST_KEY_MISMATCH: &str = "host_key_mismatch";
}

pub(crate) fn list(state: &AppState) -> CommandResult<Vec<SshProfileInfo>> {
    let scope = state.account_scope_snapshot();
    let records = list_profiles(&state.user_root()).map_err(RemoteError::into_serializable)?;
    Ok(records
        .iter()
        .map(|record| to_info(&state.keyring, &scope, record))
        .collect())
}

/// 新建或更新一台主机；`secret` 有值时覆盖 keyring 里的凭据，没值时保留原凭据。
pub(crate) async fn save(
    state: &AppState,
    request: SshProfileSaveRequest,
) -> CommandResult<SshProfileInfo> {
    let scope = state.account_scope_snapshot();
    let record = save_profile(&state.user_root(), &state.keyring, &scope, request)
        .map_err(RemoteError::into_serializable)?;
    // 连接参数可能已变化：作废旧会话，下次访问用新配置重连。
    state.remote.invalidate(&record.id).await;
    Ok(to_info(&state.keyring, &scope, &record))
}

pub(crate) async fn delete(state: &AppState, id: &str) -> CommandResult<()> {
    state.remote.invalidate(id).await;
    let scope = state.account_scope_snapshot();
    let user_root = state.user_root();
    delete_profile(&user_root, &state.keyring, &scope, id)
        .map_err(RemoteError::into_serializable)?;
    // 主机删了，它的密钥远端授权（连同白名单）也一并撤销，免得留下孤儿记录。
    // 主机已经删掉，撤销失败只记日志，不把删除报成失败。
    if let Err(error) = crate::security::secret_env::remote::hosts::revoke(&user_root, id) {
        tracing::warn!(
            profile_id = %id,
            %error,
            "revoke secret env grant after ssh profile delete failed"
        );
    }
    Ok(())
}

/// 已保存的主机：取出 keyring 凭据后建连测试。
pub(crate) async fn test(
    state: &AppState,
    profile_id: &str,
) -> CommandResult<SshTestConnectionResult> {
    let record = profile(state, profile_id)?;
    let scope = state.account_scope_snapshot();
    let secret =
        load_secret(&state.keyring, &scope, &record).map_err(RemoteError::into_serializable)?;
    test_record(state, &record, secret.as_deref()).await
}

/// 已保存主机的配置（不含凭据）。
pub(crate) fn profile(state: &AppState, profile_id: &str) -> CommandResult<SshProfileRecord> {
    get_profile(&state.user_root(), profile_id).map_err(RemoteError::into_serializable)
}

/// 草稿（表单还没保存）转成临时记录；校验同保存前的表单校验。
pub(crate) fn draft_record(request: SshProfileSaveRequest) -> CommandResult<SshProfileRecord> {
    if request.auth_method != AUTH_METHOD_PASSWORD && request.auth_method != AUTH_METHOD_KEY {
        return Err(RemoteError::new(
            codes::SSH_PROFILE_OP_FAILED,
            format!("unknown auth_method: {}", request.auth_method),
        )
        .into_serializable());
    }
    if request.host.trim().is_empty() || request.username.trim().is_empty() || request.port == 0 {
        return Err(RemoteError::new(
            codes::SSH_PROFILE_OP_FAILED,
            "host, port and username are required",
        )
        .into_serializable());
    }
    Ok(SshProfileRecord {
        id: DRAFT_PROFILE_ID.to_string(),
        name: request.name,
        host: request.host,
        port: request.port,
        username: request.username,
        auth_method: request.auth_method,
        private_key_path: request.private_key_path,
        created_at: String::new(),
        updated_at: String::new(),
    })
}

/// 使用尚未保存的表单参数实际建连；不会写 user.db 或系统凭据管理器。
pub(crate) async fn test_draft(
    state: &AppState,
    request: SshProfileSaveRequest,
) -> CommandResult<SshTestConnectionResult> {
    let secret = request.secret.clone();
    let record = draft_record(request)?;
    test_record(state, &record, secret.as_deref()).await
}

async fn test_record(
    state: &AppState,
    record: &SshProfileRecord,
    secret: Option<&str>,
) -> CommandResult<SshTestConnectionResult> {
    match establish(&state.user_root(), record, secret).await {
        Ok(handle) => {
            drop(handle);
            Ok(SshTestConnectionResult {
                status: status::OK.to_string(),
                fingerprint: None,
                key_type: None,
                message: None,
            })
        }
        // 指纹相关失败以 Ok + status 返回：这是"需要用户决策"的正常分支，
        // 不是错误态；前端据此弹指纹确认（unknown）或阻断告警（mismatch）。
        Err(e) if e.code == codes::SSH_HOST_KEY_UNKNOWN => Ok(SshTestConnectionResult {
            status: status::UNKNOWN_HOST.to_string(),
            fingerprint: e.fingerprint,
            key_type: e.key_type,
            message: Some(e.message),
        }),
        Err(e) if e.code == codes::SSH_HOST_KEY_MISMATCH => Ok(SshTestConnectionResult {
            status: status::HOST_KEY_MISMATCH.to_string(),
            fingerprint: e.fingerprint,
            key_type: e.key_type,
            message: Some(e.message),
        }),
        Err(e) => Err(e.into_serializable()),
    }
}

pub(crate) fn trust(
    state: &AppState,
    host: &str,
    port: u16,
    fingerprint: &str,
    key_type: &str,
) -> CommandResult<()> {
    if fingerprint.is_empty() {
        return Err(SerializableError::validation(
            "fingerprint must not be empty",
        ));
    }
    known_hosts::trust(&state.user_root(), host, port, fingerprint, key_type)
        .map_err(RemoteError::into_serializable)
}

pub(crate) async fn list_dir(
    state: &AppState,
    profile_id: &str,
    path: &str,
) -> CommandResult<Vec<RemoteDirEntryInfo>> {
    let session = state
        .remote
        .sftp(profile_id)
        .await
        .map_err(RemoteError::into_serializable)?;
    let entries = sftp::list_dir(&session, path)
        .await
        .map_err(RemoteError::into_serializable)?;
    Ok(entries
        .into_iter()
        .map(|e| RemoteDirEntryInfo {
            name: e.name,
            path: e.path,
            is_dir: e.is_dir,
        })
        .collect())
}
