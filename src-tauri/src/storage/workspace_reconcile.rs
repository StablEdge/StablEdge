//! Workspace/thread integrity reporting and explicit reconciliation.
//!
//! `thread.workspace_uuid` is authoritative. `workspace_thread` is rebuilt as a
//! derived index inside the same transaction as every rebind.
//!
//! 0.4.7 起同一套计划 / 确认也承载「项目重定位」（`relocate_uuid` 有值）：dry-run 见
//! `relocate`，Move 的库内改写见 `relocate_db`，提交后的文件型记录见 `relocate_files`。

use super::db::open_user_db;
use super::workspace_marker::{read_marker, write_marker};
use serde::{Deserialize, Serialize};
use specta::Type;
use std::path::{Path, PathBuf};
use uuid::Uuid;

mod apply;
mod dry_run;
mod integrity;
mod relocate;
mod relocate_db;
mod relocate_files;

use apply::apply_transaction;
pub use dry_run::workspace_reconcile_dry_run;
pub use integrity::workspace_integrity_report;
pub use relocate::{workspace_relocate_dry_run, ReconcileError};
pub use relocate_files::{resume_pending_relocations, workspace_reconcile_apply_full};

#[derive(Debug, Clone, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OrphanThreadInfo {
    pub id: String,
    pub title: String,
    pub workspace_uuid: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceIntegrityReport {
    pub orphan_threads: Vec<OrphanThreadInfo>,
    pub workspace_thread_mismatch_count: u64,
    pub dangling_output_count: u64,
    pub dangling_member_count: u64,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, Type, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum WorkspaceReconcileAction {
    IdempotentRefresh,
    Register,
    Move,
    Rebind,
    Conflict,
}

/// 目录里 `.sd` 相对计划目标项目的状态（0.4.7 接口-A §2.1）。
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, Type, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum WorkspaceMarkerStatus {
    Match,
    #[default]
    Missing,
    Invalid,
    Other,
}

/// 计划要落到的已有项目（确认框读它，不依赖前端的最近列表）。
#[derive(Debug, Clone, Serialize, Deserialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceReconcileTarget {
    pub uuid: String,
    pub name: String,
    pub kind: String,
    /// 库里记的原路径。
    pub path: String,
    /// 原路径现在还在不在（仅本地项目有意义，其余恒为 false）。
    pub path_exists: bool,
    pub archived_at: Option<String>,
    /// 该项目名下的对话数（含已归档对话）。
    pub thread_count: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceReconcilePlan {
    pub action: WorkspaceReconcileAction,
    pub canonical_path: String,
    pub requested_name: Option<String>,
    pub existing_names: Vec<String>,
    pub marker_uuid: Option<String>,
    pub proposed_uuid: String,
    pub source_uuid: Option<String>,
    pub bound_thread_count: u64,
    pub orphan_thread_count: u64,
    pub requires_confirmation: bool,
    pub conflict_uuids: Vec<String>,
    /// 重定位模式下 = 期望的项目 uuid；新建入口恒为 `None`。
    #[serde(default)]
    pub relocate_uuid: Option<String>,
    #[serde(default)]
    pub marker_status: WorkspaceMarkerStatus,
    #[serde(default)]
    pub target: Option<WorkspaceReconcileTarget>,
}

#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceReconcileApplyRequest {
    pub plan: WorkspaceReconcilePlan,
    pub confirmed: bool,
    /// 目标项目已归档时在同一事务里清掉 `archived_at`（缺省 false）。
    #[serde(default)]
    pub restore_archived: bool,
}

/// Move 改写了多少条记录（库内四项 + 提交后的文件型三项）。
#[derive(Debug, Clone, Default, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceRelocateRewritten {
    pub members: u64,
    pub composite_roots: u64,
    pub outputs: u64,
    pub terminal_history: u64,
    pub cicd_bindings: u64,
    pub worktrees: u64,
    pub edit_cache: u64,
}

#[derive(Debug, Clone, Default, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceRelocateSummary {
    pub old_path: String,
    pub new_path: String,
    pub rewritten: WorkspaceRelocateRewritten,
    /// 提交后文件型记录没改成的条目（不回滚 DB，pending 键保留待重跑）。
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceReconcileApplyResult {
    pub workspace_uuid: String,
    pub rebound_thread_ids: Vec<String>,
    pub updated_output_count: u64,
    pub thread_count_before: u64,
    pub thread_count_after: u64,
    /// 只有 action=move 且真的换了根时有值。
    pub relocated: Option<WorkspaceRelocateSummary>,
}

