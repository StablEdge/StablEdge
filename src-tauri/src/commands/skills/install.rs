//! 统一 Skill 安装 Tauri IPC 薄边界。
//!
//! 下载、解压、staging、token 与原子回滚全部由
//! `security::skill_install::SkillInstallService` 承担；本模块只保留强类型
//! DTO、command 入口与 `SerializableError` 映射。

#[cfg(feature = "gui")]
use crate::commands::error::CommandResult;
use crate::commands::error::SerializableError;
#[cfg(feature = "gui")]
use crate::commands::scope_guard::{account_write_guard, require_current_scope};
// 只有团队版卸载前的企业登记处理用。
#[cfg(all(feature = "gui", not(feature = "me")))]
use crate::commands::skills::types::codes;
use crate::security::skill_install::SkillInstallError;
#[cfg(feature = "gui")]
use crate::security::skill_install::{
    SkillInstallCommitRequest, SkillInstallCommitResult, SkillInstallContext,
    SkillInstallPreviewRequest, SkillInstallPreviewResult, SkillUninstallRequest,
    SkillUninstallResult,
};
#[cfg(feature = "gui")]
use crate::state::{AccountScopeToken, AppState};
#[cfg(feature = "gui")]
use tauri::State;

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub fn skill_install_context(state: State<'_, AppState>) -> CommandResult<SkillInstallContext> {
    Ok(state.skill_install.context())
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn skill_install_preview(
    state: State<'_, AppState>,
    request: SkillInstallPreviewRequest,
    scope_token: AccountScopeToken,
) -> CommandResult<SkillInstallPreviewResult> {
    // Remote sources download here; the drain lock is not held across network I/O.
    require_current_scope(&state, Some(&scope_token), "skill_install_preview")?;
    state
        .skill_install
        .preview(request)
        .await
        .map_err(map_install_error)
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn skill_install_commit(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    request: SkillInstallCommitRequest,
    scope_token: AccountScopeToken,
) -> CommandResult<SkillInstallCommitResult> {
    let scope_guard = account_write_guard(&state, &scope_token, "skill_install_commit").await?;
    let result = state
        .skill_install
        .commit(request)
        .await
        .map_err(map_install_error)?;
    drop(scope_guard);
    // 阶段 D：本机 Skill 集合变了，去抖后把非内置清单对账到 UB（团队版）。
    super::team_inventory::schedule(&app);
    Ok(result)
}

/// 卸载本机 Skill。若该 Skill 已发布为部门 / 企业 Skill，必须先由用户在
/// `enterprise_action` 里选择 `keep`（仅本机移除）或 `delete`（同时删除企业 Skill）；
/// 缺省时返回 `SKILL_UNINSTALL_REQUIRES_ENTERPRISE_ACTION`，前端据此弹二选一。
/// 这样本机原件消失永远不会再隐式变成 UB 侧的全员删除。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn skill_install_uninstall(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    request: SkillUninstallRequest,
    scope_token: AccountScopeToken,
) -> CommandResult<SkillUninstallResult> {
    // Enterprise registrations are reconciled over the network first; the drain lock is only
    // taken for the local removal below.
    require_current_scope(&state, Some(&scope_token), "skill_install_uninstall")?;
    // 已发布为部门 / 企业 Skill 的二选一只属于团队版；Me 没有发布。
    #[cfg(not(feature = "me"))]
    ensure_enterprise_action(&state, &request).await?;
    let scope_guard = account_write_guard(&state, &scope_token, "skill_install_uninstall").await?;
    let result = state
        .skill_install
        .uninstall(request)
        .await
        .map_err(map_install_error)?;
    drop(scope_guard);
    super::team_inventory::schedule(&app);
    Ok(result)
}

/// 卸载前的企业登记处理：已发布时按 `enterprise_action` 保留或删除，缺省则拒绝。
#[cfg(all(feature = "gui", not(feature = "me")))]
async fn ensure_enterprise_action(
    state: &AppState,
    request: &SkillUninstallRequest,
) -> CommandResult<()> {
    use crate::enterprise_skills::inventory;

    let client_skill_uuid = {
        let user_root = state.user_root();
        let name = request.name.clone();
        tokio::task::spawn_blocking(move || {
            crate::commands::skills::db::list_skills(&user_root)
                .ok()
                .and_then(|rows| rows.into_iter().find(|row| row.name == name))
                .map(|row| row.uuid)
        })
        .await
        .map_err(|e| SerializableError::new(codes::UNINSTALL_ENTERPRISE_FAILED, e.to_string()))?
    };
    if let Some(uuid) = client_skill_uuid.filter(|value| !value.trim().is_empty()) {
        let published = inventory::published_registration(&state, &uuid)
            .await
            .map_err(SerializableError::from)?;
        if let Some(reg) = published {
            match request.enterprise_action.as_deref().map(str::trim) {
                Some(ENTERPRISE_ACTION_DELETE) => {
                    inventory::delete_registered(&state, &uuid)
                        .await
                        .map_err(SerializableError::from)?;
                }
                Some(ENTERPRISE_ACTION_KEEP) => {
                    inventory::detach_registration(&state, &uuid)
                        .await
                        .map_err(SerializableError::from)?;
                }
                _ => {
                    return Err(SerializableError::new(
                        codes::UNINSTALL_REQUIRES_ENTERPRISE_ACTION,
                        format!(
                            "skill '{}' is published as {}; choose enterprise_action=keep|delete",
                            request.name, reg.publish_level
                        ),
                    ));
                }
            }
        }
    }
    Ok(())
}

#[cfg(not(feature = "me"))]
const ENTERPRISE_ACTION_KEEP: &str = "keep";
#[cfg(not(feature = "me"))]
const ENTERPRISE_ACTION_DELETE: &str = "delete";

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn skill_install_rescan(
    state: State<'_, AppState>,
    scope_token: AccountScopeToken,
) -> CommandResult<u32> {
    let _scope_guard = account_write_guard(&state, &scope_token, "skill_install_rescan").await?;
    state
        .skill_install
        .rescan()
        .await
        .map_err(map_install_error)
}

pub(super) fn map_install_error(error: SkillInstallError) -> SerializableError {
    if error.retryable() {
        SerializableError::retryable(error.code(), error.to_string())
    } else {
        SerializableError::new(error.code(), error.to_string())
    }
}
