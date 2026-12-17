//! 收件箱计数帧 `inbox.changed`（系统通知方案 D9，配对方案 §6.23）：宿主推给在线手机的待办件数与渠道
//! 等批准件数，两种模式都由宿主推（图形版前端不参与）。
//!
//! - 谁来叫醒：待接入有变化（`issues::intake::runtime::announce`）、渠道待批准账本变了
//!   （`channel::service`）、手机上下线（[`super::service::emit_devices_changed`]）都调 [`kick`]；
//! - 推什么：`{cursor, todos, channel_peers}`。`cursor` 每条连接从 1 起逐条加一（重连重数）；
//!   `todos` 不含折叠不提醒的（同角标），`channel_peers` 是待批准条数；
//! - 什么时候推：连上后先等 [`MIN_INTERVAL`]（让快照先到）推第一条；之后件数变了才推，同一台手机两条之间
//!   至少隔 [`MIN_INTERVAL`]，期间的变化合成一条。
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex, Once};
use std::time::{Duration, Instant};

use serde::Serialize;
use tokio::sync::Notify;

use super::protocol::{types, Frame};
use super::service::SERVICE;
use crate::issues::intake::types::IntakeListing;

/// 同一台手机两条 `inbox.changed` 之间至少隔这么久（连上后第一条也等这么久）。
const MIN_INTERVAL: Duration = Duration::from_secs(1);

/// `inbox.changed` 的帧体（不含 `cursor`）。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
pub(super) struct Counts {
    pub todos: u32,
    pub channel_peers: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
struct Body {
    cursor: u64,
    #[serde(flatten)]
    counts: Counts,
}

/// 一台在线手机这条连接上推到哪了。
#[derive(Debug)]
struct Device {
    conn_id: u64,
    cursor: u64,
    sent: Option<Counts>,
    /// 上一条推出（或连上）的时刻。
    at: Instant,
}

#[derive(Debug, Default)]
struct Watch {
    devices: HashMap<String, Device>,
}

impl Watch {
    /// 对齐在线连接：新连接（或重连换了 `conn_id`）从头数，下线的丢掉；返回还有没有在线手机。
    fn align(&mut self, online: &[(String, u64)], now: Instant) -> bool {
        self.devices.retain(|id, device| {
            online
                .iter()
                .any(|(on, conn)| on == id && *conn == device.conn_id)
        });
        for (id, conn_id) in online {
            self.devices.entry(id.clone()).or_insert(Device {
                conn_id: *conn_id,
                cursor: 0,
                sent: None,
                at: now,
            });
        }
        !self.devices.is_empty()
    }

    /// 按这一刻的件数排出要推的帧；还有没到间隔、等着推的，返回最短要等多久。
    fn plan(&mut self, counts: Counts, now: Instant) -> (Vec<(String, Body)>, Option<Duration>) {
        let mut out = Vec::new();
        let mut wait: Option<Duration> = None;
        for (id, device) in &mut self.devices {
            if device.sent == Some(counts) {
                continue;
            }
            let elapsed = now.saturating_duration_since(device.at);
            if elapsed < MIN_INTERVAL {
                let left = MIN_INTERVAL - elapsed;
                wait = Some(wait.map_or(left, |current| current.min(left)));
                continue;
            }
            device.cursor += 1;
            device.sent = Some(counts);
            device.at = now;
            out.push((
                id.clone(),
                Body {
                    cursor: device.cursor,
                    counts,
                },
            ));
        }
        (out, wait)
    }
}

static WATCH: LazyLock<Mutex<Watch>> = LazyLock::new(Mutex::default);
static KICK: LazyLock<Notify> = LazyLock::new(Notify::new);
static START: Once = Once::new();

/// 件数或在线手机可能变了：叫醒推送循环（第一次调用时起循环）。
pub(crate) fn kick() {
    START.call_once(|| {
        crate::runtime::spawn_background(run());
    });
    KICK.notify_one();
}

async fn run() {
    loop {
        KICK.notified().await;
        while let Some(wait) = flush().await {
            tokio::time::sleep(wait).await;
        }
    }
}

/// 推一轮；还有等着推的返回要等多久。
async fn flush() -> Option<Duration> {
    let online = SERVICE.online_conns();
    let has_devices = {
        let mut watch = WATCH.lock().unwrap_or_else(|e| e.into_inner());
        watch.align(&online, Instant::now())
    };
    if !has_devices {
        return None;
    }
    let counts = counts().await?;
    let (frames, wait) = {
        let mut watch = WATCH.lock().unwrap_or_else(|e| e.into_inner());
        watch.plan(counts, Instant::now())
    };
    for (device_id, body) in frames {
        let body = serde_json::to_value(body).unwrap_or_default();
        SERVICE.push(Some(&device_id), &Frame::new(types::INBOX_CHANGED, body));
    }
    wait
}

/// 待处理的待接入列表（含折叠的；阻塞，读 user 库）。宿主没就绪或读失败时 `None`。
pub(super) fn pending_listing() -> Option<IntakeListing> {
    let state = crate::host::try_app_state()?;
    let conn = crate::issues::store::open(&state.user_root())
        .map_err(|error| tracing::debug!(%error, "mobile inbox: open failed"))
        .ok()?;
    crate::issues::intake::service::listing(&conn, true)
        .map_err(|error| tracing::debug!(?error, "mobile inbox: listing failed"))
        .ok()
}

async fn counts() -> Option<Counts> {
    let state = crate::host::try_app_state()?;
    let listing = crate::runtime::spawn_blocking(pending_listing)
        .await
        .ok()??;
    let peers = state.channel.pending_peers().await.len();
    Some(Counts {
        todos: listing
            .pending_count
            .saturating_sub(listing.quiet_pending_count),
        channel_peers: u32::try_from(peers).unwrap_or(u32::MAX),
    })
}

#[cfg(test)]
#[path = "inbox_watch_tests.rs"]
mod tests;
