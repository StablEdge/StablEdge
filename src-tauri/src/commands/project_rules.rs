//! 设置 > 记忆与提示词 > 项目规则：列出、查看、直接编辑项目的 `AGENTS.md` /
//! `AGENTS.override.md`（本地与 SSH 项目）。只能由前端调用；agent 仍须走规则提案。
//!
//! 薄入口：本体在 `rules_core`（终端桥 `project_rules.*` 同用一份），这里只拿作用域写锁。

use crate::commands::error::{CommandResult, SerializableError};
use crate::host::context::HostContext;
use crate::memory_core::SettingsInitiator;
use crate::rules_core::{self, RuleWrite};
use crate::security::rule_admin::{RuleFileContent, RuleFileList, ERROR_UNAVAILABLE};
use crate::state::{AccountScopeToken, AppState};
use tauri::State;

fn host() -> CommandResult<&'static HostContext> {
    crate::host::context().map_err(|error| SerializableError::internal(ERROR_UNAVAILABLE, error))
}

/// 项目内全部规则文件（每层目录的 override / AGENTS.md / 旧名），附生效标记与内容哈希。
#[tauri::command]
#[specta::specta]
pub async fn project_rules_list(workspace_uuid: String) -> CommandResult<RuleFileList> {
    rules_core::list(host()?, workspace_uuid).await
}

/// 读取一个规则文件；不存在时 `exists = false`（用于新建）。
#[tauri::command]
#[specta::specta]
pub async fn project_rules_read(
    workspace_uuid: String,
    member_id: String,
    relative_path: String,
) -> CommandResult<RuleFileContent> {
    rules_core::read(host()?, workspace_uuid, &member_id, &relative_path).await
}

/// 保存规则文件。`expected_hash` 为读取时的内容哈希；新建传 `null`。
/// 文件在打开后被改动过则返回 `PROJECT_RULES_CONFLICT`。
#[tauri::command]
#[specta::specta]
pub async fn project_rules_write(
    state: State<'_, AppState>,
    workspace_uuid: String,
    member_id: String,
    relative_path: String,
    content: String,
    expected_hash: Option<String>,
    scope_token: AccountScopeToken,
) -> CommandResult<RuleFileContent> {
    const OP: &str = "project_rules_write";
    let _scope_guard =
        crate::commands::scope_guard::account_write_guard(&state, &scope_token, OP).await?;
    let input = RuleWrite {
        workspace_uuid,
        member_id: &member_id,
        relative_path: &relative_path,
        content: &content,
        expected_hash: expected_hash.as_deref(),
    };
    rules_core::write(host()?, input, SettingsInitiator::Desktop).await
}
