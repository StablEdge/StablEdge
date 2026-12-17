//! Skill 合集 Tauri IPC 薄边界（批量提交 / 合集列表 / 整组启停 / 整组卸载，以及 Q403 的
//! 手动合集：新建 / 并入 / 改名 / 移出成员 / 解散）。手动合集的「连成员一起卸载」直接走
//! [`skill_bundle_uninstall`]，与安装合集共用同一个企业发布检查。
//!
//! 事务、回滚与 sidecar 推送全部在 `security::skill_install::SkillInstallService`；本模块只做
//! scope 校验、企业发布检查（行为 #8，需要 `AppState`）与错误映射。

use super::install::map_install_error;
use crate::commands::error::CommandResult;
// 只有团队版的企业发布检查用（Me 没有企业 Skill）。
#[cfg(not(feature = "me"))]
use crate::commands::error::SerializableError;
use crate::commands::scope_guard::{account_write_guard, require_current_scope};
#[cfg(not(feature = "me"))]
use crate::security::skill_install::SkillInstallError;
use crate::security::skill_install::{
    SkillBundleSummary, SkillInstallBatchResult, SkillInstallCommitManyRequest,
};
use crate::state::{AccountScopeToken, AppState};
use std::future::Future;
#[cfg(feature = "gui")]
use tauri::State;

