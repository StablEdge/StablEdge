//! 联调组命令（薄入口）：成员增删改查，以及 local 工作区按嵌套 Git 原地转换为联调组。主体在
//! `commands::workspace_core::composite`（终端桥共用），这里只拿作用域写守卫、登记窗口。

use crate::commands::error::CommandResult;
use crate::commands::window_workspace::claim_for_window;
use crate::commands::workspace_core::composite;
use crate::commands::workspace_core::composite::{
    CompositeMemberInfo, CompositeMemberInput, ConvertMemberInput, NestedGitDetectionInfo,
};
use crate::state::{AccountScopeToken, AppState};
use tauri::{State, Window};

use super::{workspace_write_guard, WorkspaceInfo};

/// 创建多项目联调组并设为激活工作区。
///
/// 成员必须是已登记的本地或 SSH 项目；约束（成员数 ∈ [2, 8]、别名组内唯一且
/// 不含分隔符）违例时返回 `WORKSPACE_COMPOSITE_MEMBER_INVALID`。
#[tauri::command]
#[specta::specta]
pub async fn workspace_create_composite(
    state: State<'_, AppState>,
    window: Window,
    name: String,
    members: Vec<CompositeMemberInput>,
    scope_token: AccountScopeToken,
) -> CommandResult<WorkspaceInfo> {
    let _scope_guard =
        workspace_write_guard(&state, &scope_token, "workspace_create_composite").await?;
    composite::create(&state, &name, members, |uuid| {
        claim_for_window(&window, Some(uuid))
    })
    .await
}

/// 整体替换联调组成员（增删改与重排都走这一条），约束与创建时完全一致。
#[tauri::command]
#[specta::specta]
pub async fn workspace_composite_replace_members(
    state: State<'_, AppState>,
    uuid: String,
    members: Vec<CompositeMemberInput>,
    scope_token: AccountScopeToken,
) -> CommandResult<WorkspaceInfo> {
    let _scope_guard =
        workspace_write_guard(&state, &scope_token, "workspace_composite_replace_members").await?;
    composite::replace_members(&state, &uuid, members).await
}

/// 列出联调组成员（position 升序）。
#[tauri::command]
#[specta::specta]
pub async fn workspace_composite_list_members(
    state: State<'_, AppState>,
    uuid: String,
) -> CommandResult<Vec<CompositeMemberInfo>> {
    composite::list_members(&state, &uuid)
}

/// 检测 local 工作区根与直接子目录中的独立 Git 仓库。
#[tauri::command]
#[specta::specta]
pub async fn workspace_detect_nested_git(
    state: State<'_, AppState>,
    uuid: String,
) -> CommandResult<NestedGitDetectionInfo> {
    composite::detect(&state, &uuid)
}

/// 把 local 工作区原地转换为联调组（uuid 与已有对话绑定不变）。
#[tauri::command]
#[specta::specta]
pub async fn workspace_convert_to_composite(
    state: State<'_, AppState>,
    window: Window,
    uuid: String,
    members: Vec<ConvertMemberInput>,
    scope_token: AccountScopeToken,
) -> CommandResult<WorkspaceInfo> {
    let _scope_guard =
        workspace_write_guard(&state, &scope_token, "workspace_convert_to_composite").await?;
    claim_for_window(&window, Some(&uuid));
    composite::convert(&state, &uuid, members).await
}
