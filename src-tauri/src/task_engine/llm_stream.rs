//! llm 节点的流式请求（同 `flow/nodes/runners/llmStream.ts`）：DAB `POST …/llm/chat/stream`；
//! 本地模型核心形态见 [`super::llm_local`]。
//!
//! - 凭据每次向宿主 broker 现取租约（有效 token：企业上下文下是企业 token，DAB 推理要求 user /
//!   company / company_user 三个 UUID 齐全），不自己解析或缓存 token；401 时绑定原登录上下文再要
//!   一份重发一次，拿到的还是被拒那份就不再发；
//! - 请求头与图形版 `agentHeaders()` 一致：Bearer、`X-Client-Platform`、`X-Device-Id`；
//! - 帧：`delta` 正文、`done` 额度快照、`error` 失败；`error` 带 `USAGE_ACCOUNTING_UNAVAILABLE` 时内容
//!   已完整、只是用量没同步落账，按成功收（同图形版）；
//! - 额度快照原样保留（金额是十进制字符串），只交给节点写日志，不发 `account.quota_changed`。

use reqwest::StatusCode;
use serde_json::Value;

use super::llm_constants::{
    dab, frames, CONNECT_TIMEOUT, LEASE_MINIMUM_TTL_SECS, LEASE_RENEW_TTL_SECS, LLM_STREAM_PATH,
};
use crate::commands::file_manager::cloud_open::fetch::{
    CLIENT_PLATFORM, CLIENT_PLATFORM_HEADER, DEVICE_HEADER,
};
use crate::credentials::{password_change_report, CredentialLease, LeaseRequest, TokenScope};
use crate::state::AppState;

/// 正常收尾。
#[derive(Debug, Default, PartialEq)]
pub(crate) struct LlmReply {
    pub text: String,
    /// `done` 帧的额度快照（没有就是额度未知）。
    pub quota: Option<Value>,
    /// 收尾的是「用量未落账」错误帧（内容完整）。
    pub accounting_pending: bool,
}

/// 没有正常收尾。
#[derive(Debug, PartialEq)]
pub(crate) enum LlmFailure {
    /// 没登录、凭据被拒或不是企业上下文。
    Auth(String),
    /// 开流前就报用量未落账。
    AccountingUnavailable(String),
    /// 其余失败（HTTP、网络、错误帧）：原因原文。
    Failed(String),
}

/// 错误体 / 错误帧里的码与说明。
fn code_and_message(value: &Value) -> (String, String) {
    let text = |field: &str| value.get(field).and_then(Value::as_str).unwrap_or_default();
    let message = match text(frames::ERROR_TEXT) {
        "" => text(frames::MESSAGE),
        found => found,
    };
    (text(frames::CODE).to_string(), message.to_string())
}

fn joined(code: &str, message: &str) -> String {
    if code.is_empty() {
        message.to_string()
    } else {
        format!("{code}: {message}")
    }
}

/// 非 2xx 响应 → 失败（纯函数，单测用）。
pub(super) fn http_failure(status: u16, raw: &str) -> LlmFailure {
    let body: Value = serde_json::from_str(raw).unwrap_or(Value::Null);
    let (code, message) = match body.get(frames::DETAIL) {
        Some(Value::String(detail)) => (String::new(), detail.clone()),
        Some(detail) => code_and_message(detail),
        None => (String::new(), String::new()),
    };
    let detail = format!("HTTP {status} {}", joined(&code, &message));
    let detail = detail.trim().to_string();
    let enterprise =
        status == StatusCode::FORBIDDEN.as_u16() && message.contains(dab::ENTERPRISE_CONTEXT);
    if status == StatusCode::UNAUTHORIZED.as_u16() || enterprise {
        LlmFailure::Auth(detail)
    } else if code == dab::USAGE_ACCOUNTING_UNAVAILABLE {
        LlmFailure::AccountingUnavailable(detail)
    } else {
        LlmFailure::Failed(detail)
    }
}

/// 一帧并进结果；错误帧（用量未落账除外）回失败（纯函数，单测用）。
pub(super) fn absorb(reply: &mut LlmReply, event: &Value) -> Result<(), LlmFailure> {
    match event.get(frames::TYPE).and_then(Value::as_str) {
        Some(frames::DELTA) => {
            if let Some(delta) = event.get(frames::DELTA).and_then(Value::as_str) {
                reply.text.push_str(delta);
            }
        }
        Some(frames::DONE) => {
            reply.quota = event.get(frames::QUOTA).filter(|q| q.is_object()).cloned();
        }
        Some(frames::ERROR) => {
            let (code, message) = code_and_message(event);
            if code == dab::USAGE_ACCOUNTING_UNAVAILABLE {
                reply.accounting_pending = true;
            } else {
                return Err(LlmFailure::Failed(joined(&code, &message)));
            }
        }
        _ => {}
    }
    Ok(())
}

