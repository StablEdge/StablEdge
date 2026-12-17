//! 收件箱帧（系统通知方案 D9，配对方案 §6.23）：`todo.list`、`channel_peer.list`、
//! `channel_peer.resolve`，以及接入 / 拒绝待办（[`super::inbox_todo`]）。两种模式都在登记点先截下由宿主处理（同 `organize.rs`），不转前端。
//!
//! - `todo.list`：待处理的待接入，新的在前，最多 [`TODO_LIST_MAX`] 条，多了 `more_on_desktop`；
//!   折叠不提醒的也列，带 `quiet: true`；
//! - `channel_peer.list`：渠道待批准会话，`key` 是不透明标识（[`inbox_key`]）；
//! - `channel_peer.resolve {key, decision}`：`approve` 写进账号名单（取账号作用域写守卫，同图形版），
//!   `ignore` 只移出待批准列表。`key` 解不开或任一段为空回 `bad_request`（空 peer 在账本里表示整个
//!   账号，绝不放过去）；条目已不在待批准列表回 `not_found`。
use serde_json::{json, Value};

use super::super::events::MobileInboundPayload;
use super::super::inbox_key;
use super::super::inbox_watch::pending_listing;
use super::super::protocol::types;
use super::headless::ack::{self, code, fail, ok, str_of, write_guard, Ack, Fail};
use crate::channel::commands_core as channel;
use crate::channel::PendingPeer;
use crate::issues::intake::types::IntakeItem;
use crate::state::AppState;

/// 这里接的帧类型。
const KINDS: &[&str] = &[
    types::TODO_LIST,
    types::CHANNEL_PEER_LIST,
    types::CHANNEL_PEER_RESOLVE,
    types::TODO_ACCEPT,
    types::TODO_REJECT,
];
/// `todo.list` 最多列这么多条。
const TODO_LIST_MAX: usize = 50;
/// 待办标题最多这么多字。
const TODO_TITLE_MAX_CHARS: usize = 120;
/// 放行时作用域守卫的操作名（只进日志）。
const OP_PEER_APPROVE: &str = "mobile_channel_peer_approve";

mod field {
    pub const KEY: &str = "key";
    pub const DECISION: &str = "decision";
    pub const ITEMS: &str = "items";
    pub const MORE: &str = "more_on_desktop";
    pub const PEERS: &str = "peers";
}

mod decision {
    pub const APPROVE: &str = "approve";
    pub const IGNORE: &str = "ignore";
}

mod msg {
    pub const BAD_KEY: &str = "bad key";
    pub const BAD_DECISION: &str = "decision must be approve or ignore";
    pub const PEER_GONE: &str = "no such pending peer";
    pub const NOT_READY: &str = "desktop is not ready";
    pub const LIST_FAILED: &str = "desktop could not read the to-do list";
    pub const APPROVE_FAILED: &str = "desktop could not approve the conversation";
    pub const UNSUPPORTED: &str = "unsupported";
}

/// 这一帧由宿主的收件箱处理接手。
pub(super) fn handles(kind: &str) -> bool {
    KINDS.contains(&kind)
}

/// 接手一帧：异步处理完回执给发来的那台手机。
pub(super) fn deliver(payload: MobileInboundPayload) {
    crate::runtime::spawn_background(async move {
        let MobileInboundPayload {
            device_id,
            frame_id,
            kind,
            body,
        } = payload;
        let ack = handle(&kind, &body).await;
        ack::reply(&device_id, &frame_id, &kind, ack);
    });
}

async fn handle(kind: &str, body: &Value) -> Ack {
    let state = crate::host::try_app_state()
        .ok_or_else(|| Fail::new(code::DESKTOP_UNAVAILABLE, msg::NOT_READY))?;
    match kind {
        types::TODO_LIST => todo_list().await,
        types::CHANNEL_PEER_LIST => Ok(peers_body(&channel::pending_peers(state).await)),
        types::CHANNEL_PEER_RESOLVE => resolve(state, body).await,
        types::TODO_ACCEPT => super::inbox_todo::accept(state, body).await,
        types::TODO_REJECT => super::inbox_todo::reject(state, body).await,
        _ => fail(code::BAD_REQUEST, msg::UNSUPPORTED),
    }
}