/// 库内落地结果：`archive_restored` = `restore_archived` 真的清掉了归档（命令层据此广播）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReconcileApplied {
    pub result: WorkspaceReconcileApplyResult,
    pub archive_restored: bool,
}

/// 新建入口的过期判定（原样保留，不比较 0.4.7 新字段）。
fn revalidate_create(
    user_root: &Path,
    plan: &WorkspaceReconcilePlan,
) -> Result<WorkspaceReconcilePlan, String> {
    let mut current = workspace_reconcile_dry_run(
        user_root,
        PathBuf::from(&plan.canonical_path),
        plan.requested_name.clone(),
    )?;
    if current.action == WorkspaceReconcileAction::Register
        && current.marker_uuid.is_none()
        && plan.marker_uuid.is_none()
    {
        Uuid::parse_str(&plan.proposed_uuid)
            .map_err(|_| "workspace reconciliation proposed uuid is invalid".to_owned())?;
        current.proposed_uuid = plan.proposed_uuid.clone();
    }
    if current.action != plan.action
        || current.proposed_uuid != plan.proposed_uuid
        || current.source_uuid != plan.source_uuid
        || current.marker_uuid != plan.marker_uuid
        || current.bound_thread_count != plan.bound_thread_count
        || current.orphan_thread_count != plan.orphan_thread_count
        || current.existing_names != plan.existing_names
        || current.requires_confirmation != plan.requires_confirmation
        || current.conflict_uuids != plan.conflict_uuids
    {
        return Err("workspace reconciliation plan is stale".to_owned());
    }
    Ok(current)
}

/// 重跑 dry-run、校验确认、写 `.sd`，再在单个 user.db 事务里落地。Move 时事务里同时写
/// pending 键；文件型记录由 `relocate_files::finish_relocation` 在提交后补
/// （[`workspace_reconcile_apply_full`] 两步一起做）。
pub fn workspace_reconcile_apply_db(
    user_root: &Path,
    request: WorkspaceReconcileApplyRequest,
) -> Result<ReconcileApplied, ReconcileError> {
    let current = match request.plan.relocate_uuid.as_deref() {
        Some(uuid) => relocate::revalidate(user_root, uuid, &request.plan)?,
        None => revalidate_create(user_root, &request.plan)?,
    };
    if current.action == WorkspaceReconcileAction::Conflict {
        return Err("workspace reconciliation has unresolved conflicts"
            .to_owned()
            .into());
    }
    if current.requires_confirmation && !request.confirmed {
        return Err("workspace reconciliation requires confirmation"
            .to_owned()
            .into());
    }
    let path = PathBuf::from(&current.canonical_path);
    if current.relocate_uuid.is_some() {
        // 重定位：`.sd` 没有 / 损坏时写入期望 uuid；别人的 `.sd` 已在 revalidate 里拒掉。
        if current.marker_status != WorkspaceMarkerStatus::Match {
            write_marker(&path, &current.proposed_uuid)?;
        }
    } else {
        match read_marker(&path) {
            Some(marker) if marker.uuid != current.proposed_uuid => {
                return Err("workspace marker changed after dry-run".to_owned().into())
            }
            Some(_) => {}
            None => write_marker(&path, &current.proposed_uuid)?,
        }
    }
    let conn = open_user_db(user_root).map_err(|error| format!("open user.db: {error}"))?;
    let transaction = conn
        .unchecked_transaction()
        .map_err(|error| format!("begin workspace reconciliation: {error}"))?;
    let (result, archive_restored) =
        apply_transaction(&transaction, &current, request.restore_archived)?;
    transaction
        .commit()
        .map_err(|error| format!("commit workspace reconciliation: {error}"))?;
    Ok(ReconcileApplied {
        result,
        archive_restored,
    })
}

/// 只做库内部分、错误压成文本的旧入口；命令层已改走 [`workspace_reconcile_apply_full`]，只留给单测。
#[cfg(test)]
pub fn workspace_reconcile_apply(
    user_root: &Path,
    request: WorkspaceReconcileApplyRequest,
) -> Result<WorkspaceReconcileApplyResult, String> {
    workspace_reconcile_apply_db(user_root, request)
        .map(|applied| applied.result)
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests;

#[cfg(test)]
mod relocate_tests;

#[cfg(test)]
mod relocate_db_tests;

#[cfg(test)]
mod relocate_files_tests;