fn parse_line(line: &str) -> Option<Value> {
    let data = line.trim().strip_prefix(frames::DATA_PREFIX)?.trim();
    if data.is_empty() || data == frames::DONE_SENTINEL {
        return None;
    }
    serde_json::from_str::<Value>(data)
        .ok()
        .filter(Value::is_object)
}

/// 按行切 SSE（字节缓冲：一个汉字可能被切在两块里）。
#[derive(Default)]
pub(super) struct LineBuffer {
    pending: Vec<u8>,
}

impl LineBuffer {
    pub(super) fn push(&mut self, chunk: &[u8]) -> Vec<Value> {
        self.pending.extend_from_slice(chunk);
        let mut events = Vec::new();
        while let Some(end) = self.pending.iter().position(|b| *b == frames::LINE_FEED) {
            let line: Vec<u8> = self.pending.drain(..=end).collect();
            events.extend(parse_line(&String::from_utf8_lossy(&line)));
        }
        events
    }

    /// 流结束时剩下没换行的一段。
    pub(super) fn finish(&mut self) -> Option<Value> {
        let rest = std::mem::take(&mut self.pending);
        parse_line(&String::from_utf8_lossy(&rest))
    }
}

async fn lease(
    state: &AppState,
    auth_context_id: Option<String>,
    minimum_ttl_secs: i64,
) -> Result<CredentialLease, LlmFailure> {
    state
        .credential_broker
        .ensure_lease(LeaseRequest {
            auth_context_id,
            minimum_ttl_secs: Some(minimum_ttl_secs),
            scope: TokenScope::Effective,
            ..Default::default()
        })
        .await
        .map_err(|error| LlmFailure::Auth(error.to_string()))
}

fn network(error: reqwest::Error) -> LlmFailure {
    LlmFailure::Failed(error.without_url().to_string())
}

async fn post(
    client: &reqwest::Client,
    lease: &CredentialLease,
    body: &Value,
) -> Result<reqwest::Response, LlmFailure> {
    let base = lease.agent_backend_url.trim_end_matches('/');
    client
        .post(format!("{base}{LLM_STREAM_PATH}"))
        .bearer_auth(&lease.token)
        .header(CLIENT_PLATFORM_HEADER, CLIENT_PLATFORM)
        .header(DEVICE_HEADER, &lease.device_uuid)
        .json(body)
        .send()
        .await
        .map_err(network)
}

/// 发一次请求并读完整条流。不经 DAB 的形态改走 sidecar 本地核心（[`super::llm_local`]），不要租约。
pub(crate) async fn stream_chat(state: &AppState, body: &Value) -> Result<LlmReply, LlmFailure> {
    if !crate::flavor::caps::DAB_GATEWAY {
        return super::llm_local::generate(state, body).await;
    }
    let client = reqwest::Client::builder()
        .connect_timeout(CONNECT_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(network)?;
    let first = lease(state, None, LEASE_MINIMUM_TTL_SECS).await?;
    let mut response = post(&client, &first, body).await?;
    if response.status() == StatusCode::UNAUTHORIZED {
        // 绑定被拒那份的登录上下文：中途切了账号就明确失败，不落到新身份下重发。
        let renewed = lease(
            state,
            Some(first.auth_context_id.clone()),
            LEASE_RENEW_TTL_SECS,
        )
        .await?;
        if renewed.generation != first.generation || renewed.token != first.token {
            response = post(&client, &renewed, body).await?;
        }
    }
    let status = response.status().as_u16();
    if !response.status().is_success() {
        let raw = response.text().await.unwrap_or_default();
        if password_change_report::rejected(status, &raw) {
            return Err(LlmFailure::Auth(format!("HTTP {status}")));
        }
        return Err(http_failure(status, &raw));
    }
    let mut reply = LlmReply::default();
    let mut lines = LineBuffer::default();
    while let Some(chunk) = response.chunk().await.map_err(network)? {
        for event in lines.push(&chunk) {
            absorb(&mut reply, &event)?;
        }
    }
    if let Some(event) = lines.finish() {
        absorb(&mut reply, &event)?;
    }
    Ok(reply)
}

#[cfg(test)]
#[path = "llm_stream_tests.rs"]
mod tests;
