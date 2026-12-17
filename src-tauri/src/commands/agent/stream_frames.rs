//! `agent_send_message` 转发前对帧的处理：补 `stream_id` / `stream_thread_id`、识别终止帧、
//! 把 sidecar 的 HTTP 错误转成错误帧，以及宿主自合成的 aborted done / 断流错误帧。

use super::constants::sse;
use super::helpers::inject_stream_identity;

const UPSTREAM_DISCONNECT_CODE: &str = "UPSTREAM_DISCONNECT";

pub(super) fn prepare_forward_event(
    event: serde_json::Value,
    stream_id: &str,
    thread_id: &str,
) -> (serde_json::Value, bool) {
    let event = inject_stream_identity(event, stream_id, thread_id);
    let ty = event.get(sse::TYPE_FIELD).and_then(|value| value.as_str());
    let terminal = ty == Some(sse::DONE_TYPE) || ty == Some(sse::ERROR_TYPE);
    (event, terminal)
}

pub(super) fn abort_done_event(stream_id: &str, thread_id: &str) -> serde_json::Value {
    let event = serde_json::json!({
        sse::TYPE_FIELD: sse::DONE_TYPE,
        sse::REASON_FIELD: sse::ABORTED_REASON,
    });
    inject_stream_identity(event, stream_id, thread_id)
}

pub(super) fn stream_error_event(
    stream_id: &str,
    thread_id: &str,
    message: &str,
) -> serde_json::Value {
    let event = serde_json::json!({
        sse::TYPE_FIELD: sse::ERROR_TYPE,
        sse::MESSAGE_FIELD: message,
        "code": UPSTREAM_DISCONNECT_CODE,
        "retryable": true,
    });
    inject_stream_identity(event, stream_id, thread_id)
}

pub(super) fn sidecar_http_error_event(
    status: u16,
    body: &[u8],
    stream_id: &str,
    thread_id: &str,
) -> serde_json::Value {
    let root = serde_json::from_slice::<serde_json::Value>(body).unwrap_or_default();
    let detail = root.get("detail").unwrap_or(&root);
    let metadata = detail.as_object().or_else(|| root.as_object());
    let readable = metadata
        .and_then(|value| value.get("message").or_else(|| value.get("detail")))
        .and_then(|value| value.as_str())
        .or_else(|| detail.as_str())
        .unwrap_or("Sidecar 请求失败");

    let mut event = serde_json::json!({
        "type": sse::ERROR_TYPE,
        "status": status,
        "message": readable,
        "detail": readable,
    });
    if let (Some(target), Some(source)) = (event.as_object_mut(), metadata) {
        for key in [
            "category",
            "code",
            "request_id",
            "requestId",
            "attempt_id",
            "attemptId",
            "retryable",
            "upstream_service",
            "upstream_http_status",
            "upstream_trace_id",
            "upstream_request_id",
            "recoverable",
            "recovery_action",
            "phase",
        ] {
            if let Some(value) = source.get(key) {
                target.insert(key.to_string(), value.clone());
            }
        }
    }
    inject_stream_identity(event, stream_id, thread_id)
}
