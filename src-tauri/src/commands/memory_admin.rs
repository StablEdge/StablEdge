//! 设置 > 记忆与提示词：用户直接查看、新增、编辑、删除长期记忆。
//!
//! 薄入口：本体在 `memory_core`（终端桥 `memory.*` 同用一份）。这里只拿作用域写锁、标明发起方是图形版。
//! 写入不经过 agent 的审批卡片，审计来源记为设置页；更新与删除带期望修订号，
//! agent 同时改过则返回 `MEMORY_REVISION_CONFLICT`。

use crate::commands::error::{CommandResult, SerializableError};
use crate::host::context::HostContext;
use crate::memory_core::{self, MemoryCreate, MemoryUpdate, SettingsInitiator};
use crate::recall::generated_memory_contract::{MemoryKind, MemoryScope};
use crate::recall::memory_admin::{MemoryAdminEntry, MemoryListFilter, MemoryListPage};
use crate::state::{AccountScopeToken, AppState};
use tauri::State;

fn host() -> CommandResult<&'static HostContext> {
    crate::host::context().map_err(|error| {
        SerializableError::internal(memory_core::MEMORY_STORAGE_UNAVAILABLE, error)
    })
}

/// 分页列出记忆（账号级与各项目），附带当前修订号、全部标签与各范围深刻记忆用量。
#[tauri::command]
#[specta::specta]
pub async fn memory_list(filter: MemoryListFilter) -> CommandResult<MemoryListPage> {
    memory_core::list(host()?, filter).await
}

/// 新增一条记忆；`scope = project` 时必须带 `workspace_uuid`。经验记忆不填标题时自动生成。
#[tauri::command]
#[specta::specta]
#[allow(clippy::too_many_arguments)]
pub async fn memory_create(
    state: State<'_, AppState>,
    scope: MemoryScope,
    workspace_uuid: Option<String>,
    kind: MemoryKind,
    title: Option<String>,
    text: String,
    tags: Vec<String>,
    scope_token: AccountScopeToken,
) -> CommandResult<MemoryAdminEntry> {
    const OP: &str = "memory_create";
    let _scope_guard =
        crate::commands::scope_guard::account_write_guard(&state, &scope_token, OP).await?;
    let input = MemoryCreate {
        scope,
        workspace_uuid,
        kind,
        title,
        text,
        tags,
    };
    memory_core::create(host()?, input, SettingsInitiator::Desktop).await
}

/// 修改正文、标签、标题或种类（升级 / 降级）；`kind` / `title` 为空时沿用原值，修订号不符时返回冲突。
#[tauri::command]
#[specta::specta]
#[allow(clippy::too_many_arguments)]
pub async fn memory_update(
    state: State<'_, AppState>,
    id: String,
    workspace_uuid: Option<String>,
    expected_revision: i64,
    kind: Option<MemoryKind>,
    title: Option<String>,
    text: String,
    tags: Vec<String>,
    scope_token: AccountScopeToken,
) -> CommandResult<MemoryAdminEntry> {
    const OP: &str = "memory_update";
    let _scope_guard =
        crate::commands::scope_guard::account_write_guard(&state, &scope_token, OP).await?;
    let input = MemoryUpdate {
        id,
        workspace_uuid,
        expected_revision,
        kind,
        title,
        text,
        tags,
    };
    memory_core::update(host()?, input, SettingsInitiator::Desktop).await
}

/// 删除一条记忆；修订号不符时返回冲突。
#[tauri::command]
#[specta::specta]
pub async fn memory_delete(
    state: State<'_, AppState>,
    id: String,
    workspace_uuid: Option<String>,
    expected_revision: i64,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    const OP: &str = "memory_delete";
    let _scope_guard =
        crate::commands::scope_guard::account_write_guard(&state, &scope_token, OP).await?;
    memory_core::delete(
        host()?,
        id,
        workspace_uuid,
        expected_revision,
        SettingsInitiator::Desktop,
    )
    .await
}
