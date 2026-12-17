//! 改名、置顶、归档 / 恢复、侧栏排序的主体（调用方已持作用域写守卫）。
//!
//! 归档只写 `workspace.archived_at`：不碰名下对话的 `thread.archived_at`、当前项目、窗口占用、目录与
//! `.sd` 标记。名下对话靠前端按项目的归档状态一起收起，恢复项目时原样回来。
//! 排序规则见 `storage::db::workspace_order`。

use crate::commands::archive_core::{
    not_found_err, reject_if_running, WorkspaceArchiveChangedPayload,
};
use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::storage::thread_running::running_threads;
use crate::ipc::constants::{events, thread_events};
use crate::state::AppState;
use crate::storage::db::workspace_order::{
    workspace_set_order as write_order, WorkspaceOrderError,
};
use crate::storage::db::{
    open_user_db, threads_in_workspace, workspace_get, workspace_set_archived_at,
};
use crate::storage::workspace_ops::{rename_workspace, set_workspace_pinned};

use super::{broadcast, list_changed, row_to_info, ws_err, WorkspaceInfo};

/// 排序请求不合法：空列表、重复 / 空白 uuid、数量超限或含未登记的项目。
pub const WORKSPACE_ORDER_INVALID: &str = "WORKSPACE_ORDER_INVALID";

/// 改名；成功后广播 `workspace_order_changed`（项目清单变了），各窗口重拉。
pub(crate) fn rename(state: &AppState, uuid: &str, name: &str) -> CommandResult<()> {
    rename_workspace(&state.user_root(), uuid, name).map_err(|e| ws_err("rename", e))?;
    list_changed("workspace_rename");
    Ok(())
}

/// 置顶 / 取消置顶；成功后广播 `workspace_order_changed`，各窗口重拉。
pub(crate) fn set_pinned(state: &AppState, uuid: &str, pinned: bool) -> CommandResult<()> {
    set_workspace_pinned(&state.user_root(), uuid, pinned).map_err(|e| ws_err("set_pinned", e))?;
    list_changed("workspace_set_pinned");
    Ok(())
}

/// 归档（`archived = true`）或恢复（`false`）项目，返回最新的 `WorkspaceInfo`。
///
/// 归档时名下有对话在运行就拒绝（`ARCHIVE_THREAD_RUNNING`，`details.runningThreadIds`）。
/// 已是目标状态时原样返回、时间不变、不广播；状态实际变化时广播 `workspace_archive_changed`。
pub(crate) async fn set_archived(
    state: &AppState,
    uuid: &str,
    archived: bool,
) -> CommandResult<WorkspaceInfo> {
    let conn = open_user_db(&state.user_root()).map_err(|e| ws_err("set_archived.open", e))?;
    if workspace_get(&conn, uuid)
        .map_err(|e| ws_err("set_archived.get", e))?
        .is_none()
    {
        return Err(not_found_err(uuid));
    }
    if archived {
        let thread_ids: Vec<String> = threads_in_workspace(&conn, uuid)
            .map_err(|e| ws_err("set_archived.threads", e))?
            .into_iter()
            .map(|(id, _)| id)
            .collect();
        reject_if_running(running_threads(state, &thread_ids).await)?;
    }
    let stamp = archived.then(|| chrono::Utc::now().to_rfc3339());
    let changed = workspace_set_archived_at(&conn, uuid, stamp.as_deref())
        .map_err(|e| ws_err("set_archived.write", e))?;
    let row = workspace_get(&conn, uuid)
        .map_err(|e| ws_err("set_archived.reload", e))?
        .ok_or_else(|| not_found_err(uuid))?;
    if changed {
        let payload = WorkspaceArchiveChangedPayload {
            uuid: row.uuid.clone(),
            archived_at: row.archived_at.clone(),
        };
        broadcast(
            thread_events::WORKSPACE_ARCHIVE_CHANGED,
            payload,
            "workspace_set_archived",
        );
    }
    Ok(row_to_info(&row))
}

fn order_err(error: WorkspaceOrderError) -> SerializableError {
    match error {
        WorkspaceOrderError::Invalid(detail) => {
            SerializableError::new(WORKSPACE_ORDER_INVALID, format!("set_order: {detail}"))
        }
        WorkspaceOrderError::Db(error) => ws_err("set_order", error),
    }
}

/// 写回侧栏可见项目的完整顺序（置顶段在前、普通段在后，与列表一致），不改置顶状态。
/// 成功后广播 `workspace_order_changed`，各窗口重新拉列表保持一致。
pub(crate) fn set_order(state: &AppState, uuids: &[String]) -> CommandResult<()> {
    let conn = open_user_db(&state.user_root()).map_err(|e| ws_err("set_order.open", e))?;
    write_order(&conn, uuids).map_err(order_err)?;
    broadcast(events::WORKSPACE_ORDER_CHANGED, (), "workspace_set_order");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn invalid_order_maps_to_dedicated_code() {
        let error = order_err(WorkspaceOrderError::Invalid("empty".into()));
        assert_eq!(error.code, WORKSPACE_ORDER_INVALID);
        let db = order_err(WorkspaceOrderError::Db(
            rusqlite::Error::QueryReturnedNoRows,
        ));
        assert_eq!(db.code, super::super::codes::WORKSPACE_OP_FAILED);
    }
}
