//! 新待办提醒（系统通知方案 R4，N1、N2）：待接入有变化时（[`super::runtime::announce`]）重读待处理
//! 列表，把这次新出现的合成一条 `AttentionKind::TodoNew` 发出去（`host::attention_inbox`）。
//!
//! - 纯终端宿主里总是做；图形版只在「手机连接（Beta）」开着时做，只为手机离线推送（D9，
//!   `mobile::push_watch`）——图形版的系统通知仍由前端（`intakeNotify`）自己比对、自己发，
//!   宿主的 `notify::triggers` 只在纯终端宿主里起，电脑上不会弹两遍；
//! - 宿主启动后第一次读到的只记下、不发（轮询循环起来时先读一次）；换了账号同样先记下；
//! - 折叠不提醒的（`notify_quiet`，Q332）不算新待办。

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use super::types::IntakeItem;
use crate::host::attention::AttentionEvent;
use crate::host::attention_inbox;

/// 上次读到的待处理 id（连同账号目录，换账号时重新记）。
struct Seen {
    root: PathBuf,
    ids: HashSet<String>,
}

static SEEN: Mutex<Option<Seen>> = Mutex::new(None);

/// 这一批里新出现、要提醒的；第一次读或换了账号时只记下。
fn fresh<'a>(
    seen: &mut Option<Seen>,
    root: &Path,
    pending: &'a [IntakeItem],
) -> Vec<&'a IntakeItem> {
    let fresh = match seen.as_ref() {
        Some(previous) if previous.root == root => pending
            .iter()
            .filter(|item| !item.notify_quiet && !previous.ids.contains(&item.id))
            .collect(),
        _ => Vec::new(),
    };
    *seen = Some(Seen {
        root: root.to_owned(),
        ids: pending.iter().map(|item| item.id.clone()).collect(),
    });
    fresh
}

/// 一批新待办合成一条：件数加最新那条；来源不止一种时来源给空串。
fn event_for(fresh: &[&IntakeItem]) -> Option<AttentionEvent> {
    let latest = fresh.iter().max_by_key(|item| item.created_at)?;
    let source = if fresh.iter().all(|item| item.source == latest.source) {
        latest.source.as_str()
    } else {
        ""
    };
    let title = latest
        .suggested_title
        .as_deref()
        .filter(|title| !title.trim().is_empty())
        .unwrap_or(&latest.title);
    Some(attention_inbox::todo_new(
        fresh.len(),
        &latest.id,
        source,
        title,
    ))
}

fn scan() {
    let Some(state) = crate::host::try_app_state() else {
        return;
    };
    let root = state.user_root();
    // 整个读和比对都在锁里：两次重读交错时，后读到的不能被先读到的旧列表盖掉。
    let mut seen = SEEN.lock().unwrap_or_else(|error| error.into_inner());
    let conn = match crate::issues::store::open(&root) {
        Ok(conn) => conn,
        Err(error) => {
            tracing::debug!(%error, "todo-new scan: open failed");
            return;
        }
    };
    let listing = match super::service::listing(&conn, true) {
        Ok(listing) => listing,
        Err(error) => {
            tracing::debug!(?error, "todo-new scan: listing failed");
            return;
        }
    };
    if let Some(event) = event_for(&fresh(&mut seen, &root, &listing.items)) {
        crate::host::attention::publish(event);
    }
}

/// 在后台重读一次待处理列表（纯终端宿主，或手机随行开着）。宿主上下文还没注册时不读手机总闸
/// （`beta_enabled` 经 `app_state` 取账号目录，未注册会 panic）。
pub(super) fn refresh() {
    let mobile_on =
        crate::host::try_app_state().is_some() && crate::mobile::feature::beta_enabled();
    if crate::host::role::is_terminal_host() || mobile_on {
        crate::runtime::spawn_blocking(scan);
    }
}

#[cfg(test)]
#[path = "notify_new_tests.rs"]
mod tests;
