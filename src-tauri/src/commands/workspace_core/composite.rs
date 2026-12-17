//! 联调组主体：成员增删改查，以及 local 工作区按嵌套 Git 原地转换为联调组（调用方已持作用域写守卫；
//! 图形版另把窗口登记到新项目上，终端桥没有窗口，不登记）。

use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::workspace_sync::sync_runtime;
use crate::state::AppState;
use crate::storage::db::{open_user_db, workspace_get};
use crate::storage::workspace_composite::{
    composite_members, create_composite, replace_composite_members, CompositeMemberSpec,
};
use crate::storage::workspace_convert::{detect_nested_git, ConvertMemberSpec};
use crate::storage::workspace_ops::set_active_uuid;

use super::{codes, list_changed, row_to_info, ws_err, WorkspaceInfo};

/// 创建联调组时的成员声明（前端向导 → 宿主）。
#[derive(Debug, Clone, Deserialize, specta::Type)]
pub struct CompositeMemberInput {
    /// 已登记成员项目的 uuid。
    pub workspace_uuid: String,
    /// 成员名（跨根别名左部）；缺省取成员项目登记名。
    pub name: Option<String>,
    /// 职责描述（进 Agent scope hint）。
    pub role_description: String,
}

/// 联调组成员信息（宿主 → 前端）。
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct CompositeMemberInfo {
    pub workspace_uuid: String,
    pub name: String,
    pub path: String,
    pub kind: String,
    pub ssh_profile_id: Option<String>,
    pub role_description: String,
}

/// 嵌套 Git 仓库候选（转换向导预填）。
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct NestedGitCandidateInfo {
    pub path: String,
    pub name: String,
    pub is_workspace_root: bool,
    pub already_registered: bool,
    pub workspace_uuid: Option<String>,
}

/// 本地工作区嵌套 Git 检测结果。
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct NestedGitDetectionInfo {
    pub workspace_uuid: String,
    pub workspace_path: String,
    pub workspace_name: String,
    pub parent_is_git_repo: bool,
    pub candidates: Vec<NestedGitCandidateInfo>,
    pub can_convert: bool,
    pub reason: Option<String>,
}

/// 转换为联调组时的成员声明（按路径登记尚未加入侧栏的子仓）。
#[derive(Debug, Clone, Deserialize, specta::Type)]
pub struct ConvertMemberInput {
    pub path: String,
    pub name: Option<String>,
    pub role_description: String,
}

fn member_invalid(reason: String) -> SerializableError {
    SerializableError::new(codes::WORKSPACE_COMPOSITE_MEMBER_INVALID, reason)
}

fn specs(members: Vec<CompositeMemberInput>) -> Vec<CompositeMemberSpec> {
    members
        .into_iter()
        .map(|m| CompositeMemberSpec {
            workspace_uuid: m.workspace_uuid,
            name: m.name,
            role_description: m.role_description,
        })
        .collect()
}

/// 创建多项目联调组并设为激活工作区；落库后广播 `workspace_order_changed`。
///
/// 成员必须是已登记的本地或 SSH 项目；约束（成员数 ∈ [2, 8]、别名组内唯一且
/// 不含分隔符）违例时返回 `WORKSPACE_COMPOSITE_MEMBER_INVALID`。`before_sync` 在同步运行时之前拿到新项目
/// uuid（图形版在这里把窗口登记到新项目上，窗口作用域要跟着同步）。
pub(crate) async fn create(
    state: &AppState,
    name: &str,
    members: Vec<CompositeMemberInput>,
    before_sync: impl FnOnce(&str),
) -> CommandResult<WorkspaceInfo> {
    let row = create_composite(&state.user_root(), name, specs(members)).map_err(member_invalid)?;
    list_changed("workspace_create_composite");
    set_active_uuid(&state.user_root(), Some(&row.uuid))
        .map_err(|e| ws_err("create_composite.active", e))?;
    before_sync(&row.uuid);
    sync_runtime(state)
        .await
        .map_err(|e| ws_err("create_composite.sync", e))?;
    Ok(row_to_info(&row))
}

