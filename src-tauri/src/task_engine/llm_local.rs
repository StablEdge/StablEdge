//! llm 节点在本地模型核心形态（没有 DAB）下的推理：经 sidecar 代发通道调
//! `POST /api/v1/agent/flow-llm/generate`（`python/app/api/agent/flow_llm_routes.py`），与前端
//! `flow/nodes/runners/llmLocal.ts` 同一条路由、同一份请求体。
//!
//! sidecar 用本机租约经进程内核心推理，一次回整段正文；宿主这侧不碰凭据 broker（P-004：本地形态
//! 没有登录会话，去要租约只会得到 `CREDENTIAL_NOT_AUTHENTICATED`）。没有额度快照，`quota` 为空。

use serde_json::Value;

use super::llm_constants::{frames, LOCAL_LLM_PATH};
use super::llm_stream::{LlmFailure, LlmReply};
use crate::commands::sidecar::{
    sidecar_json_request_inner, SidecarJsonRequest, SidecarProxyHeader,
};
use crate::state::AppState;

const CONTENT_TYPE_HEADER: &str = "Content-Type";
const CONTENT_TYPE_JSON: &str = "application/json";
const METHOD_POST: &str = "POST";
const ENVELOPE_DATA: &str = "data";
const RESPONSE_CONTENT: &str = "content";
/// 凭据类错误码的公共前缀（`credentials/lease.rs` 的 wire code）。
const CREDENTIAL_CODE_PREFIX: &str = "CREDENTIAL_";

/// sidecar 响应 → 结果（纯函数，单测用）。成功信封取 `data.content`，失败信封取 `code` / `error`。
pub(super) fn reply_of(status: u16, raw: &str) -> Result<LlmReply, LlmFailure> {
    let body: Value = serde_json::from_str(raw).unwrap_or(Value::Null);
    let content = body
        .get(ENVELOPE_DATA)
        .and_then(|data| data.get(RESPONSE_CONTENT))
        .and_then(Value::as_str);
    if let (true, Some(text)) = ((200..300).contains(&status), content) {
        return Ok(LlmReply {
            text: text.to_string(),
            ..LlmReply::default()
        });
    }
    let text = |field: &str| body.get(field).and_then(Value::as_str).unwrap_or_default();
    let code = text(frames::CODE);
    let message = match text(frames::ERROR_TEXT) {
        "" => text(frames::MESSAGE),
        found => found,
    };
    let detail = match (code, message) {
        ("", "") => format!("HTTP {status}"),
        ("", message) => message.to_string(),
        (code, message) => format!("{code}: {message}"),
    };
    if code.starts_with(CREDENTIAL_CODE_PREFIX) {
        Err(LlmFailure::Auth(detail))
    } else {
        Err(LlmFailure::Failed(detail))
    }
}

/// 发一次请求，等整段正文。
pub(super) async fn generate(state: &AppState, body: &Value) -> Result<LlmReply, LlmFailure> {
    let request = SidecarJsonRequest {
        method: METHOD_POST.into(),
        path: LOCAL_LLM_PATH.into(),
        body: Some(body.to_string()),
        headers: vec![SidecarProxyHeader {
            name: CONTENT_TYPE_HEADER.into(),
            value: CONTENT_TYPE_JSON.into(),
        }],
    };
    let response = sidecar_json_request_inner(state, request)
        .await
        .map_err(|error| LlmFailure::Failed(format!("{}: {}", error.code, error.message)))?;
    reply_of(response.status, &response.body)
}

#[cfg(test)]
#[path = "llm_local_tests.rs"]
mod tests;
