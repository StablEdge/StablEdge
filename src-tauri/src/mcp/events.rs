//! 宿主事件（Rust → 前端，全局广播）：`mcp_server_status`、`mcp_catalog_changed`。
//! best-effort：应用句柄未注册（测试、网关早期）时跳过。
//! `mcp_policy_changed` 目前没有发送点（策略只在启动 / 调用时从 user.db 读）；P2 策略下发接入时
//! 在 [`McpChange`] 里加一个变体，照样只走 [`publish`]。
//!
//! 所有变化点只走 [`publish`]：它先把目录版本号（`/secure/mcp/index` 的 `catalog_version`）加一，
//! 再广播对应事件。前端（监听事件）与 sidecar（比对版本号）看到的变化点由此完全一致。
//! 调用方必须在写库**之后**调用：网关先取版本号再读目录，版本号新、数据旧的组合就不会出现。

use super::snapshot::SyncOutcome;
use super::types::{
    McpCatalogChangedPayload, McpErrorView, McpServerStatus, McpServerStatusPayload,
};
use crate::ipc::constants::events::{MCP_CATALOG_CHANGED, MCP_SERVER_STATUS};
use serde::Serialize;
use std::sync::atomic::{AtomicU64, Ordering};

/// 进程启动时的版本号；宿主重启后从这里重新计数，sidecar 按「不相等」判定失效，回绕也不影响。
const CATALOG_VERSION_INITIAL: u64 = 0;
/// 每个变化点加一。
const CATALOG_VERSION_STEP: u64 = 1;

#[cfg(not(test))]
static CATALOG_VERSION: AtomicU64 = AtomicU64::new(CATALOG_VERSION_INITIAL);

#[cfg(test)]
thread_local! {
    /// 测试里版本号按线程计：并行测试共用一个进程级计数器就断言不了「正好加一」。
    /// `#[tokio::test]` 的测试体在测试线程上 `block_on`，收口函数在同一线程调用。
    static CATALOG_VERSION: AtomicU64 = const { AtomicU64::new(CATALOG_VERSION_INITIAL) };
}

#[cfg(not(test))]
fn with_counter<R>(run: impl FnOnce(&AtomicU64) -> R) -> R {
    run(&CATALOG_VERSION)
}

#[cfg(test)]
fn with_counter<R>(run: impl FnOnce(&AtomicU64) -> R) -> R {
    CATALOG_VERSION.with(run)
}

/// 一次会影响前端列表或网关目录的变化；事件名与 payload 与收口前一致。
pub enum McpChange<'a> {
    ServerStatus {
        server_id: &'a str,
        name: &'a str,
        status: McpServerStatus,
        last_error: Option<McpErrorView>,
    },
    Catalog {
        server_id: &'a str,
        outcome: &'a SyncOutcome,
    },
}

impl McpChange<'_> {
    pub fn event(&self) -> &'static str {
        match self {
            Self::ServerStatus { .. } => MCP_SERVER_STATUS,
            Self::Catalog { .. } => MCP_CATALOG_CHANGED,
        }
    }
}

/// 当前目录版本号（网关 index 在读目录之前取）。
pub fn catalog_version() -> u64 {
    with_counter(|counter| counter.load(Ordering::SeqCst))
}

/// 收口函数：版本号加一，再广播 *change* 对应的事件。返回加一之后的版本号。
pub fn publish(change: McpChange<'_>) -> u64 {
    let version = with_counter(|counter| {
        counter
            .fetch_add(CATALOG_VERSION_STEP, Ordering::SeqCst)
            .wrapping_add(CATALOG_VERSION_STEP)
    });
    tracing::debug!(
        event = change.event(),
        version,
        "local mcp change published"
    );
    #[cfg(test)]
    record(change.event(), version);
    match change {
        McpChange::ServerStatus {
            server_id,
            name,
            status,
            last_error,
        } => server_status(server_id, name, status, last_error),
        McpChange::Catalog { server_id, outcome } => catalog_changed(server_id, outcome),
    }
    version
}

fn emit<T: Serialize + Clone>(event: &str, payload: T) {
    let Ok(app) = crate::host::context() else {
        return;
    };
    if let Err(error) = app.emit(event, payload) {
        tracing::warn!(%error, event, "emit local mcp event failed");
    }
}

fn server_status(
    server_id: &str,
    name: &str,
    status: McpServerStatus,
    last_error: Option<McpErrorView>,
) {
    emit(
        MCP_SERVER_STATUS,
        McpServerStatusPayload {
            server_id: server_id.to_owned(),
            name: name.to_owned(),
            status,
            last_error,
        },
    );
}

fn catalog_changed(server_id: &str, outcome: &SyncOutcome) {
    let count = |items: &Vec<String>| u32::try_from(items.len()).unwrap_or(u32::MAX);
    emit(
        MCP_CATALOG_CHANGED,
        McpCatalogChangedPayload {
            server_id: server_id.to_owned(),
            new_tools: count(&outcome.new),
            changed_tools: count(&outcome.changed),
            removed_tools: count(&outcome.removed),
        },
    );
}

#[cfg(test)]
thread_local! {
    /// 本线程经收口函数发出的事件与发出后的版本号（替代真正的广播来计数）。
    static PUBLISHED: std::cell::RefCell<Vec<(&'static str, u64)>> =
        const { std::cell::RefCell::new(Vec::new()) };
}

#[cfg(test)]
fn record(event: &'static str, version: u64) {
    PUBLISHED.with(|log| log.borrow_mut().push((event, version)));
}

/// 取走本线程记下的发布记录（测试用）。
#[cfg(test)]
pub(crate) fn take_published() -> Vec<(&'static str, u64)> {
    PUBLISHED.with(|log| std::mem::take(&mut *log.borrow_mut()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn outcome() -> SyncOutcome {
        SyncOutcome {
            new: vec!["a".into()],
            ..SyncOutcome::default()
        }
    }

    #[test]
    fn every_publish_bumps_the_version_by_exactly_one() {
        take_published();
        let before = catalog_version();
        let status = McpChange::ServerStatus {
            server_id: "s1",
            name: "fs",
            status: McpServerStatus::Idle,
            last_error: None,
        };
        let first = publish(status);
        assert_eq!(first, before + CATALOG_VERSION_STEP);
        let synced = outcome();
        let second = publish(McpChange::Catalog {
            server_id: "s1",
            outcome: &synced,
        });
        assert_eq!(second, first + CATALOG_VERSION_STEP);
        assert_eq!(catalog_version(), second);
        assert_eq!(
            take_published(),
            vec![(MCP_SERVER_STATUS, first), (MCP_CATALOG_CHANGED, second)]
        );
    }

    #[test]
    fn reading_the_version_does_not_bump_it() {
        take_published();
        let before = catalog_version();
        assert_eq!(catalog_version(), before);
        assert_eq!(take_published(), vec![]);
    }

    #[test]
    fn change_kinds_map_to_the_existing_event_names() {
        let synced = outcome();
        let catalog = McpChange::Catalog {
            server_id: "s",
            outcome: &synced,
        };
        assert_eq!(catalog.event(), MCP_CATALOG_CHANGED);
        let status = McpChange::ServerStatus {
            server_id: "s",
            name: "n",
            status: McpServerStatus::Ready,
            last_error: None,
        };
        assert_eq!(status.event(), MCP_SERVER_STATUS);
    }
}
