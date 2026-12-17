//! 投递归属与事件：哪个窗口负责认领某条对话的消息，以及 `peer_inbox_changed` 广播。
//!
//! 对话被某个窗口打开着时只有那个窗口能认领；否则按项目：登记了该项目的窗口（优先调用窗口）
//! 才能认领（它的 chatStore 才有这个项目的上下文、文件作用域与模型选择）；都没有时任何工作区
//! 窗口都可以认领，靠租约去重。

use std::path::Path;

use rusqlite::{Connection, OptionalExtension};

use super::format;
use super::service::{self, PeerError};
use super::types::{codes, ConversationCreatedPayload, PeerInboxChangedPayload, PeerInboxClaim};
use crate::commands::storage::{thread_model_key, thread_reasoning_effort};
use crate::ipc::constants::events::{CONVERSATION_CREATED, PEER_INBOX_CHANGED};
use crate::storage::db::{open_user_db, peer_message};
use crate::storage::{window_threads, window_workspaces};

/// 广播：这条对话有待投递的消息。best-effort——前端还会在启动与每轮结束时主动补查。
pub fn notify(thread_id: &str) {
    let Ok(app) = crate::host::context() else {
        return;
    };
    let payload = PeerInboxChangedPayload {
        thread_id: thread_id.to_owned(),
    };
    if let Err(error) = app.emit(PEER_INBOX_CHANGED, payload) {
        tracing::warn!(%error, thread_id, "emit peer_inbox_changed failed");
    }
}

/// 广播：Agent 新建了一条对话。
///
/// 一律全窗口广播，由前端按角色分流：开着发起对话的窗口在同项目时开标签、跨项目时只留提示；
/// 其余窗口只刷新侧栏。发起方与要开标签的窗口往往不是同一个，只发给一个窗口的话另一方就收不到。
pub fn notify_created(payload: &ConversationCreatedPayload) {
    let Ok(app) = crate::host::context() else {
        return;
    };
    if let Err(error) = app.emit(CONVERSATION_CREATED, payload) {
        tracing::warn!(%error, thread_id = %payload.thread_id, "emit conversation_created failed");
    }
}

pub(crate) fn thread_workspace(
    conn: &Connection,
    thread_id: &str,
) -> rusqlite::Result<Option<Option<String>>> {
    conn.query_row(
        "SELECT workspace_uuid FROM thread WHERE id = ?1",
        [thread_id],
        |row| row.get(0),
    )
    .optional()
}

/// 调用窗口能否投递对话 `thread_id`（所在项目 `workspace_uuid`）：对话所在窗口优先，其次按项目。
pub fn window_may_deliver(caller: &str, thread_id: &str, workspace_uuid: Option<&str>) -> bool {
    if let Some(owner) = window_threads::owner_of(thread_id) {
        return owner == caller;
    }
    match window_workspaces::window_for_workspace(workspace_uuid, caller) {
        Some(owner) => owner == caller,
        None => true,
    }
}

fn open(user_root: &Path) -> Result<Connection, PeerError> {
    open_user_db(user_root).map_err(|error| PeerError::new(codes::STORE_FAILED, error.to_string()))
}

fn store_err(error: rusqlite::Error) -> PeerError {
    PeerError::new(codes::STORE_FAILED, error.to_string())
}

/// 窗口认领：不归它投递、对话已不在、或没有可认领的消息时返回 `None`。
pub fn claim_for_window(
    user_root: &Path,
    caller: &str,
    thread_id: &str,
    now_ms: i64,
) -> Result<Option<PeerInboxClaim>, PeerError> {
    let conn = open(user_root)?;
    let Some(workspace) = thread_workspace(&conn, thread_id).map_err(store_err)? else {
        return Ok(None);
    };
    if !window_may_deliver(caller, thread_id, workspace.as_deref()) {
        return Ok(None);
    }
    claim(&conn, thread_id, now_ms)
}

/// 不看窗口归属的认领（headless 兜底用）。
pub fn claim(
    conn: &Connection,
    thread_id: &str,
    now_ms: i64,
) -> Result<Option<PeerInboxClaim>, PeerError> {
    let Some((claim_id, messages)) = service::claim(conn, thread_id, now_ms)? else {
        return Ok(None);
    };
    // 读不到模型不影响投递：认领窗口回落到自己的选择，比把信卡住更好。
    let thread_model_key = thread_model_key(conn, thread_id).unwrap_or_else(|error| {
        tracing::warn!(%error, thread_id, "read thread model for peer claim failed");
        None
    });
    let thread_reasoning_effort =
        thread_reasoning_effort(conn, thread_id).unwrap_or_else(|error| {
            tracing::warn!(%error, thread_id, "read thread effort for peer claim failed");
            None
        });
    Ok(Some(PeerInboxClaim {
        claim_id,
        thread_id: thread_id.to_owned(),
        content: format::render(&messages),
        messages,
        thread_model_key,
        thread_reasoning_effort,
    }))
}

/// 结算；释放（`delivered=false`）后再广播一次，让负责的窗口稍后重试。
pub fn settle(
    user_root: &Path,
    thread_id: &str,
    claim_id: &str,
    delivered: bool,
    now_ms: i64,
) -> Result<usize, PeerError> {
    let conn = open(user_root)?;
    let settled = service::settle(&conn, thread_id, claim_id, delivered, now_ms)?;
    if settled > 0 && !delivered {
        notify(thread_id);
    }
    Ok(settled)
}

/// 调用窗口应当补投的对话（启动、窗口重载、切换项目后调用）。
pub fn pending_for_window(user_root: &Path, caller: &str) -> Result<Vec<String>, PeerError> {
    let conn = open(user_root)?;
    let threads = peer_message::queued_threads(&conn).map_err(store_err)?;
    let mut mine = Vec::new();
    for thread_id in threads {
        if let Some(workspace) = thread_workspace(&conn, &thread_id).map_err(store_err)? {
            if window_may_deliver(caller, &thread_id, workspace.as_deref()) {
                mine.push(thread_id);
            }
        }
    }
    Ok(mine)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 两张登记表都是进程级静态量：用独有的 label、项目与对话 id，结束时清掉。
    #[test]
    fn window_with_the_thread_open_owns_delivery_before_the_project() {
        let holder = "workspace-test-inbox-holder";
        let other = "workspace-test-inbox-other";
        window_workspaces::claim(other, Some("ws-inbox"));
        window_threads::sync(holder, vec!["th-inbox-open".to_owned()]);
        assert!(window_may_deliver(
            holder,
            "th-inbox-open",
            Some("ws-inbox")
        ));
        assert!(!window_may_deliver(
            other,
            "th-inbox-open",
            Some("ws-inbox")
        ));
        assert!(window_may_deliver(
            other,
            "th-inbox-closed",
            Some("ws-inbox")
        ));
        assert!(!window_may_deliver(
            holder,
            "th-inbox-closed",
            Some("ws-inbox")
        ));
        assert!(window_threads::forget(holder));
        assert!(window_workspaces::forget(other));
    }
}
