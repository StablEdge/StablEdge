//! 项目重定位的主体（0.4.7）：预览（dry-run）与确认。判定与落地在 `storage::workspace_reconcile`，
//! 契约见 0.4.7 接口-A（项目重定位）§3、§5、§6。调用方已持作用域读锁并核过作用域。

use serde::Serialize;
use std::path::PathBuf;

use super::{broadcast, codes, ws_err};
use crate::commands::archive_core::WorkspaceArchiveChangedPayload;
use crate::commands::error::{CommandResult, SerializableError, SerializableErrorDetails};
use crate::commands::storage::thread_running::running_threads;
use crate::commands::workspace_sync::sync_runtime;
use crate::ipc::constants::thread_events;
use crate::state::AppState;
use crate::storage::db::{open_user_db, threads_in_workspace};
use crate::storage::workspace_reconcile::{
    resume_pending_relocations, workspace_reconcile_apply_full, workspace_relocate_dry_run,
    ReconcileError, WorkspaceReconcileAction, WorkspaceReconcileApplyRequest,
    WorkspaceReconcileApplyResult, WorkspaceReconcilePlan,
};

/// `workspace_relocated` 的载荷：move 确认成功后广播到所有窗口（字段命名同
/// `WorkspaceArchiveChangedPayload`）。
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct WorkspaceRelocatedPayload {
    pub uuid: String,
    pub old_path: String,
    pub new_path: String,
}

/// 存储层的拒绝原因 → 错误码；`Failed` 沿用 `WORKSPACE_OP_FAILED` + 文本。
fn reconcile_err(op: &str, error: ReconcileError) -> SerializableError {
    let message = error.to_string();
    match error {
        ReconcileError::Failed(message) => ws_err(op, message),
        ReconcileError::TargetNotFound(_) => {
            SerializableError::new(codes::WORKSPACE_RELOCATE_TARGET_NOT_FOUND, message)
        }
        ReconcileError::KindUnsupported(_) => {
            SerializableError::new(codes::WORKSPACE_RELOCATE_KIND_UNSUPPORTED, message)
        }
        ReconcileError::NotDirectory(_) => {
            SerializableError::new(codes::WORKSPACE_RELOCATE_NOT_DIRECTORY, message)
        }
        ReconcileError::MarkerMismatch {
            marker_uuid,
            marker_workspace_name,
        } => SerializableError::new(codes::WORKSPACE_RELOCATE_MARKER_MISMATCH, message)
            .with_details(SerializableErrorDetails {
                marker_uuid: Some(marker_uuid),
                marker_workspace_name,
                ..Default::default()
            }),
        ReconcileError::PathClaimed { conflict_uuids } => {
            SerializableError::new(codes::WORKSPACE_RELOCATE_PATH_CLAIMED, message).with_details(
                SerializableErrorDetails {
                    conflict_uuids: Some(conflict_uuids),
                    ..Default::default()
                },
            )
        }
        ReconcileError::PlanStale => {
            SerializableError::retryable(codes::WORKSPACE_RELOCATE_PLAN_STALE, message)
        }
    }
}

fn workspace_thread_ids(state: &AppState, uuid: &str) -> CommandResult<Vec<String>> {
    let conn = open_user_db(&state.user_root()).map_err(|e| ws_err("relocate.open", e))?;
    Ok(threads_in_workspace(&conn, uuid)
        .map_err(|e| ws_err("relocate.threads", e))?
        .into_iter()
        .map(|(id, _)| id)
        .collect())
}

/// move 会改写名下对话的路径数据：有对话在运行就拒绝（复用归档那套判断）。
async fn reject_if_running(state: &AppState, uuid: &str) -> CommandResult<()> {
    let thread_ids = workspace_thread_ids(state, uuid)?;
    let running = running_threads(state, &thread_ids).await;
    if running.is_empty() {
        return Ok(());
    }
    let message = format!("{} 个对话正在运行", running.len());
    Err(
        SerializableError::retryable(codes::WORKSPACE_RELOCATE_THREAD_RUNNING, message)
            .with_details(SerializableErrorDetails {
                running_thread_ids: Some(running),
                ..Default::default()
            }),
    )
}

/// 重定位模式的 dry-run：项目 `uuid` 改到用户选的目录 `path`（判定表见接口-A §3.1）。
/// 确认沿用 [`confirm`]（`plan.relocateUuid` 有值）。
pub(crate) async fn preview(
    state: &AppState,
    uuid: &str,
    path: PathBuf,
) -> CommandResult<WorkspaceReconcilePlan> {
    let plan = workspace_relocate_dry_run(&state.user_root(), uuid, path)
        .map_err(|error| reconcile_err("relocate_preview", error))?;
    if plan.action == WorkspaceReconcileAction::Move {
        reject_if_running(state, uuid).await?;
    }
    Ok(plan)
}