/// 行为 #8：逐个查成员是否已发布为部门 / 企业 Skill（空 uuid 跳过），命中第一个就停。
/// 查询失败原样上抛；有命中时由调用方整组拒绝。抽成泛型是为了不起 `AppState` 也能测。
#[cfg_attr(feature = "me", allow(dead_code))]
pub(super) async fn first_published_member<'a, F, Fut, E>(
    uuids: &'a [String],
    mut is_published: F,
) -> Result<Option<&'a str>, E>
where
    F: FnMut(&'a str) -> Fut,
    Fut: Future<Output = Result<bool, E>>,
{
    let candidates = uuids.iter().map(String::as_str);
    for uuid in candidates.filter(|value| !value.trim().is_empty()) {
        if is_published(uuid).await? {
            return Ok(Some(uuid));
        }
    }
    Ok(None)
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn skill_install_commit_many(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    request: SkillInstallCommitManyRequest,
    scope_token: AccountScopeToken,
) -> CommandResult<SkillInstallBatchResult> {
    let scope_guard =
        account_write_guard(&state, &scope_token, "skill_install_commit_many").await?;
    let result = state
        .skill_install
        .commit_many(request)
        .await
        .map_err(map_install_error)?;
    drop(scope_guard);
    // 本机 Skill 清单对账到 UB 只属于团队版（Me 下是空操作）。
    super::team_inventory::schedule(&app);
    Ok(result)
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn skill_bundle_list(
    state: State<'_, AppState>,
) -> CommandResult<Vec<SkillBundleSummary>> {
    state
        .skill_install
        .list_bundles()
        .await
        .map_err(map_install_error)
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn skill_bundle_set_enabled(
    state: State<'_, AppState>,
    bundle_id: String,
    enabled: bool,
    scope_token: AccountScopeToken,
) -> CommandResult<SkillBundleSummary> {
    let _scope_guard =
        account_write_guard(&state, &scope_token, "skill_bundle_set_enabled").await?;
    state
        .skill_install
        .set_bundle_enabled(&bundle_id, enabled)
        .await
        .map_err(map_install_error)
}

/// 整组卸载。任一成员已发布为部门 / 企业 Skill 时整组拒绝（`SKILL_BUNDLE_ENTERPRISE_PUBLISHED`），
/// 由用户回到单个卸载逐个选择 keep / delete；企业侧状态在本命令里绝不改动。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn skill_bundle_uninstall(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    bundle_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    // 企业登记检查可能走网络，不在 drain 锁内做（与单个卸载一致）。
    require_current_scope(&state, Some(&scope_token), "skill_bundle_uninstall")?;
    // 成员已发布为部门 / 企业 Skill 时整组拒绝只属于团队版；Me 没有发布。
    #[cfg(not(feature = "me"))]
    ensure_no_published_member(&state, &bundle_id).await?;
    let scope_guard = account_write_guard(&state, &scope_token, "skill_bundle_uninstall").await?;
    state
        .skill_install
        .uninstall_bundle(&bundle_id)
        .await
        .map_err(map_install_error)?;
    drop(scope_guard);
    super::team_inventory::schedule(&app);
    Ok(())
}

#[cfg(all(feature = "gui", not(feature = "me")))]
async fn ensure_no_published_member(state: &AppState, bundle_id: &str) -> CommandResult<()> {
    use crate::enterprise_skills::inventory;

    let uuids = state
        .skill_install
        .bundle_member_uuids(bundle_id)
        .await
        .map_err(map_install_error)?;
    let app_state: &AppState = state;
    let published = first_published_member(&uuids, move |uuid| async move {
        inventory::published_registration(app_state, uuid)
            .await
            .map(|registration| registration.is_some())
    })
    .await
    .map_err(SerializableError::from)?;
    if published.is_some() {
        return Err(map_install_error(
            SkillInstallError::BundleEnterprisePublished,
        ));
    }
    Ok(())
}

/// 把已装 Skill 并成新的手动合集（`kind=manual`）。已在别的合集里的 Skill 离开原合集，
/// 原合集变空则删除。只改分组，不动 Skill 本身。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn skill_bundle_create(
    state: State<'_, AppState>,
    name: String,
    skill_uuids: Vec<String>,
    scope_token: AccountScopeToken,
) -> CommandResult<SkillBundleSummary> {
    let _scope_guard = account_write_guard(&state, &scope_token, "skill_bundle_create").await?;
    state
        .skill_install
        .create_manual_bundle(&name, &skill_uuids)
        .await
        .map_err(map_install_error)
}

/// 把 Skill 并入已有合集（手动或安装生成的都可以）；离开原合集的规则同上。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn skill_bundle_add_members(
    state: State<'_, AppState>,
    bundle_id: String,
    skill_uuids: Vec<String>,
    scope_token: AccountScopeToken,
) -> CommandResult<SkillBundleSummary> {
    let _scope_guard =
        account_write_guard(&state, &scope_token, "skill_bundle_add_members").await?;
    state
        .skill_install
        .add_bundle_members(&bundle_id, &skill_uuids)
        .await
        .map_err(map_install_error)
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn skill_bundle_rename(
    state: State<'_, AppState>,
    bundle_id: String,
    name: String,
    scope_token: AccountScopeToken,
) -> CommandResult<SkillBundleSummary> {
    let _scope_guard = account_write_guard(&state, &scope_token, "skill_bundle_rename").await?;
    state
        .skill_install
        .rename_bundle(&bundle_id, &name)
        .await
        .map_err(map_install_error)
}

/// 把成员移出合集，Skill 保留；合集因此变空时删除并返回 `null`。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn skill_bundle_remove_members(
    state: State<'_, AppState>,
    bundle_id: String,
    skill_uuids: Vec<String>,
    scope_token: AccountScopeToken,
) -> CommandResult<Option<SkillBundleSummary>> {
    let _scope_guard =
        account_write_guard(&state, &scope_token, "skill_bundle_remove_members").await?;
    state
        .skill_install
        .remove_bundle_members(&bundle_id, &skill_uuids)
        .await
        .map_err(map_install_error)
}

/// 解散手动合集：只删分组，成员 Skill 全部保留；返回原成员数。安装生成的合集返回
/// `SKILL_BUNDLE_NOT_MANUAL`。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn skill_bundle_dissolve(
    state: State<'_, AppState>,
    bundle_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<u32> {
    let _scope_guard = account_write_guard(&state, &scope_token, "skill_bundle_dissolve").await?;
    state
        .skill_install
        .dissolve_bundle(&bundle_id)
        .await
        .map_err(map_install_error)
}

#[cfg(test)]
#[path = "bundle_tests.rs"]
mod tests;
