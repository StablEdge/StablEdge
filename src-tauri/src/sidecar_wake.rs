//! 系统唤醒 / 时钟跳变后通知 sidecar 断开卡住的模型流（0.4.6-2）。
//!
//! 挂起前的流式连接恢复后多半已经死了，sidecar 却要等流式读超时（60s）才重试。宿主在
//! [`crate::plugin_resume`] 每次恢复任务的开头调这里，sidecar 给在读的流一个宽限期，到点仍一行
//! 没收到的按读超时断开，走现有重试（`python/app/llm/proxy/stall_watch.py`）。
//!
//! 放在插件恢复的提前返回之前：纯终端宿主默认不开插件，也照样通知。sidecar 没起、已换代都只记
//! debug，这只是加速，不影响正确性。

use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use tokio::sync::RwLock;

use crate::commands::agent::constants::sidecar_routes;
use crate::sidecar::SidecarHttp;

/// 通知只是加速，sidecar 卡住也不能拖住恢复任务。
const NOTIFY_TIMEOUT: Duration = Duration::from_secs(3);

/// 一次唤醒信号：来源（`clock_gap` / `runtime_resumed`）和观察到的墙钟跳变，sidecar 只记日志。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WakeNotice {
    pub source: &'static str,
    pub gap_ms: u64,
}

/// 发通知要读的宿主状态（当前 sidecar 代际），和 `AppState` 里是同一份 `Arc`。
#[derive(Clone)]
pub struct SidecarWake {
    generation: Arc<RwLock<Option<u64>>>,
}

impl SidecarWake {
    pub fn new(generation: Arc<RwLock<Option<u64>>>) -> Self {
        Self { generation }
    }

    /// 发一次通知；失败只记 debug，不返回错误。
    pub async fn notify(&self, notice: WakeNotice) {
        match self.send(notice).await {
            Ok(watching) => tracing::info!(
                event = "sidecar_clock_gap_notice",
                source = notice.source,
                gap_ms = notice.gap_ms,
                watching,
                "notified sidecar to drop stalled model streams"
            ),
            Err(error) => tracing::debug!(
                source = notice.source,
                %error,
                "clock-gap notice to sidecar skipped"
            ),
        }
    }

    async fn send(&self, notice: WakeNotice) -> Result<u64, String> {
        let generation = (*self.generation.read().await).ok_or("sidecar not ready")?;
        let body: serde_json::Value = SidecarHttp::with_timeout(NOTIFY_TIMEOUT)
            .pinned(generation)
            .host_internal()
            .post(sidecar_routes::RUNTIME_CLOCK_GAP)
            .json(&payload(notice, now_ms()))
            .send()
            .await
            .map_err(|error| format!("transport: {error}"))?
            .error_for_status()
            .map_err(|error| format!("status: {error}"))?
            .json()
            .await
            .map_err(|error| format!("parse: {error}"))?;
        Ok(watching(&body))
    }
}

pub(crate) fn payload(notice: WakeNotice, detected_at_ms: u64) -> serde_json::Value {
    serde_json::json!({
        "gap_ms": notice.gap_ms,
        "detected_at_ms": detected_at_ms,
        "source": notice.source,
    })
}

fn watching(body: &serde_json::Value) -> u64 {
    body.pointer("/data/watching")
        .and_then(serde_json::Value::as_u64)
        .unwrap_or_default()
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| u64::try_from(elapsed.as_millis()).unwrap_or(u64::MAX))
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn payload_matches_the_sidecar_request_model() {
        let notice = WakeNotice {
            source: "clock_gap",
            gap_ms: 30_000,
        };
        assert_eq!(
            payload(notice, 7),
            serde_json::json!({"gap_ms": 30_000, "detected_at_ms": 7, "source": "clock_gap"})
        );
    }

    #[test]
    fn watching_reads_the_envelope_and_defaults_to_zero() {
        let body = serde_json::json!({"success": true, "data": {"watching": 2}});
        assert_eq!(watching(&body), 2);
        assert_eq!(watching(&serde_json::json!({})), 0);
    }

    #[tokio::test]
    async fn notify_without_a_sidecar_is_a_quiet_no_op() {
        let wake = SidecarWake::new(Arc::new(RwLock::new(None)));
        let notice = WakeNotice {
            source: "runtime_resumed",
            gap_ms: 0,
        };
        assert_eq!(
            wake.send(notice).await,
            Err("sidecar not ready".to_string())
        );
        wake.notify(notice).await;
    }
}
