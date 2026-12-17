//! sidecar 域 Tauri 命令。
//!
//! 本模块暴露 sidecar 生命周期邻近命令：快照查询、P3-1 的受控重试，以及
//! 前端 UI -> sidecar JSON / multipart 调用的 Host 代发通道。
//!
//! ## `sidecar_lifecycle_state`（P1-2 评审修正引入）
//!
//! 配套 `sidecar_ready` / `sidecar_failed` 事件使用：Tauri 事件是"瞬时"的，
//! 前端冷启动时 `listen` 很可能晚于宿主 `emit`，单纯依赖事件流会漏消息。
//! 本命令返回 `AppState::sidecar_lifecycle` 的当前快照，供前端在完成 `listen`
//! 注册后立刻补读一次，把"事件流"+"状态快照"合并成闭环。
//!
//! 返回形状见 `state::SidecarLifecycle`（tagged union：
//! `{ status: "unknown" | "ready" | "failed", ... }`）。

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::commands::agent::constants::sidecar_codes;
use crate::commands::error::{CommandResult, SerializableError};
use crate::sidecar::{SidecarHttp, SidecarHttpError, SidecarResponse};
use crate::state::{
    start_sidecar_runtime, AppState, ScopeIdentity, SidecarLifecycle, SidecarStartContext,
};

// Tauri command 只在 GUI 宿主编译；代发主体与重启流程常驻，终端桥与账号切换直接调。
#[cfg(feature = "gui")]
mod command;
mod host_only;
#[cfg(feature = "gui")]
mod multipart;
mod validate;
#[cfg(feature = "gui")]
pub use command::*;
use validate::{
    normalize_forwarded_header, parse_sidecar_proxy_method, validate_sidecar_proxy_path,
    HEADER_CONTENT_TYPE,
};
#[cfg(feature = "gui")]
use validate::{validate_filename, validate_kb_upload_path};

const SIDECAR_PROXY_TIMEOUT_SECS: u64 = 120;
/// 代发通道是 JSON 通道：前端没给类型时按 JSON 发。
const DEFAULT_BODY_CONTENT_TYPE: &str = "application/json";
const MULTIPART_FIELD_FILE: &str = "file";
const MULTIPART_FIELD_PATH: &str = "path";
/// sidecar `app/scope_guard.py` 的错误码字面量（该侧同名常量为唯一定义点）。
const SCOPE_NOT_PUSHED_MARKER: &str = "SCOPE_NOT_PUSHED";

#[derive(Debug, Clone, Deserialize, Type)]
pub struct SidecarProxyHeader {
    pub name: String,
    pub value: String,
}

#[derive(Debug, Clone, Deserialize, Type)]
pub struct SidecarJsonRequest {
    pub method: String,
    pub path: String,
    pub body: Option<String>,
    pub headers: Vec<SidecarProxyHeader>,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SidecarJsonResponse {
    pub status: u16,
    pub content_type: String,
    pub body: String,
}

#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SidecarKbUploadRequest {
    pub filename: String,
    pub path: String,
    pub content_base64: String,
}

/// [`sidecar_json_request`] 的主体（不带 tauri 类型，终端桥直接调）。
pub async fn sidecar_json_request_inner(
    state: &AppState,
    request: SidecarJsonRequest,
) -> CommandResult<SidecarJsonResponse> {
    let generation = current_sidecar_generation(state).await?;
    let method = parse_sidecar_proxy_method(&request.method)?;
    validate_sidecar_proxy_path(&request.path)?;

    let client = sidecar_proxy_client(generation);
    let first = send_sidecar_json(&client, &method, &request).await?;
    if !is_scope_not_pushed(&first) {
        return Ok(first);
    }

    tracing::warn!(
        "sidecar reported SCOPE_NOT_PUSHED for {}; resyncing scope",
        request.path
    );
    let resynced = crate::state::resync_sidecar_scope(
        generation,
        &state.user_config,
        &state.user_root(),
        &ScopeIdentity::from_state(state),
    )
    .await;
    if !resynced {
        return Ok(first);
    }

    send_sidecar_json(&client, &method, &request).await
}

/// 发一次代发请求。抽出来是因为 scope 自愈要在补推后**原样重放**同一请求，
/// 而请求 builder 在 `send()` 时被消费。代发从不带宿主专用标记（见 `host_only`）。
async fn send_sidecar_json(
    client: &SidecarHttp,
    method: &reqwest::Method,
    request: &SidecarJsonRequest,
) -> CommandResult<SidecarJsonResponse> {
    let mut builder = client.request(method.clone(), request.path.as_str());
    let mut content_type = None;
    for header in &request.headers {
        match normalize_forwarded_header(&header.name, &header.value) {
            Some((HEADER_CONTENT_TYPE, value)) => content_type = Some(value),
            Some((name, value)) => builder = builder.header(name, value),
            None => {}
        }
    }
    if let Some(body) = request.body.as_deref() {
        let content_type = content_type.as_deref().unwrap_or(DEFAULT_BODY_CONTENT_TYPE);
        builder = builder.body(content_type, body.as_bytes().to_vec());
    }

    let resp = builder.send().await.map_err(sidecar_proxy_transport_err)?;
    sidecar_proxy_response(resp).await
}

