//! Agent / Sidecar 域跨子模块共享的内部 helper。
//!
//! 这些 helper 不暴露给 `commands::agent::` 之外——`pub(super)` 即可。
//! 包括：
//!
//! - [`sidecar_http_client`]：取带超时、钉在某一代的 sidecar 请求入口（经私有管道）。
//! - [`agent_step_err`] / [`agent_sidecar_unavailable`]：
//!   命令错误的统一构造（`<op>.<step>: <e>` 模板，retryable 由分支决定）。
//! - [`require_sidecar_agent`]：读 `sidecar_generation` 或返回"未就绪"错误。
//! - [`notify_sidecar_stream_cancel`] / [`emit_abort_done`]：流取消通知与 SSE
//!   终止事件 emit。
//! - [`inject_stream_identity`]：转发 SSE 帧时统一注入 stream_id / stream_thread_id。
//! - 流槽注销与 `StreamGuard`：见 `stream_release`。

use crate::commands::error::{CommandResult, SerializableError};
use crate::ipc::constants::events;
use crate::state::AppState;

use super::constants::{agent_codes, defaults, sidecar_routes, sse};

/// `agent_*` 域的子步骤错误构造 helper（`<op>.<step>: <e>` 模板，非 retryable）。
///
/// 本域所有 agent 域非 retryable 错误都走本 helper；"单飞保护拒绝" / "单步
/// 失败" 等在调用点通过不同的 `step` 名区分语义（如 `"request"` / `"parse"` /
/// `"ensure_credentials"`），`message` 由 `SerializableError` 的 `code` +
/// 文本联合识别。不再单独抽 `agent_op_err("<op>: <e>")` 版本——减少重复函数面。
pub(super) fn agent_step_err(
    op: &'static str,
    step: &'static str,
    e: impl std::fmt::Display,
) -> SerializableError {
    SerializableError::new(agent_codes::OP_FAILED, format!("{op}.{step}: {e}"))
}

/// `agent_*` 域的 "sidecar 尚未就绪" 错误（retryable = true）。
///
/// 短命的生命周期抖动，前端可做短重试。与 `skill_sync_from_sidecar` 在
/// sidecar 未注册 port 时标 retryable 同纪律（Step 9 先例）。
pub(super) fn agent_sidecar_unavailable(op: &'static str) -> SerializableError {
    SerializableError::retryable(
        agent_codes::OP_FAILED,
        format!("{op}: Sidecar 尚未就绪，请稍候"),
    )
}

/// 取发往 sidecar 第 `generation` 代的请求入口（换代后回 `PIPE_PEER_GONE`，不会错发给新进程）。
///
/// `timeout_secs = None` → 不设超时（供 SSE 长连接使用）。
pub(super) fn sidecar_http_client(
    generation: u64,
    timeout_secs: Option<u64>,
) -> crate::sidecar::SidecarHttp {
    crate::sidecar::SidecarHttp::new(timeout_secs.map(std::time::Duration::from_secs))
        .pinned(generation)
}

/// 读 `sidecar_generation` 或返回 "未就绪" 错误（agent 域）。
pub(super) async fn require_sidecar_agent(
    state: &AppState,
    op: &'static str,
) -> CommandResult<u64> {
    let p = state.sidecar_generation.read().await;
    p.ok_or_else(|| agent_sidecar_unavailable(op))
}

#[derive(serde::Serialize)]
struct CancelStreamRequest<'a> {
    thread_id: &'a str,
    stream_id: &'a str,
}

pub(super) async fn notify_sidecar_stream_cancel(
    generation: u64,
    thread_id: &str,
    stream_id: &str,
) {
    let client = sidecar_http_client(generation, Some(defaults::STREAM_CANCEL_TIMEOUT_SECS));
    let body = CancelStreamRequest {
        thread_id,
        stream_id,
    };
    match client
        .host_internal()
        .post(sidecar_routes::AGENT_CANCEL)
        .json(&body)
        .send()
        .await
    {
        Ok(resp) if resp.status().is_success() => tracing::info!(
            target: "stabledge::agent_abort",
            op = "notify_sidecar_stream_cancel",
            stream_id = stream_id,
            status = resp.status().as_u16(),
            "sidecar cancel acknowledged"
        ),
        Ok(resp) => tracing::warn!(
            target: "stabledge::agent_abort",
            op = "notify_sidecar_stream_cancel",
            stream_id = stream_id,
            status = resp.status().as_u16(),
            "sidecar cancel returned non-2xx"
        ),
        Err(e) => tracing::warn!(
            target: "stabledge::agent_abort",
            op = "notify_sidecar_stream_cancel",
            stream_id = stream_id,
            "sidecar cancel request failed: {}",
            e
        ),
    }
}

pub(super) fn emit_abort_done(stream_id: &str, thread_id: &str) {
    let _ = crate::host::emit(
        events::AGENT_STREAM,
        &super::stream_frames::abort_done_event(stream_id, thread_id),
    );
}