async fn todo_list() -> Ack {
    let listing = crate::runtime::spawn_blocking(pending_listing)
        .await
        .ok()
        .flatten()
        .ok_or_else(|| Fail::new(code::INTERNAL, msg::LIST_FAILED))?;
    Ok(todos_body(listing.items))
}

fn todos_body(mut items: Vec<IntakeItem>) -> Value {
    items.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    let more = items.len() > TODO_LIST_MAX;
    let items: Vec<Value> = items.iter().take(TODO_LIST_MAX).map(todo_item).collect();
    json!({ field::ITEMS: items, field::MORE: more })
}

/// 一条待办：标题取建议标题，没有时取外部标题；发起人没有显示名时为空串。
fn todo_item(item: &IntakeItem) -> Value {
    let title = item
        .suggested_title
        .as_deref()
        .filter(|title| !title.trim().is_empty())
        .unwrap_or(&item.title);
    json!({
        "id": item.id,
        "source": item.source.as_str(),
        "title": title.chars().take(TODO_TITLE_MAX_CHARS).collect::<String>(),
        "actor_display": item.actor_display.clone().unwrap_or_default(),
        "created_at": item.created_at,
        "link": item.link,
        "quiet": item.notify_quiet,
    })
}

/// 待批准会话：只有路由标识的不透明 key 与显示用字段，不带账号 / 会话的原始 id。
fn peers_body(peers: &[PendingPeer]) -> Value {
    let peers: Vec<Value> = peers
        .iter()
        .map(|peer| {
            json!({
                "key": inbox_key::encode(&peer.account_id, &peer.peer_id),
                "provider": peer.provider.slug(),
                "peer_type": peer.peer_type,
                "display": peer.display,
                "attempts": peer.attempts,
                "last_seen_at": peer.last_seen_at,
            })
        })
        .collect();
    json!({ field::PEERS: peers })
}

/// `channel_peer.resolve` 的入参：`(account_id, peer_id, 是否放行)`；不合法回 `bad_request`。
fn resolve_args(body: &Value) -> Result<(String, String, bool), Fail> {
    let (account_id, peer_id) = inbox_key::decode(str_of(body, field::KEY))
        .ok_or_else(|| Fail::new(code::BAD_REQUEST, msg::BAD_KEY))?;
    let approve = match str_of(body, field::DECISION) {
        decision::APPROVE => true,
        decision::IGNORE => false,
        _ => return Err(Fail::new(code::BAD_REQUEST, msg::BAD_DECISION)),
    };
    Ok((account_id, peer_id, approve))
}

async fn resolve(state: &'static AppState, body: &Value) -> Ack {
    let (account_id, peer_id, approve) = resolve_args(body)?;
    let pending = channel::pending_peers(state).await;
    if !pending
        .iter()
        .any(|peer| peer.account_id == account_id && peer.peer_id == peer_id)
    {
        return fail(code::NOT_FOUND, msg::PEER_GONE);
    }
    if !approve {
        channel::ignore_peer(state, &account_id, &peer_id).await;
        return ok();
    }
    let _guard = write_guard(state, OP_PEER_APPROVE).await?;
    match channel::approve_peer(state, &account_id, &peer_id).await {
        Ok(_) => ok(),
        Err(error) if error.code == crate::channel::commands::CHANNEL_ACCOUNT_UNKNOWN => {
            fail(code::NOT_FOUND, msg::PEER_GONE)
        }
        Err(error) => {
            tracing::warn!(code = %error.code, "mobile channel peer approve failed");
            fail(code::INTERNAL, msg::APPROVE_FAILED)
        }
    }
}

#[cfg(test)]
#[path = "inbox_tests.rs"]
mod tests;
