//! 把 Connector 写出来的一行文本读成生命周期状态。
//!
//! 单独成篇是因为这里守着一条边界：**Connector 是不可信的一侧**。它写在 stdout 上的任何
//! 东西都只是一个声明，Host 得决定其中哪些可以采信。这份取舍集中在
//! [`frame_state`] 与 [`lifecycle_state`] 两处，散回调用点就没人看得出它是有意为之。
use super::generated_frame::{ConnectorFrame, ConnectorFrameKind};
use super::generated_status::{ConnectorLifecycleState, ConnectorStatus};
use chrono::Utc;

pub(super) fn as_object(value: serde_json::Value) -> serde_json::Map<String, serde_json::Value> {
    match value {
        serde_json::Value::Object(map) => map,
        _ => serde_json::Map::new(),
    }
}

/// 一行 stdout → 它声明的状态，仅当这行确实是 `status` 帧。
///
/// 帧类型必须先对上：否则一条伪造的入站帧只要带个 `state` 字段，就能把启动握手顶成就绪。
pub(super) fn frame_state(line: &str) -> Option<String> {
    let frame = serde_json::from_str::<ConnectorFrame>(line.trim()).ok()?;
    if frame.kind != ConnectorFrameKind::Status {
        return None;
    }
    frame_state_value(&frame.payload)
}

pub(super) fn frame_state_value(payload: &serde_json::Value) -> Option<String> {
    payload
        .get("state")
        .and_then(serde_json::Value::as_str)
        .map(str::to_owned)
}

pub(super) fn frame_error_code(payload: &serde_json::Value) -> Option<String> {
    payload
        .get("error_code")
        .and_then(serde_json::Value::as_str)
        .map(str::to_owned)
}

/// Connector 报上来的运行期状态 → 生命周期状态。
///
/// 只接受"进程活着"的几种；`stopped` / `backoff` / `failed` 这类终止态由 Host 自己按
/// 进程事实判定（stop / EOF / try_wait），不能让子进程自称已停。
pub(super) fn lifecycle_state(state: String) -> Option<ConnectorLifecycleState> {
    match state.as_str() {
        "healthy" => Some(ConnectorLifecycleState::Healthy),
        "degraded" => Some(ConnectorLifecycleState::Degraded),
        _ => None,
    }
}

pub(super) fn crashed_status(attempt: i64, max_attempts: i64, code: &str) -> ConnectorStatus {
    let state = if attempt < max_attempts {
        ConnectorLifecycleState::Backoff
    } else {
        ConnectorLifecycleState::Failed
    };
    status(
        state,
        attempt,
        None,
        Some(code.to_owned()),
        attempt < max_attempts,
    )
}

pub(super) fn status(
    state: ConnectorLifecycleState,
    attempt: i64,
    pid: Option<String>,
    error_code: Option<String>,
    retryable: bool,
) -> ConnectorStatus {
    ConnectorStatus {
        schema_version: 1,
        state,
        attempt,
        pid,
        error_code,
        retryable,
        updated_at: Utc::now().timestamp_millis(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn readiness_only_accepts_a_status_frame() {
        let healthy = serde_json::json!({
            "schema_version": 1,
            "kind": "status",
            "payload": {"state": "healthy"}
        });
        assert_eq!(
            frame_state(&healthy.to_string()).as_deref(),
            Some("healthy")
        );
        // 入站帧不得被误读成就绪信号：否则一条伪造的首帧就能把状态顶成 healthy。
        let inbound = serde_json::json!({
            "schema_version": 1,
            "kind": "inbound",
            "payload": {"state": "healthy"}
        });
        assert!(frame_state(&inbound.to_string()).is_none());
        assert!(frame_state("not-json").is_none());
    }

    #[test]
    fn connector_cannot_declare_terminal_states_itself() {
        assert_eq!(
            lifecycle_state("healthy".to_owned()),
            Some(ConnectorLifecycleState::Healthy)
        );
        assert_eq!(
            lifecycle_state("degraded".to_owned()),
            Some(ConnectorLifecycleState::Degraded)
        );
        // 终止态只由 Host 按进程事实判定：一个卡住的子进程自称 stopped 不能让
        // Host 以为它已经退出、从而漏掉真正的回收。
        for claimed in ["stopped", "failed", "backoff", "disabled", "nonsense"] {
            assert_eq!(lifecycle_state(claimed.to_owned()), None);
        }
    }
}
