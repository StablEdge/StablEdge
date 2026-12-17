//! 密钥环境变量的前端命令：列表、录入 / 覆盖（可放进命名组）、删除、查看单个值、授权注入代码托管令牌。
//! 组的改名 / 移动 / 解散在 [`super::secret_env_group`]。
//!
//! 录入与删除只在这里：agent 发起的申请由对话卡片在用户确认后调用，设置页同样走这里。
//! 查看值只给设置页用：agent 网关没有对应路由，值不会进入对话或模型上下文。
//! `GH_TOKEN` / `GITLAB_TOKEN` 映射到代码托管账号（方案 §13.3，[`crate::cicd::token_env`]）：
//! 录入即校验并连接账号，删除即断开账号，值不可查看。

#[cfg(feature = "gui")]
use crate::cicd::codes as cicd_codes;
use crate::cicd::token_env;
use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::git::to_serializable;
use crate::commands::scope_guard::{account_write_guard, require_current_scope};
use crate::security::error::SecurityError;
use crate::security::secret_env::{codes, group, SecretEnvEntry, SecretEnvStore};
use crate::state::{AccountScopeToken, AppState};
use serde::Deserialize;
use specta::Type;
#[cfg(feature = "gui")]
use tauri::State;

const SECRET_ENV_FAILED: &str = "SECRET_ENV_FAILED";

/// 一个待录入的变量：（名字，值）。
pub(crate) type NamedValue = (String, String);

#[derive(Deserialize, Type)]
pub struct SecretEnvInput {
    pub name: String,
    pub value: String,
}

/// 分组错误（`SECRET_ENV_GROUP_*: ...`）提成同名错误码，其余校验错误仍是 `VALIDATION_FAILED`。
pub(crate) fn map_error(error: SecurityError) -> SerializableError {
    match error {
        SecurityError::Validation(message) => match codes::group_code(&message) {
            Some(code) => SerializableError::new(code, message),
            None => SerializableError::validation(message),
        },
        other => SerializableError::new(SECRET_ENV_FAILED, other.to_string()),
    }
}

pub(crate) fn with_store<T>(
    state: &AppState,
    run: impl FnOnce(&SecretEnvStore<'_>) -> Result<T, SecurityError>,
) -> CommandResult<T> {
    let scope = state.account_scope_snapshot();
    let store = SecretEnvStore::new(&state.keyring, &scope).map_err(map_error)?;
    run(&store).map_err(map_error)
}

pub(crate) fn list_all(state: &AppState) -> CommandResult<Vec<SecretEnvEntry>> {
    let entries = with_store(state, |store| store.list())?;
    let accounts = crate::commands::cicd_context::ctx(state)
        .accounts
        .list()
        .unwrap_or_default();
    Ok(token_env::merge_entries(entries, &accounts))
}

/// CI/CD 对话每轮上下文用：当前可用的密钥变量名（只有名字）；读取失败时为空。
pub(crate) fn available_names(state: &AppState) -> Vec<String> {
    list_all(state)
        .map(|entries| {
            entries
                .into_iter()
                .filter(|entry| entry.available)
                .map(|entry| entry.name)
                .collect()
        })
        .unwrap_or_default()
}

/// 全部密钥变量（名字 / 用途 / 分组 / 是否可用 / 来源），不含值。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub fn secret_env_list(state: State<'_, AppState>) -> CommandResult<Vec<SecretEnvEntry>> {
    list_all(&state)
}

/// 录入或覆盖 1~[`SECRET_ENV_REQUEST_MAX`](crate::security::secret_env::SECRET_ENV_REQUEST_MAX) 个变量；返回最新列表。
/// `group` 是要放进的组名（不存在就新建，大小写不敏感），放不下时整批不写（`SECRET_ENV_GROUP_FULL`）；
/// 有 `thread_id`（对话卡片）时组来源记 `request`，否则记 `settings`。代码托管令牌不入组，
/// 先联网校验再连接账号；`thread_id` 是发起录入的对话（GitLab 主机按它所绑仓库）。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn secret_env_set(
    state: State<'_, AppState>,
    items: Vec<SecretEnvInput>,
    description: String,
    group: Option<String>,
    thread_id: Option<String>,
    scope_token: AccountScopeToken,
) -> CommandResult<Vec<SecretEnvEntry>> {
    let items = items
        .into_iter()
        .map(|item| (item.name, item.value))
        .collect();
    let target = SetTarget {
        description: &description,
        group: group.as_deref(),
        thread_id: thread_id.as_deref(),
    };
    store_values(&state, items, target, &scope_token).await?;
    list_all(&state)
}

