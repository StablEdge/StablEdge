//! 重定位模式的 dry-run（`workspace_relocate_preview`，0.4.7 接口-A §3.1）：带「期望 uuid」X。
//!
//! 判定顺序：X 不在库里 → 不是本地项目 → 目录不可访问 → `.sd` 是别的 uuid → 目录已登记为别的
//! 本地项目 → 路径没变（幂等刷新）→ move（`.sd` 有效 = match，没有 / 损坏 = missing / invalid）。
//! 「正在运行」由命令层在锁内查（存储层不知道运行状态）。

use super::super::db::constants::WORKSPACE_KIND_LOCAL;
use super::super::db::{open_user_db, workspace_get, workspace_list};
use super::dry_run::{marker_read, marker_status, normalized_path, target_for, MarkerRead};
use super::{WorkspaceReconcileAction, WorkspaceReconcilePlan};
use std::path::{Path, PathBuf};

/// 对账 / 重定位失败的原因。`Failed` 是沿用 `WORKSPACE_OP_FAILED` 的文本错误；其余各对一个
/// `WORKSPACE_RELOCATE_*` 码（命令层映射，见 `commands::workspace::reconcile`）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReconcileError {
    Failed(String),
    TargetNotFound(String),
    KindUnsupported(String),
    NotDirectory(String),
    MarkerMismatch {
        marker_uuid: String,
        marker_workspace_name: Option<String>,
    },
    PathClaimed {
        conflict_uuids: Vec<String>,
    },
    PlanStale,
}

impl From<String> for ReconcileError {
    fn from(message: String) -> Self {
        Self::Failed(message)
    }
}

impl std::fmt::Display for ReconcileError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Failed(message) => f.write_str(message),
            Self::TargetNotFound(uuid) => write!(f, "workspace not found: {uuid}"),
            Self::KindUnsupported(kind) => write!(f, "only local workspaces can relocate: {kind}"),
            Self::NotDirectory(path) => write!(f, "not an accessible directory: {path}"),
            Self::MarkerMismatch { marker_uuid, .. } => {
                write!(f, "directory belongs to another workspace: {marker_uuid}")
            }
            Self::PathClaimed { conflict_uuids } => {
                write!(
                    f,
                    "directory already registered: {}",
                    conflict_uuids.join(",")
                )
            }
            Self::PlanStale => f.write_str("workspace relocation plan is stale"),
        }
    }
}

pub fn workspace_relocate_dry_run(
    user_root: &Path,
    uuid: &str,
    path: PathBuf,
) -> Result<WorkspaceReconcilePlan, ReconcileError> {
    let conn = open_user_db(user_root).map_err(|error| format!("open user.db: {error}"))?;
    let workspace = workspace_get(&conn, uuid)
        .map_err(|error| format!("read workspace: {error}"))?
        .ok_or_else(|| ReconcileError::TargetNotFound(uuid.to_owned()))?;
    if workspace.kind != WORKSPACE_KIND_LOCAL {
        return Err(ReconcileError::KindUnsupported(workspace.kind));
    }
    if !path.is_dir() {
        return Err(ReconcileError::NotDirectory(path.display().to_string()));
    }
    let canonical = std::fs::canonicalize(&path)
        .map_err(|_| ReconcileError::NotDirectory(path.display().to_string()))?;
    let canonical_key = normalized_path(&canonical);
    let workspaces = workspace_list(&conn).map_err(|error| format!("list workspaces: {error}"))?;
    let marker = marker_read(&canonical);
    if let MarkerRead::Valid(marker_uuid) = &marker {
        if marker_uuid != uuid {
            return Err(ReconcileError::MarkerMismatch {
                marker_workspace_name: workspaces
                    .iter()
                    .find(|row| &row.uuid == marker_uuid)
                    .map(|row| row.name.clone()),
                marker_uuid: marker_uuid.clone(),
            });
        }
    }
    // 只看别的本地项目：联调组的 path 是首成员路径的兼容副本，SSH 的是远端路径。
    let mut conflict_uuids: Vec<String> = workspaces
        .iter()
        .filter(|row| row.uuid != uuid && row.kind == WORKSPACE_KIND_LOCAL)
        .filter(|row| normalized_path(&row.path) == canonical_key)
        .map(|row| row.uuid.clone())
        .collect();
    if !conflict_uuids.is_empty() {
        conflict_uuids.sort();
        return Err(ReconcileError::PathClaimed { conflict_uuids });
    }
    let unchanged = normalized_path(&workspace.path) == canonical_key;
    let action = if unchanged {
        WorkspaceReconcileAction::IdempotentRefresh
    } else {
        WorkspaceReconcileAction::Move
    };
    let target = target_for(&conn, &workspace)?;
    Ok(WorkspaceReconcilePlan {
        action,
        canonical_path: crate::security::path_norm::external_string(&canonical),
        requested_name: None,
        existing_names: vec![workspace.name.clone()],
        marker_uuid: match &marker {
            MarkerRead::Valid(marker_uuid) => Some(marker_uuid.clone()),
            _ => None,
        },
        proposed_uuid: uuid.to_owned(),
        source_uuid: None,
        bound_thread_count: 0,
        orphan_thread_count: target.thread_count,
        requires_confirmation: !unchanged,
        conflict_uuids: Vec::new(),
        relocate_uuid: Some(uuid.to_owned()),
        marker_status: marker_status(&marker, uuid),
        target: Some(target),
    })
}

/// confirm 时按 `plan.relocate_uuid` 重跑 dry-run：判定本身的拒绝原样返回，字段变了报
/// [`ReconcileError::PlanStale`]。`target.path_exists` 不参与比较（只是提示）。
pub(super) fn revalidate(
    user_root: &Path,
    uuid: &str,
    plan: &WorkspaceReconcilePlan,
) -> Result<WorkspaceReconcilePlan, ReconcileError> {
    let current = workspace_relocate_dry_run(user_root, uuid, PathBuf::from(&plan.canonical_path))?;
    let target_key = |plan: &WorkspaceReconcilePlan| {
        plan.target.as_ref().map(|t| {
            (
                t.uuid.clone(),
                t.path.clone(),
                t.thread_count,
                t.archived_at.clone(),
            )
        })
    };
    if current.action != plan.action
        || current.canonical_path != plan.canonical_path
        || current.proposed_uuid != plan.proposed_uuid
        || current.marker_uuid != plan.marker_uuid
        || current.marker_status != plan.marker_status
        || current.requires_confirmation != plan.requires_confirmation
        || target_key(&current) != target_key(plan)
    {
        return Err(ReconcileError::PlanStale);
    }
    Ok(current)
}