/// 落地一份预览过的方案（对账与重定位共用）：补做上次没做完的改写、改库、失效作用域缓存、作废旧路径
/// 下的 Agent 终端、同步运行时，再广播 `workspace_relocated` / `workspace_archive_changed`。
pub(crate) async fn confirm(
    state: &AppState,
    request: WorkspaceReconcileApplyRequest,
) -> CommandResult<WorkspaceReconcileApplyResult> {
    let _conversation_guard = state.conversations_index_lock.lock().await;
    let user_root = state.user_root();
    // 上次没做完的文件型改写先补上，再动这一次的。
    resume_pending_relocations(&user_root).await;
    if request.plan.action == WorkspaceReconcileAction::Move {
        reject_if_running(state, &request.plan.proposed_uuid).await?;
    }
    let applied = workspace_reconcile_apply_full(&user_root, request)
        .await
        .map_err(|error| reconcile_err("reconcile_confirm", error))?;
    let result = applied.result;
    let resolver = {
        let guard = state.fs_guard.read().await;
        guard.thread_scope_resolver()
    };
    for thread_id in &result.rebound_thread_ids {
        resolver.invalidate(thread_id);
    }
    if let Ok(conn) = open_user_db(&user_root) {
        for thread_id in &result.rebound_thread_ids {
            crate::thread_link::service::refresh_after_workspace_change(&conn, thread_id);
        }
    }
    if result.relocated.is_some() {
        // 旧路径下的 Agent 终端作废；用户自己开的终端不动。作用域缓存由 sync_runtime 统一失效。
        for thread_id in workspace_thread_ids(state, &result.workspace_uuid)? {
            state.terminal.kill_agent_thread(&thread_id).await;
        }
    }
    sync_runtime(state)
        .await
        .map_err(|error| ws_err("reconcile_confirm.sync", error))?;
    if let Some(summary) = &result.relocated {
        let payload = WorkspaceRelocatedPayload {
            uuid: result.workspace_uuid.clone(),
            old_path: summary.old_path.clone(),
            new_path: summary.new_path.clone(),
        };
        broadcast(
            thread_events::WORKSPACE_RELOCATED,
            payload,
            "workspace_reconcile_confirm: relocate",
        );
    }
    if applied.archive_restored {
        let payload = WorkspaceArchiveChangedPayload {
            uuid: result.workspace_uuid.clone(),
            archived_at: None,
        };
        broadcast(
            thread_events::WORKSPACE_ARCHIVE_CHANGED,
            payload,
            "workspace_reconcile_confirm: archive",
        );
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejections_map_to_their_codes_and_camel_case_details() {
        let err = reconcile_err(
            "op",
            ReconcileError::MarkerMismatch {
                marker_uuid: "y".into(),
                marker_workspace_name: Some("Y".into()),
            },
        );
        assert_eq!(err.code, codes::WORKSPACE_RELOCATE_MARKER_MISMATCH);
        let json = serde_json::to_value(&err).unwrap();
        assert_eq!(json["details"]["markerUuid"], "y");
        assert_eq!(json["details"]["markerWorkspaceName"], "Y");

        let claimed = ReconcileError::PathClaimed {
            conflict_uuids: vec!["z".into()],
        };
        let json = serde_json::to_value(reconcile_err("op", claimed)).unwrap();
        assert_eq!(json["code"], codes::WORKSPACE_RELOCATE_PATH_CLAIMED);
        assert_eq!(json["details"]["conflictUuids"], serde_json::json!(["z"]));

        let stale = reconcile_err("op", ReconcileError::PlanStale);
        assert_eq!(stale.code, codes::WORKSPACE_RELOCATE_PLAN_STALE);
        assert!(stale.retryable);
        let missing = reconcile_err("op", ReconcileError::TargetNotFound("x".into()));
        assert_eq!(missing.code, codes::WORKSPACE_RELOCATE_TARGET_NOT_FOUND);
        assert!(!missing.retryable);
        let failed = reconcile_err("op", ReconcileError::Failed("boom".into()));
        assert_eq!(failed.code, codes::WORKSPACE_OP_FAILED);
        assert_eq!(failed.message, "op: boom");
    }

    #[test]
    fn relocated_payload_uses_snake_case_like_the_archive_payload() {
        let payload = WorkspaceRelocatedPayload {
            uuid: "u".into(),
            old_path: "a".into(),
            new_path: "b".into(),
        };
        assert_eq!(
            serde_json::to_value(&payload).unwrap(),
            serde_json::json!({ "uuid": "u", "old_path": "a", "new_path": "b" })
        );
    }
}