/// 判定响应是否是 sidecar 的「scope 未推送」拒绝。
///
/// 先做子串预筛再解析：代发通道也搬对话历史、知识库树这类大响应体，不能给每条
/// 响应都加一次 JSON 解析；而解析确认信封形状又能挡住正文里恰好出现同名字符串
/// （错误码文案、诊断清单）时的误判——误判的代价是一次多余的补推与重放。
fn is_scope_not_pushed(resp: &SidecarJsonResponse) -> bool {
    if !resp.body.contains(SCOPE_NOT_PUSHED_MARKER) {
        return false;
    }
    let Ok(envelope) = serde_json::from_str::<serde_json::Value>(&resp.body) else {
        return false;
    };
    if envelope.get("success").and_then(|v| v.as_bool()) != Some(false) {
        return false;
    }
    let starts_with_marker = |field: &str| {
        envelope
            .get(field)
            .and_then(|v| v.as_str())
            .map(|text| text.trim_start().starts_with(SCOPE_NOT_PUSHED_MARKER))
            .unwrap_or(false)
    };
    // `code` 是 P5 结构化错误落地后的位置，当前 sidecar 只填 `error` 文案。
    starts_with_marker("error") || starts_with_marker("code")
}

pub(crate) async fn restart_sidecar(state: &AppState) -> SidecarLifecycle {
    restart_with(state, None).await
}

/// 崩溃后的第 `attempt` 次自动重启（调用方已持 `sidecar_lifecycle_lock`）。
pub(crate) async fn restart_sidecar_after_crash(
    state: &AppState,
    attempt: u32,
) -> SidecarLifecycle {
    restart_with(state, Some(attempt)).await
}

async fn restart_with(state: &AppState, restart_attempt: Option<u32>) -> SidecarLifecycle {
    if let Some(mut manager) = state.sidecar_manager.write().await.take() {
        manager.stop().await;
    }

    let scope = state.account_scope.snapshot();
    start_sidecar_runtime(SidecarStartContext {
        sidecar_generation: state.sidecar_generation.clone(),
        sidecar_mgr_handle: state.sidecar_manager.clone(),
        lifecycle_handle: state.sidecar_lifecycle.clone(),
        user_config: state.user_config.clone(),
        user_root: scope.user_root,
        security_port: state.security_port,
        identity: ScopeIdentity::from_state(state),
        sidecar_pid: state.sidecar_pid.clone(),
        plugin_broker_token: state.plugin_manager.broker_token(),
        restart_attempt,
    })
    .await
}

async fn current_sidecar_generation(state: &AppState) -> CommandResult<u64> {
    let p = state.sidecar_generation.read().await;
    p.ok_or_else(|| {
        SerializableError::retryable(sidecar_codes::OP_FAILED, "Sidecar 尚未就绪，请稍候")
    })
}

/// 代发请求经私有管道发往第 `generation` 代 sidecar，超时按请求设。
fn sidecar_proxy_client(generation: u64) -> SidecarHttp {
    SidecarHttp::with_timeout(std::time::Duration::from_secs(SIDECAR_PROXY_TIMEOUT_SECS))
        .pinned(generation)
}

/// 管道层失败。sidecar 在请求途中换了代（`PIPE_PEER_GONE`）时标可重试：前端重发一次就会落到新代际上。
fn sidecar_proxy_transport_err(e: SidecarHttpError) -> SerializableError {
    let message = format!("sidecar_proxy.transport: {e}");
    if e.code() == crate::ipc::sidecar_pipe_codes::PEER_GONE {
        SerializableError::retryable(sidecar_codes::OP_FAILED, message)
    } else {
        SerializableError::new(sidecar_codes::OP_FAILED, message)
    }
}

async fn sidecar_proxy_response(resp: SidecarResponse) -> CommandResult<SidecarJsonResponse> {
    let status = resp.status().as_u16();
    let content_type = resp
        .header(reqwest::header::CONTENT_TYPE.as_str())
        .unwrap_or_default()
        .to_string();
    let body = resp.text().await.map_err(|e| {
        SerializableError::new(
            sidecar_codes::OP_FAILED,
            format!("sidecar_proxy.read_body: {e}"),
        )
    })?;

    Ok(SidecarJsonResponse {
        status,
        content_type,
        body,
    })
}

#[cfg(test)]
#[path = "sidecar_tests.rs"]
mod tests;
