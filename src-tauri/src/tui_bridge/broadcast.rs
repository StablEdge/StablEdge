//! 发给所有已认证连接的推送（`update_policy`、专注的 `focus_status` / `focus_stopped` 等）。
//!
//! 只是一个进程级 tokio broadcast：发的一方不用知道有哪些连接，连接认证后各自订阅、
//! 断开时随转发任务一起退订。没人订阅时发出去就丢了，这正是想要的（没终端在看就不用提示）。

use std::sync::OnceLock;

use serde_json::Value;
use tokio::sync::{broadcast, mpsc};

use super::protocol::event_line;

/// 广播队列长度。原先是 16（推送很稀）；专注模式下多个目标、
/// 每秒一帧，丢失、增删、限速、每轮计数都会推 `focus_status`，短时间里能攒出几十条，
/// 16 条容易让慢连接 `Lagged` 丢掉状态。慢连接落后时仍是丢旧的，不影响后面的。
const CHANNEL_CAPACITY: usize = 256;

static CHANNEL: OnceLock<broadcast::Sender<String>> = OnceLock::new();

fn sender() -> &'static broadcast::Sender<String> {
    CHANNEL.get_or_init(|| broadcast::channel(CHANNEL_CAPACITY).0)
}

/// 订阅之后发的推送（已经是完整的一行事件 JSON）。
pub(super) fn subscribe() -> broadcast::Receiver<String> {
    sender().subscribe()
}

/// 现在有没有已认证连接在听（推送要先查一遍宿主状态时，没人听就省掉）。
pub(super) fn has_subscribers() -> bool {
    sender().receiver_count() > 0
}

/// 发一条推送给所有连接；返回收到的连接数（没人订阅时是 0）。
pub(super) fn publish(event: &str, data: Value) -> usize {
    sender().send(event_line(event, data)).unwrap_or(0)
}

/// 把广播转进一条连接的写队列，直到广播关了或连接的写队列关了。
pub(super) async fn forward(
    mut rx: broadcast::Receiver<String>,
    out: mpsc::UnboundedSender<String>,
) {
    loop {
        match rx.recv().await {
            Ok(line) => {
                if out.send(line).is_err() {
                    break;
                }
            }
            Err(broadcast::error::RecvError::Lagged(_)) => continue,
            Err(broadcast::error::RecvError::Closed) => break,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 只在本测试里发的事件名（别的测试不会发它，收到的就是这里发的那条）。
    const TEST_EVENT: &str = "broadcast_test_event";

    #[test]
    fn published_events_reach_every_subscriber_as_event_lines() {
        let mut first = subscribe();
        let mut second = subscribe();
        assert!(publish(TEST_EVENT, serde_json::json!({})) >= 2);
        for rx in [&mut first, &mut second] {
            let line = rx.try_recv().expect("subscriber gets the event");
            let parsed: Value = serde_json::from_str(&line).unwrap();
            assert_eq!(parsed["event"], TEST_EVENT);
            assert!(parsed.get("id").is_none());
        }
    }

    #[tokio::test]
    async fn forward_stops_when_the_connection_queue_closes() {
        let rx = subscribe();
        let (out, out_rx) = mpsc::unbounded_channel::<String>();
        drop(out_rx);
        let task = tokio::spawn(forward(rx, out));
        publish(TEST_EVENT, serde_json::json!({}));
        tokio::time::timeout(std::time::Duration::from_secs(5), task)
            .await
            .expect("forwarder exits after the queue closes")
            .unwrap();
    }
}
