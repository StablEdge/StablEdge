//! `skill_enterprise_*` 域 IPC 薄边界：目录 / 同步 / 安装 / 卸载 / 更新策略 / 本地列表，
//! 以及阶段 D 的清单对账 / 登记表 / 发布。
//!
//! 全部逻辑在 `crate::enterprise_skills::{sync, inventory}`；这里只做 `EnterpriseSkillError →
//! SerializableError` 映射。

use crate::commands::error::CommandResult;
use crate::enterprise_skills::types::{
    EnterpriseSkillInstallRequest, EnterpriseSkillInventoryResult, EnterpriseSkillLocalEntry,
    EnterpriseSkillPublishRequest, EnterpriseSkillRegistration, EnterpriseSkillSetPolicyRequest,
    EnterpriseSkillSyncResult, Installation,
};
use crate::enterprise_skills::{inventory, sync};
// These commands call the enterprise backend; the drain lock is not held across network I/O.
use crate::commands::scope_guard::require_current_scope;
use crate::state::{AccountScopeToken, AppState};
#[cfg(feature = "gui")]
use tauri::State;

/// 拉全量目录、覆盖本地条目并返回联合视图。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn skill_enterprise_catalog(
    state: State<'_, AppState>,
) -> CommandResult<Vec<EnterpriseSkillLocalEntry>> {
    sync::refresh_catalog(&state).await.map_err(Into::into)
}

/// 增量同步（启动 / 定时 / `done.skill_catalog_revision` 触发）。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn skill_enterprise_sync(
    state: State<'_, AppState>,
) -> CommandResult<EnterpriseSkillSyncResult> {
    sync::sync_now(&state).await.map_err(Into::into)
}

/// 只读本地条目（不访问 UB）。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn skill_enterprise_installed(
    state: State<'_, AppState>,
) -> CommandResult<Vec<EnterpriseSkillLocalEntry>> {
    sync::list_installed(&state).await.map_err(Into::into)
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn skill_enterprise_install(
    state: State<'_, AppState>,
    request: EnterpriseSkillInstallRequest,
    scope_token: AccountScopeToken,
) -> CommandResult<Installation> {
    require_current_scope(&state, Some(&scope_token), "skill_enterprise_install")?;
    sync::install(&state, request).await.map_err(Into::into)
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn skill_enterprise_uninstall(
    state: State<'_, AppState>,
    installation_uuid: String,
    scope_token: AccountScopeToken,
) -> CommandResult<bool> {
    require_current_scope(&state, Some(&scope_token), "skill_enterprise_uninstall")?;
    sync::uninstall(&state, installation_uuid)
        .await
        .map_err(Into::into)
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn skill_enterprise_set_update_policy(
    state: State<'_, AppState>,
    request: EnterpriseSkillSetPolicyRequest,
    scope_token: AccountScopeToken,
) -> CommandResult<Installation> {
    require_current_scope(
        &state,
        Some(&scope_token),
        "skill_enterprise_set_update_policy",
    )?;
    sync::set_update_policy(&state, request)
        .await
        .map_err(Into::into)
}

// ── 阶段 D：本机非内置 Skill 清单登记与发布 ──

/// 立刻跑一轮清单对账（登记 / 版本追加 / 启用状态 / 删除），不受 15 分钟节流。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn skill_enterprise_inventory_sync(
    state: State<'_, AppState>,
) -> CommandResult<EnterpriseSkillInventoryResult> {
    Ok(inventory::reconcile(&state, inventory::Trigger::Manual).await)
}

/// 只读本机登记表（不访问 UB）：本地 Skill 列表据此渲染"已发布 / 私有"标记。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn skill_enterprise_registrations(
    state: State<'_, AppState>,
) -> CommandResult<Vec<EnterpriseSkillRegistration>> {
    inventory::list_registrations(&state)
        .await
        .map_err(Into::into)
}

/// 发布 / 收回本机 Skill（`PATCH /skills/{id}` 改 `publish_level`）；未登记的先登记。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn skill_enterprise_publish(
    state: State<'_, AppState>,
    request: EnterpriseSkillPublishRequest,
) -> CommandResult<EnterpriseSkillRegistration> {
    inventory::publish(&state, request)
        .await
        .map_err(Into::into)
}

/// 用户确认后删除企业 Skill（`DELETE /skills/{id}?cascade=true`，所有安装者一并卸载）并删本地
/// 登记行。发布面板对 `LOCAL_MISSING` 登记、卸载弹窗选"同时删除企业 Skill"时调用。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn skill_enterprise_delete(
    state: State<'_, AppState>,
    client_skill_uuid: String,
    scope_token: AccountScopeToken,
) -> CommandResult<bool> {
    require_current_scope(&state, Some(&scope_token), "skill_enterprise_delete")?;
    inventory::delete_registered(&state, &client_skill_uuid)
        .await
        .map_err(Into::into)
}

/// 只删本地登记行、保留 UB 记录（"仅本机移除，企业 Skill 保留"）。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn skill_enterprise_detach(
    state: State<'_, AppState>,
    client_skill_uuid: String,
) -> CommandResult<bool> {
    inventory::detach_registration(&state, &client_skill_uuid)
        .await
        .map_err(Into::into)
}
