//! `/secure/secret-env/list` — agent 查看有哪些密钥环境变量可用（只含元数据，不含值）。
//!
//! 写入与删除没有网关路由：只能由前端卡片 / 设置页在用户确认后经 Tauri 命令完成。
//! `GH_TOKEN` / `GITLAB_TOKEN` 是代码托管账号的预置条目（`cicd::token_env`）。响应另带命名分组（Q-84），
//! `shell_execute` 的 `secret_group` 由 [`expand_groups`] 在宿主侧展开。
//! 外部任务会话（Q315，含已放开与查不清）一律拒绝（[`guard`]，`ISSUE_SECRET_ENV_DENIED`）：
//! sidecar 的 secret_env 工具 list / request / delete 都先经这里，外部正文诱导不出申请密钥的卡片。

use super::super::SecurityState;
use crate::issues::codes::ISSUE_SECRET_ENV_DENIED;
use crate::security::error::SecurityError;
use crate::security::secret_env::{SecretEnvEntry, SecretEnvGroup, SecretEnvStore};
use axum::{extract::State, Json};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Deserialize)]
pub(crate) struct SecretEnvListRequest {
    /// 判外部任务会话用的 thread（sidecar 取 `fs_scope_thread_id()`）；缺失按执行封顶的缺 thread 规则判。
    #[serde(default)]
    thread_id: Option<String>,
}

#[derive(Serialize)]
pub(crate) struct SecretEnvListResponse {
    entries: Vec<SecretEnvEntry>,
    /// 命名组（含成员变量名）；条目的 `group` / `groupId` 与之对应。
    groups: Vec<SecretEnvGroup>,
}

/// 把 `secret_group` 的组名展开进 `secret_env`（同一轮新增的去重）。外部任务会话不展开：
/// 它反正不注入任何密钥（`cicd::token_env::names_for_session`），也不该探出有哪些组。
pub(crate) async fn expand_groups(
    state: &SecurityState,
    thread_id: Option<&str>,
    names: &[String],
    groups: &[String],
) -> Result<Vec<String>, SecurityError> {
    if groups.is_empty() || super::cicd::external_session(state.user_root(), thread_id).await {
        return Ok(names.to_vec());
    }
    let scope = state.account_scope.snapshot();
    SecretEnvStore::new(&state.keyring, &scope)?.expand_groups(names, groups)
}

/// 外部任务会话不能用密钥环境变量工具；判定同 `cicd::external_session`（查不清按外部）。
pub(crate) async fn guard(
    user_root: PathBuf,
    thread_id: Option<&str>,
) -> Result<(), SecurityError> {
    if !super::cicd::external_session(user_root, thread_id).await {
        return Ok(());
    }
    tracing::info!(
        code = ISSUE_SECRET_ENV_DENIED,
        "secret_env tool denied for external issue session"
    );
    Err(SecurityError::Unauthorized(format!(
        "{ISSUE_SECRET_ENV_DENIED}: 外部任务会话不能申请、查看或使用密钥环境变量，命令也不会注入任何密钥；\
         放开的是执行能力，不交出密钥"
    )))
}

pub(crate) async fn secret_env_list(
    State(state): State<SecurityState>,
    Json(request): Json<SecretEnvListRequest>,
) -> Result<Json<SecretEnvListResponse>, SecurityError> {
    guard(state.user_root(), request.thread_id.as_deref()).await?;
    let scope = state.account_scope.snapshot();
    let store = SecretEnvStore::new(&state.keyring, &scope)?;
    let (entries, groups) = (store.list()?, store.groups()?);
    let accounts = crate::forge::store::AccountStore::keyring(
        &state.user_root(),
        scope.user_hash.clone(),
        &state.keyring.service_name,
    )
    .list()
    .unwrap_or_default();
    let entries = crate::cicd::token_env::merge_entries(entries, &accounts);
    Ok(Json(SecretEnvListResponse { entries, groups }))
}
