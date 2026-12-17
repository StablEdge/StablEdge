//! 新建 / 登记入口的 dry-run（`workspace_reconcile_preview`）。从 `workspace_reconcile.rs` 拆出，
//! 判定不变；0.4.7 只多填 `target` / `marker_status`（`relocate_uuid` 恒为 `None`）。

use super::super::db::constants::{SD_MARKER_VERSION, WORKSPACE_KIND_LOCAL, WORKSPACE_MARKER_FILE};
use super::super::db::{open_user_db, workspace_list, WorkspaceRow};
use super::super::workspace_marker::read_marker;
use super::{
    WorkspaceMarkerStatus, WorkspaceReconcileAction, WorkspaceReconcilePlan,
    WorkspaceReconcileTarget,
};
use rusqlite::Connection;
use std::path::{Path, PathBuf};
use uuid::Uuid;

pub(super) fn normalized_path(path: &Path) -> String {
    let value = std::fs::canonicalize(path)
        .unwrap_or_else(|_| path.to_path_buf())
        .to_string_lossy()
        .replace('\\', "/")
        .trim_end_matches('/')
        .to_owned();
    if cfg!(windows) {
        value.to_lowercase()
    } else {
        value
    }
}

pub(super) fn thread_count_for(conn: &Connection, workspace_uuid: &str) -> Result<u64, String> {
    conn.query_row(
        "SELECT COUNT(*) FROM thread WHERE workspace_uuid=?1",
        [workspace_uuid],
        |row| row.get(0),
    )
    .map_err(|error| format!("count workspace threads: {error}"))
}

/// 目录里 `.sd` 的读取结果：没有文件 / 文件在但读不出或版本不认 / 有效 uuid。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum MarkerRead {
    Missing,
    Invalid,
    Valid(String),
}

pub(super) fn marker_read(dir: &Path) -> MarkerRead {
    if !dir.join(WORKSPACE_MARKER_FILE).exists() {
        return MarkerRead::Missing;
    }
    match read_marker(dir) {
        Some(marker) if marker.version == SD_MARKER_VERSION && !marker.uuid.trim().is_empty() => {
            MarkerRead::Valid(marker.uuid)
        }
        _ => MarkerRead::Invalid,
    }
}

/// `.sd` 相对「计划要落到的项目」的状态。
pub(super) fn marker_status(marker: &MarkerRead, expected_uuid: &str) -> WorkspaceMarkerStatus {
    match marker {
        MarkerRead::Missing => WorkspaceMarkerStatus::Missing,
        MarkerRead::Invalid => WorkspaceMarkerStatus::Invalid,
        MarkerRead::Valid(uuid) if uuid == expected_uuid => WorkspaceMarkerStatus::Match,
        MarkerRead::Valid(_) => WorkspaceMarkerStatus::Other,
    }
}

/// 库里已有项目的确认框信息（不受最近 10 个截断影响）。
pub(super) fn target_for(
    conn: &Connection,
    workspace: &WorkspaceRow,
) -> Result<WorkspaceReconcileTarget, String> {
    Ok(WorkspaceReconcileTarget {
        uuid: workspace.uuid.clone(),
        name: workspace.name.clone(),
        kind: workspace.kind.clone(),
        path: crate::security::path_norm::external_string(&workspace.path),
        // 远程 / 联调组的 path 不是本机目录，一律报 false。
        path_exists: workspace.kind == WORKSPACE_KIND_LOCAL && workspace.path.is_dir(),
        archived_at: workspace.archived_at.clone(),
        thread_count: thread_count_for(conn, &workspace.uuid)?,
    })
}