/// 录入写到哪里：用途、组名、发起录入的对话。
pub(crate) struct SetTarget<'a> {
    pub description: &'a str,
    pub group: Option<&'a str>,
    pub thread_id: Option<&'a str>,
}

/// `secret_env_set` 的写入部分；桌面卡片和手机卡片（`mobile::secret_input_exec`）都走这里。
pub(crate) async fn store_values(
    state: &AppState,
    items: Vec<NamedValue>,
    target: SetTarget<'_>,
    scope_token: &AccountScopeToken,
) -> CommandResult<()> {
    const OP: &str = "secret_env_set";
    let (tokens, rest): (Vec<NamedValue>, Vec<NamedValue>) = items
        .into_iter()
        .partition(|(name, _)| token_env::token_env(name).is_some());
    if !tokens.is_empty() {
        // 校验令牌要联网，不能持有账号写锁跨网络 IO；只先拒绝过期作用域（同 `forge_account_add`）。
        require_current_scope(state, Some(scope_token), OP)?;
        let ctx = crate::commands::cicd_context::ctx(state);
        for (name, value) in &tokens {
            token_env::connect(&ctx, name, value, target.thread_id)
                .await
                .map_err(to_serializable)?;
        }
    }
    if !rest.is_empty() {
        let _scope_guard = account_write_guard(state, scope_token, OP).await?;
        let source = if target.thread_id.is_some() {
            group::GROUP_SOURCE_REQUEST
        } else {
            group::GROUP_SOURCE_SETTINGS
        };
        let group = target.group.filter(|name| !name.trim().is_empty());
        with_store(state, |store| {
            store.set_in_group(&rest, target.description, group, source)
        })?;
    }
    Ok(())
}

/// 删除变量（值与元数据）；代码托管令牌即断开对应账号。返回实际删除的个数。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn secret_env_delete(
    state: State<'_, AppState>,
    names: Vec<String>,
    thread_id: Option<String>,
    scope_token: AccountScopeToken,
) -> CommandResult<u32> {
    delete_values(&state, &names, thread_id.as_deref(), &scope_token).await
}

/// `secret_env_delete` 的实际删除；桌面与手机卡片共用。
pub(crate) async fn delete_values(
    state: &AppState,
    names: &[String],
    thread_id: Option<&str>,
    scope_token: &AccountScopeToken,
) -> CommandResult<u32> {
    const OP: &str = "secret_env_delete";
    let _scope_guard = account_write_guard(state, scope_token, OP).await?;
    let (tokens, rest) = token_env::split(names);
    let mut count = 0;
    if !tokens.is_empty() {
        let ctx = crate::commands::cicd_context::ctx(state);
        for name in &tokens {
            count += token_env::disconnect(&ctx, name, thread_id)
                .await
                .map_err(to_serializable)?;
        }
        // 旧版可能手动录入过同名变量，一并清掉（不计数）。
        with_store(state, |store| store.delete(&tokens))?;
    }
    if !rest.is_empty() {
        count += with_store(state, |store| store.delete(&rest))?;
    }
    Ok(count as u32)
}

/// 设置页查看单个变量的当前值（用户主动点击后调用）；代码托管令牌不可查看。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn secret_env_reveal(
    state: State<'_, AppState>,
    name: String,
    scope_token: AccountScopeToken,
) -> CommandResult<String> {
    const OP: &str = "secret_env_reveal";
    let _scope_guard = account_write_guard(&state, &scope_token, OP).await?;
    if token_env::token_env(&name).is_some() {
        return Err(SerializableError::new(
            cicd_codes::TOKEN_ENV_READONLY,
            format!("`{name}` 是代码托管账号的令牌，不能查看"),
        ));
    }
    with_store(&state, |store| store.reveal(&name))
}

/// 用户在对话卡片上确认后，允许该对话的终端命令注入代码托管令牌（每条对话确认一次）。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn secret_env_token_grant(
    state: State<'_, AppState>,
    thread_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    grant_token(&state, &thread_id, &scope_token).await
}

/// `secret_env_token_grant` 的授权记录；桌面与手机卡片共用。
pub(crate) async fn grant_token(
    state: &AppState,
    thread_id: &str,
    scope_token: &AccountScopeToken,
) -> CommandResult<()> {
    const OP: &str = "secret_env_token_grant";
    let _scope_guard = account_write_guard(state, scope_token, OP).await?;
    token_env::grant(&crate::commands::cicd_context::ctx(state), thread_id).map_err(to_serializable)
}
