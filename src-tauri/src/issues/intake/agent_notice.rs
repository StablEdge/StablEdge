//! 拒绝 Agent 待办后通知来源对话（Q98）：往 `user.db` 的 `peer_message` 写一条排队消息，
//! 前端照常认领、唤醒来源对话。由回复队列（`issue_side_effect`，source = agent，
//! target = 来源对话 id）在轮询里发出，先落库再发，失败按退避重试。
//!
//! 消息 id 由副作用 id 确定：认领租约过期后重发不会写出第二条。

use super::agent::visible_workspace;
use super::agent_constants::{
    AGENT_NOTICE_CHAIN_PREFIX, AGENT_NOTICE_FROM_THREAD, AGENT_NOTICE_FROM_TITLE,
    AGENT_NOTICE_TARGET_GONE,
};
use crate::peer::types::MESSAGE_ID_PREFIX;
use crate::storage::db::peer_message::{self, PeerMessageRow, STATUS_QUEUED};
use rusqlite::Connection;
use std::path::Path;

fn compact(effect_id: &str) -> String {
    effect_id.chars().filter(|c| *c != '-').collect()
}

/// 写入通知；返回是否新写了一条（同一副作用重发时为 `false`）。
pub fn write(
    user_db: &Connection,
    effect_id: &str,
    target: &str,
    body: &str,
    now: i64,
) -> Result<bool, String> {
    let workspace = visible_workspace(user_db, target)
        .map_err(|e| e.message)?
        .ok_or_else(|| String::from(AGENT_NOTICE_TARGET_GONE))?;
    let key = compact(effect_id);
    let id = format!("{MESSAGE_ID_PREFIX}{key}");
    if peer_message::get(user_db, &id)
        .map_err(|e| e.to_string())?
        .is_some()
    {
        return Ok(false);
    }
    peer_message::insert(
        user_db,
        &PeerMessageRow {
            id,
            chain_id: format!("{AGENT_NOTICE_CHAIN_PREFIX}{key}"),
            from_thread_id: AGENT_NOTICE_FROM_THREAD.to_owned(),
            from_title: AGENT_NOTICE_FROM_TITLE.to_owned(),
            from_workspace_uuid: workspace,
            to_thread_id: target.to_owned(),
            in_reply_to: None,
            hop: 0,
            body: body.to_owned(),
            status: STATUS_QUEUED.to_owned(),
            claim_id: None,
            lease_until_ms: None,
            replied_at_ms: None,
            created_at_ms: now,
        },
    )
    .map_err(|e| e.to_string())?;
    Ok(true)
}

/// 回复队列的发送出口：打开 `user.db` 写通知，再广播让负责的窗口认领。
pub fn send(
    user_root: &Path,
    effect_id: &str,
    target: &str,
    body: &str,
    now: i64,
) -> Result<(), String> {
    let conn = crate::storage::db::open_user_db(user_root).map_err(|e| e.to_string())?;
    write(&conn, effect_id, target, body, now)?;
    crate::peer::inbox::notify(target);
    Ok(())
}
