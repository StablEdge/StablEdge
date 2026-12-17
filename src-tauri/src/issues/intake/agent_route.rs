//! Agent 新建待办的同步路由（Q307）：新建时定下建议（传了 `sync_to` 按传的，没传跟随父任务，
//! 再没有为内置），记成一条 `sync_route` 准入事件（只追加表，不改旧表结构）；本人接入落库时写进
//! `issue_sync_route`。不新增确认卡：待接入卡片显示「将同步到：xxx」，本人接入前可改。
//! 建议经 [`crate::issues::team_platform::agent_create_routes`] 算；StablEdge Me 档没有同步平台，建议恒为空。

use super::store::{self, event_kind};
use crate::issues::codes::{IssueResult, ISSUE_STORE_FAILED};
use crate::issues::sync_shared::route::IssueSyncRoute;
use crate::issues::team_platform;
use rusqlite::Connection;

/// 算出建议并记事件。`sync_to` 不合法时报 `ISSUE_SYNC_ROUTE_INVALID`（整条新建回滚）。
pub fn record_suggestion(
    conn: &Connection,
    intake_id: &str,
    sync_to: Option<&str>,
    origin_thread: &str,
    now: i64,
) -> IssueResult<Vec<IssueSyncRoute>> {
    let routes = team_platform::agent_create_routes(conn, sync_to, origin_thread)?;
    let detail = serde_json::to_string(&routes)
        .map_err(|e| crate::issues::codes::IssueError::new(ISSUE_STORE_FAILED, e.to_string()))?;
    store::add_event(conn, intake_id, event_kind::SYNC_ROUTE, &detail, now)?;
    Ok(routes)
}
