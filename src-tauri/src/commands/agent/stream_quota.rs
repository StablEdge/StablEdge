//! 发流前在本地额度账本登记本轮（[`crate::governance::quota`]），失败时转成命令错误；
//! 流中 sidecar 发来的结算帧也在这里记账（[`settle_quota_frame`]）。
//!
//! 会话发送（`agent_send_message`）与渠道轮次（`headless`）共用，两边按同一口径计一次 agent turn。

use crate::commands::error::SerializableError;
use crate::governance::codes::{QUOTA_LEDGER_BUSY, QUOTA_REQUEST_INVALID};
use crate::governance::quota::{
    begin_local_request_async, consume_sidecar_settlement_event, ledger_error_code,
};
use crate::state::AppState;

use super::constants::sse;

/// 本轮在账本里记的额度项。
const TURN_CAPABILITY: &str = "agent.turn.daily";
const TURN_INVOCATION_KIND: &str = "agent_turn";
const TURN_UNITS: u32 = 1;
/// 发流时还没有服务端额度快照，账本先记这个占位，结算时由 sidecar 的结算事件回填。
const SNAPSHOT_REVISION_UNAVAILABLE: &str = "unavailable";

/// 解析调用方给的 quota_request_id（没给就新生成），在账本登记一条 pending，返回本轮的 request_id。
pub(crate) async fn begin_turn_quota(
    state: &AppState,
    requested_id: Option<&str>,
) -> Result<String, SerializableError> {
    let request_id = match requested_id {
        Some(value) => uuid::Uuid::parse_str(value)
            .map_err(|_| {
                SerializableError::new(QUOTA_REQUEST_INVALID, "quota_request_id must be a UUID")
            })?
            .to_string(),
        None => uuid::Uuid::new_v4().to_string(),
    };
    begin_local_request_async(
        state.user_root(),
        request_id.clone(),
        TURN_CAPABILITY,
        TURN_INVOCATION_KIND,
        TURN_UNITS,
        SNAPSHOT_REVISION_UNAVAILABLE,
    )
    .await
    .map_err(ledger_command_error)?;
    Ok(request_id)
}

/// sidecar 的额度结算帧：在账本里结算（被拒只记日志），返回 `true` 表示这一帧已消费、不再转发。
pub(crate) fn settle_quota_frame(
    state: &AppState,
    quota_request_id: &str,
    event: &serde_json::Value,
) -> bool {
    if event
        .get(sse::TYPE_FIELD)
        .and_then(serde_json::Value::as_str)
        != Some(sse::QUOTA_SETTLEMENT_TYPE)
    {
        return false;
    }
    let root = state.user_root();
    if let Err(error) = consume_sidecar_settlement_event(&root, quota_request_id, event) {
        tracing::warn!(
            quota_request_id = %quota_request_id,
            error = %error,
            "Rejected quota settlement from Agent Sidecar"
        );
    }
    true
}

/// 账本失败的命令错误：码取错误文本的前缀。撞锁可重试——账本没有写入、本轮没有发出，
/// 而且按 request_id 幂等，前端整体重发是安全的；其他失败不可重试。
fn ledger_command_error(error: String) -> SerializableError {
    let code = ledger_error_code(&error).to_string();
    if code == QUOTA_LEDGER_BUSY {
        SerializableError::retryable(code, error)
    } else {
        SerializableError::new(code, error)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::governance::codes::QUOTA_LEDGER_ERROR;

    #[test]
    fn ledger_busy_is_retryable() {
        let error = ledger_command_error(format!("{QUOTA_LEDGER_BUSY}: database is locked"));
        assert_eq!(error.code, QUOTA_LEDGER_BUSY);
        assert!(error.retryable);
    }

    #[test]
    fn other_ledger_failures_are_not_retryable() {
        let bare = ledger_command_error("disk I/O error".to_string());
        assert_eq!(bare.code, QUOTA_LEDGER_ERROR);
        assert!(!bare.retryable);
        let reused = ledger_command_error("IDEMPOTENCY_KEY_REUSED: payload changed".to_string());
        assert_eq!(reused.code, "IDEMPOTENCY_KEY_REUSED");
        assert!(!reused.retryable);
    }
}