pub fn workspace_reconcile_dry_run(
    user_root: &Path,
    path: PathBuf,
    requested_name: Option<String>,
) -> Result<WorkspaceReconcilePlan, String> {
    if !path.is_dir() {
        return Err(format!(
            "workspace path is not an accessible directory: {}",
            path.display()
        ));
    }
    let canonical = std::fs::canonicalize(&path)
        .map_err(|error| format!("canonicalize {}: {error}", path.display()))?;
    let canonical_key = normalized_path(&canonical);
    let conn = open_user_db(user_root).map_err(|error| format!("open user.db: {error}"))?;
    let marker = marker_read(&canonical);
    let marker_uuid = match &marker {
        MarkerRead::Valid(uuid) => Some(uuid.clone()),
        _ => None,
    };
    let workspaces = workspace_list(&conn).map_err(|error| format!("list workspaces: {error}"))?;
    let path_matches = workspaces
        .iter()
        .filter(|workspace| normalized_path(&workspace.path) == canonical_key)
        .collect::<Vec<_>>();
    let marker_workspace = marker_uuid
        .as_deref()
        .and_then(|uuid| workspaces.iter().find(|workspace| workspace.uuid == uuid));
    let find = |uuid: &str| workspaces.iter().find(|workspace| workspace.uuid == uuid);

    let mut conflict_uuids = path_matches
        .iter()
        .map(|workspace| workspace.uuid.clone())
        .collect::<Vec<_>>();
    if let Some(workspace) = marker_workspace {
        conflict_uuids.push(workspace.uuid.clone());
    }
    conflict_uuids.sort();
    conflict_uuids.dedup();
    let mut existing_names = path_matches
        .iter()
        .map(|workspace| workspace.name.clone())
        .collect::<Vec<_>>();
    if let Some(workspace) = marker_workspace {
        existing_names.push(workspace.name.clone());
    }
    existing_names.sort();
    existing_names.dedup();
    if conflict_uuids.len() > 1
        || marker_workspace.is_some()
            && path_matches
                .iter()
                .any(|workspace| Some(workspace.uuid.as_str()) != marker_uuid.as_deref())
    {
        // 前端只读 target：markerUuid 在冲突里就取它，否则取第一个。
        let target_uuid = marker_uuid
            .as_ref()
            .filter(|uuid| conflict_uuids.contains(uuid))
            .or_else(|| conflict_uuids.first())
            .cloned();
        let target = target_uuid
            .as_deref()
            .and_then(find)
            .map(|workspace| target_for(&conn, workspace))
            .transpose()?;
        let expected = target.as_ref().map(|t| t.uuid.clone()).unwrap_or_default();
        return Ok(WorkspaceReconcilePlan {
            action: WorkspaceReconcileAction::Conflict,
            canonical_path: crate::security::path_norm::external_string(&canonical),
            requested_name,
            existing_names,
            marker_uuid: marker_uuid.clone(),
            proposed_uuid: marker_uuid.unwrap_or_default(),
            source_uuid: None,
            bound_thread_count: 0,
            orphan_thread_count: 0,
            requires_confirmation: true,
            conflict_uuids,
            relocate_uuid: None,
            marker_status: marker_status(&marker, &expected),
            target,
        });
    }

    let (action, proposed_uuid, source_uuid, requires_confirmation) = match (
        marker_uuid.as_deref(),
        marker_workspace,
        path_matches.first(),
    ) {
        (Some(marker), Some(_), Some(path_match)) if path_match.uuid == marker => (
            WorkspaceReconcileAction::IdempotentRefresh,
            marker.to_owned(),
            None,
            false,
        ),
        (Some(marker), Some(_), None) => (
            WorkspaceReconcileAction::Move,
            marker.to_owned(),
            None,
            true,
        ),
        (Some(_), Some(_), Some(_)) => return Err("workspace path identity conflict".to_owned()),
        (Some(marker), None, Some(path_match)) => (
            WorkspaceReconcileAction::Rebind,
            marker.to_owned(),
            Some(path_match.uuid.clone()),
            true,
        ),
        (Some(marker), None, None) => (
            WorkspaceReconcileAction::Register,
            marker.to_owned(),
            None,
            false,
        ),
        (None, _, Some(path_match)) => (
            WorkspaceReconcileAction::IdempotentRefresh,
            path_match.uuid.clone(),
            None,
            false,
        ),
        (None, _, None) => (
            WorkspaceReconcileAction::Register,
            Uuid::new_v4().to_string(),
            None,
            false,
        ),
    };
    let bound_thread_count = source_uuid
        .as_deref()
        .map(|uuid| thread_count_for(&conn, uuid))
        .transpose()?
        .unwrap_or(0);
    let orphan_thread_count = thread_count_for(&conn, &proposed_uuid)?;
    // 已有项目：move / 幂等刷新是它本身，rebind 是被换掉 uuid 的路径项目；register 没有。
    let target_uuid = match action {
        WorkspaceReconcileAction::Rebind => source_uuid.as_deref(),
        WorkspaceReconcileAction::Register => None,
        _ => Some(proposed_uuid.as_str()),
    };
    let target = target_uuid
        .and_then(find)
        .map(|workspace| target_for(&conn, workspace))
        .transpose()?;
    let expected = target
        .as_ref()
        .map(|t| t.uuid.clone())
        .unwrap_or_else(|| proposed_uuid.clone());
    Ok(WorkspaceReconcilePlan {
        action,
        canonical_path: crate::security::path_norm::external_string(&canonical),
        requested_name,
        existing_names,
        marker_status: marker_status(&marker, &expected),
        marker_uuid,
        proposed_uuid,
        source_uuid,
        bound_thread_count,
        orphan_thread_count,
        requires_confirmation,
        conflict_uuids: Vec::new(),
        relocate_uuid: None,
        target,
    })
}