/// 整体替换联调组成员（增删改与重排都走这一条）；落库后广播 `workspace_order_changed`。
///
/// 约束与创建时完全一致，违例返回 `WORKSPACE_COMPOSITE_MEMBER_INVALID`。成功后同步运行时，
/// 让 `fs_guard` 的跨根白名单与 sidecar 的 scope 立刻跟上新成员，否则 Agent 还会按旧清单
/// 放行路径。传入的清单即最终顺序，`position` 与组 `path` 一并重排。
pub(crate) async fn replace_members(
    state: &AppState,
    uuid: &str,
    members: Vec<CompositeMemberInput>,
) -> CommandResult<WorkspaceInfo> {
    let row = replace_composite_members(&state.user_root(), uuid, specs(members))
        .map_err(member_invalid)?;
    list_changed("workspace_composite_replace_members");
    sync_runtime(state)
        .await
        .map_err(|e| ws_err("replace_composite_members.sync", e))?;
    Ok(row_to_info(&row))
}

/// 列出联调组成员（position 升序）。
pub(crate) fn list_members(
    state: &AppState,
    uuid: &str,
) -> CommandResult<Vec<CompositeMemberInfo>> {
    let members =
        composite_members(&state.user_root(), uuid).map_err(|e| ws_err("composite_members", e))?;
    let conn = open_user_db(&state.user_root()).map_err(|e| ws_err("open user.db", e))?;
    members
        .into_iter()
        .map(|m| {
            let workspace = workspace_get(&conn, &m.member_uuid)
                .map_err(|e| ws_err("lookup composite member", e))?
                .ok_or_else(|| {
                    ws_err(
                        "lookup composite member",
                        format!("workspace missing: {}", m.member_uuid),
                    )
                })?;
            Ok(CompositeMemberInfo {
                workspace_uuid: m.member_uuid,
                name: m.member_name,
                path: m.member_path.to_string_lossy().to_string(),
                kind: workspace.kind,
                ssh_profile_id: workspace.ssh_profile_id,
                role_description: m.role_description,
            })
        })
        .collect()
}

/// 检测 local 工作区根与直接子目录中的独立 Git 仓库。
pub(crate) fn detect(state: &AppState, uuid: &str) -> CommandResult<NestedGitDetectionInfo> {
    let detection = detect_nested_git(&state.user_root(), uuid)
        .map_err(|e| SerializableError::new(codes::WORKSPACE_CONVERT_NOT_ELIGIBLE, e))?;
    Ok(NestedGitDetectionInfo {
        workspace_uuid: detection.workspace_uuid,
        workspace_path: detection.workspace_path.to_string_lossy().to_string(),
        workspace_name: detection.workspace_name,
        parent_is_git_repo: detection.parent_is_git_repo,
        candidates: detection
            .candidates
            .into_iter()
            .map(|candidate| NestedGitCandidateInfo {
                path: candidate.path.to_string_lossy().to_string(),
                name: candidate.name,
                is_workspace_root: candidate.is_workspace_root,
                already_registered: candidate.already_registered,
                workspace_uuid: candidate.workspace_uuid,
            })
            .collect(),
        can_convert: detection.can_convert,
        reason: detection.reason,
    })
}

/// 把 local 工作区原地转换为联调组（uuid 与已有对话绑定不变），设为当前项目并同步运行时。
pub(crate) async fn convert(
    state: &AppState,
    uuid: &str,
    members: Vec<ConvertMemberInput>,
) -> CommandResult<WorkspaceInfo> {
    let specs = members
        .into_iter()
        .map(|member| ConvertMemberSpec {
            path: PathBuf::from(member.path),
            name: member.name,
            role_description: member.role_description,
        })
        .collect();
    let row = crate::commands::workspace_host::convert_in_scope(state, uuid, specs).await?;
    Ok(row_to_info(&row))
}
