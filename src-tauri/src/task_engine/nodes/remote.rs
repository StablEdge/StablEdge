//! remote：把文本发到远端控制已放行会话（同 `task/runners/remote.ts` + 图形版命令
//! `channel_send_text`：同一个 [`outbound_text::deliver_proactive`]）。
//!
//! 正文 = 解析后的 `body` 去空白，空了用上游 `input`（字符串原样，其余紧凑 JSON）。provider / 账号 /
//! 会话缺一个 → `runner.remoteNotConfigured`；没内容 → `runner.remoteEmpty`。发送失败让节点失败
//! （码取 `CHANNEL_SEND_*`，带渠道方自己的码），不像 notify 那样尽力而为：这条边的意义就是把数据送出去。

use serde_json::Value;

use super::{error_text, host_state, mismatch, outputs};
use crate::channel::config::{ConnectorProvider, CHANNEL_CONFIG_INVALID};
use crate::channel::outbound_text::{self, SendFailure};
use crate::commands::task_storage::types::TaskNode;
use crate::task_engine::constants::{ports, LOG_LEVEL_INFO};
use crate::task_engine::registry::{NodeCall, NodeError, NodeFuture};
use crate::task_engine::template::{compact_json, resolve_string};
use crate::task_engine::text::{keys, params, RunText};

/// 上游 `input` 口的文本（同 `remote.ts` 的 `payloadText`）。
fn payload_text(value: Option<&Value>) -> String {
    match value {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(text)) => text.clone(),
        Some(other) => compact_json(Some(other)).unwrap_or_default(),
    }
}

/// 发送失败 → 节点失败文案。
fn failure_text(failure: SendFailure) -> RunText {
    match failure.provider_code {
        Some(provider_code) => RunText::new(keys::REMOTE_FAILED_DETAIL)
            .with(params::DETAIL, provider_code)
            .code(failure.code),
        None => RunText::new(keys::REMOTE_FAILED).code(failure.code),
    }
}

pub(crate) fn run(call: NodeCall<'_>) -> NodeFuture<'_> {
    Box::pin(async move {
        let TaskNode::Remote { config, .. } = call.node else {
            return Err(mismatch(&call));
        };
        let provider = config.provider.trim();
        let account_id = config.account_id.trim();
        let peer_id = config.peer_id.trim();
        let body = resolve_string(&config.body, call.outputs).map_err(NodeError::Failed)?;
        let text = match body.trim() {
            "" => payload_text(call.inputs.get(ports::INPUT))
                .trim()
                .to_string(),
            text => text.to_string(),
        };
        if provider.is_empty() || account_id.is_empty() || peer_id.is_empty() {
            return Err(NodeError::Failed(RunText::new(keys::REMOTE_NOT_CONFIGURED)));
        }
        if text.is_empty() {
            return Err(NodeError::Failed(RunText::new(keys::REMOTE_EMPTY)));
        }
        let Some(provider) = ConnectorProvider::from_slug(provider) else {
            return Err(NodeError::Failed(error_text(
                CHANNEL_CONFIG_INVALID,
                provider,
                &[CHANNEL_CONFIG_INVALID],
            )));
        };
        let state = host_state()?;
        let channel_config = crate::channel::commands_core::config(state).await;
        outbound_text::deliver_proactive(
            &state.channel,
            &channel_config,
            provider,
            account_id,
            peer_id,
            &text,
        )
        .await
        .map_err(|failure| NodeError::Failed(failure_text(failure)))?;
        call.log(LOG_LEVEL_INFO, &RunText::new(keys::REMOTE_SENT));
        Ok(outputs([(ports::TRIGGER, Value::Bool(true))]))
    })
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::channel::outbound_text::CHANNEL_SEND_REJECTED;

    #[test]
    fn payload_text_follows_the_gui_runner() {
        assert_eq!(payload_text(None), "");
        assert_eq!(payload_text(Some(&Value::Null)), "");
        assert_eq!(payload_text(Some(&json!("hi"))), "hi");
        assert_eq!(payload_text(Some(&json!({"a": 1}))), r#"{"a":1}"#);
    }

    #[test]
    fn failure_keeps_the_send_code_and_provider_code() {
        let text = failure_text(SendFailure {
            code: CHANNEL_SEND_REJECTED,
            provider_code: Some("99991663".into()),
        });
        let rendered = text.render();
        assert!(rendered.contains(keys::REMOTE_FAILED_DETAIL), "{rendered}");
        assert!(rendered.contains("99991663") && rendered.contains(CHANNEL_SEND_REJECTED));
        let plain = failure_text(SendFailure::from(CHANNEL_SEND_REJECTED)).render();
        assert!(plain.contains(keys::REMOTE_FAILED) && !plain.contains(params::DETAIL));
    }
}