/// 宿主注入帧身份：`insert` 覆盖 sidecar 帧里可能自带的同名字段，以宿主为准。
pub(super) fn inject_stream_identity(
    mut event: serde_json::Value,
    stream_id: &str,
    thread_id: &str,
) -> serde_json::Value {
    if let serde_json::Value::Object(ref mut obj) = event {
        obj.insert(
            sse::STREAM_ID_FIELD.to_string(),
            serde_json::Value::String(stream_id.to_string()),
        );
        obj.insert(
            sse::STREAM_THREAD_ID_FIELD.to_string(),
            serde_json::Value::String(thread_id.to_string()),
        );
    }
    event
}

/// 从 SSE 字节缓冲里切出下一个**完整**帧，返回帧体（不含分隔符）。
///
/// 必须按字节缓冲、按完整帧解码。旧实现对每个 `bytes_stream` 块单独调
/// `String::from_utf8_lossy` 再拼字符串：一个 UTF-8 字符横跨两个块边界时，前半截
/// 和后半截各自被判为非法字节、各自替换成 U+FFFD，字符永久损毁。这不只是显示问题
/// ——损坏的文本会被前端落库，成为对话历史的一部分（实测一份 10KB 的工具输出里
/// `跨境电商` 变成了 `跨<?><?>电商`），并让下一轮重放的历史前缀与运行态不一致，
/// 触发 cache epoch 轮转。帧尾的分隔符是 ASCII，按它切开一定落在字符边界上。
pub(super) fn take_sse_frame(buffer: &mut Vec<u8>) -> Option<String> {
    let delimiter = sse::EVENT_DELIMITER.as_bytes();
    let end = buffer
        .windows(delimiter.len())
        .position(|window| window == delimiter)?;
    let frame = String::from_utf8_lossy(&buffer[..end]).into_owned();
    buffer.drain(..end + delimiter.len());
    Some(frame)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 分块边界劈开多字节字符时不得损坏它——这是整条转发链路的正确性底线。
    #[test]
    fn frames_survive_a_chunk_boundary_inside_a_character() {
        let payload = format!("data: {{\"text\":\"跨境电商\"}}{}", sse::EVENT_DELIMITER);
        let bytes = payload.as_bytes();
        // 在 `境`（3 字节）的中间劈开：旧实现在这里产出两个 U+FFFD。
        let split = payload.find('境').expect("locate the character") + 1;

        let mut buffer = Vec::new();
        buffer.extend_from_slice(&bytes[..split]);
        assert!(
            take_sse_frame(&mut buffer).is_none(),
            "半帧不该被当成完整帧"
        );
        buffer.extend_from_slice(&bytes[split..]);

        let frame = take_sse_frame(&mut buffer).expect("frame completes");
        assert_eq!(frame, payload.trim_end());
        assert!(!frame.contains('\u{fffd}'), "多字节字符被劈坏了: {frame}");
        assert!(buffer.is_empty());
    }

    /// 一个块里挤了多帧时要逐帧切净，尾部半帧留在缓冲里等下一块。
    #[test]
    fn multiple_frames_in_one_chunk_are_drained_in_order() {
        let mut buffer = Vec::new();
        buffer.extend_from_slice(b"data: 1\n\ndata: 2\n\ndata: 3");

        assert_eq!(take_sse_frame(&mut buffer).as_deref(), Some("data: 1"));
        assert_eq!(take_sse_frame(&mut buffer).as_deref(), Some("data: 2"));
        assert!(take_sse_frame(&mut buffer).is_none());
        assert_eq!(buffer, b"data: 3");
    }

    /// `agent_step_err` 的 message 模板是命令↔日志的契约（沿用 Step 10–12
    /// `<op>.<step>: <e>` 同模板）。
    #[test]
    fn error_message_format_is_stable() {
        let e1 = agent_step_err("agent_send_message", "request", "http error");
        assert_eq!(e1.code, agent_codes::OP_FAILED);
        assert_eq!(e1.message, "agent_send_message.request: http error");
        assert!(!e1.retryable);

        let e2 = agent_step_err(
            "agent_send_message",
            "single_flight",
            "已有一条 agent 流在进行中",
        );
        assert_eq!(e2.code, agent_codes::OP_FAILED);
        assert!(e2.message.starts_with("agent_send_message.single_flight:"));
        assert!(e2.message.contains("已有一条 agent 流在进行中"));
        assert!(!e2.retryable);
    }

    /// "Sidecar 尚未就绪" 分支必须 retryable = true（前端据此做短重试）。
    #[test]
    fn sidecar_unavailable_is_retryable() {
        let e = agent_sidecar_unavailable("agent_send_message");
        assert_eq!(e.code, agent_codes::OP_FAILED);
        assert!(e.retryable);
        assert!(e.message.contains("Sidecar 尚未就绪"));
    }
}
