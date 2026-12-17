//! 一次 `tools/call`（§8.4、§8.6）：自己发请求而不是用 rmcp 的 `call_tool`，为的是拿到本次的
//! progressToken 并打开「收到进度重置空闲计时」：
//!
//! - 空闲超时 = 服务器的 `toolTimeoutSec`，每收到一条匹配的进度通知重新计时；
//! - 总时长不超过 [`TOOL_CALL_MAX_TOTAL`]（与 `toolTimeoutSec` 上限一致），无论有没有进度；
//! - 超时由 rmcp 发 `notifications/cancelled`；任务被中止（取消 / sidecar 断开）时由
//!   [`AbandonGuard`] 补发，与 rmcp `call_tool` 的 cancel-on-drop 行为一致。
//!
//! 与 `call_tool` 的差别：MRTR `input_required` 与 Tasks `CreateTaskResult` 不驱动后续轮次，按协议错误
//! 返回（P1 的 elicitation 本来一律 decline，P3 接确认卡时再处理）。

use super::super::codes::{
    McpError, McpResult, LOCAL_MCP_INVALID_ARGUMENTS, LOCAL_MCP_PROTOCOL_ERROR,
    LOCAL_MCP_TOOL_TIMEOUT,
};
use super::super::constants::TOOL_CALL_MAX_TOTAL;
use super::connection::{service_error, Connection};
use super::progress::{ProgressRoutes, ProgressSlot};
use rmcp::model::{
    CallToolRequest, CallToolRequestParams, CancelledNotificationParam, ClientRequest,
    ProgressToken, RequestId, ServerResult,
};
use rmcp::service::PeerRequestOptions;
use rmcp::{Peer, RoleClient, ServiceError};
use serde_json::Value;
use std::time::Duration;

const ABANDON_REASON: &str = "request abandoned by the caller";
const UNSUPPORTED_RESULT: &str =
    "server answered tools/call with input_required or a task, which is not supported yet";

/// 空闲超时随进度重置，另加总时长上限。
pub fn call_options(idle: Duration) -> PeerRequestOptions {
    PeerRequestOptions::with_timeout(idle)
        .reset_timeout_on_progress()
        .with_max_total_timeout(TOOL_CALL_MAX_TOTAL.max(idle))
}

fn timeout_error(timeout: Duration, idle: Duration) -> McpError {
    let message = if timeout == idle {
        format!(
            "tool reported no progress for {}s and did not finish",
            idle.as_secs()
        )
    } else {
        format!(
            "tool did not finish within the {}s total limit",
            timeout.as_secs()
        )
    };
    McpError::new(LOCAL_MCP_TOOL_TIMEOUT, message)
}

/// 调用期间登记进度路由；被丢弃时还在等结果就补发取消。
struct AbandonGuard {
    peer: Peer<RoleClient>,
    id: Option<RequestId>,
    routes: ProgressRoutes,
    token: ProgressToken,
}

impl Drop for AbandonGuard {
    fn drop(&mut self) {
        self.routes.unregister(&self.token);
        let Some(id) = self.id.take() else {
            return;
        };
        let peer = self.peer.clone();
        crate::runtime::spawn_background(async move {
            let params = CancelledNotificationParam::new(Some(id), Some(ABANDON_REASON.to_owned()));
            if let Err(error) = peer.notify_cancelled(params).await {
                tracing::debug!(%error, "mcp cancel notification not sent");
            }
        });
    }
}

impl Connection {
    /// 调用工具，进度写进 `progress`。返回序列化后的 `CallToolResult`。
    pub async fn call(
        &self,
        tool: &str,
        arguments: Value,
        idle: Duration,
        progress: ProgressSlot,
    ) -> McpResult<Value> {
        let args = match arguments {
            Value::Object(map) => map,
            Value::Null => serde_json::Map::new(),
            _ => {
                return Err(McpError::new(
                    LOCAL_MCP_INVALID_ARGUMENTS,
                    "arguments must be an object",
                ))
            }
        };
        let params = CallToolRequestParams::new(tool.to_owned()).with_arguments(args);
        let request = ClientRequest::CallToolRequest(CallToolRequest::new(params));
        let peer = self.service.peer();
        let handle = peer
            .send_request_with_option(request, call_options(idle))
            .await
            .map_err(|e| service_error(e, &self.masker))?;
        // token 在请求发出后才知道：服务器若在登记前就发了进度，那一条只重置计时、不进工具卡。
        self.progress
            .register(handle.progress_token.clone(), progress);
        let mut guard = AbandonGuard {
            peer: peer.clone(),
            id: Some(handle.id.clone()),
            routes: self.progress.clone(),
            token: handle.progress_token.clone(),
        };
        let outcome = handle.await_response().await;
        guard.id = None;
        drop(guard);
        let result = match outcome {
            Ok(ServerResult::CallToolResult(result)) => result,
            Ok(_) => return Err(McpError::new(LOCAL_MCP_PROTOCOL_ERROR, UNSUPPORTED_RESULT)),
            Err(ServiceError::Timeout { timeout }) => return Err(timeout_error(timeout, idle)),
            Err(error) => return Err(service_error(error, &self.masker)),
        };
        serde_json::to_value(result)
            .map_err(|e| McpError::new(LOCAL_MCP_PROTOCOL_ERROR, e.to_string()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn idle_timeout_resets_on_progress_under_a_total_cap() {
        let idle = Duration::from_secs(60);
        let options = call_options(idle);
        assert_eq!(options.timeout, Some(idle));
        assert!(options.reset_timeout_on_progress);
        assert_eq!(options.max_total_timeout, Some(TOOL_CALL_MAX_TOTAL));
    }

    #[test]
    fn total_cap_never_undercuts_the_idle_timeout() {
        let idle = TOOL_CALL_MAX_TOTAL + Duration::from_secs(1);
        assert_eq!(call_options(idle).max_total_timeout, Some(idle));
    }

    #[test]
    fn timeout_messages_tell_idle_from_total() {
        let idle = Duration::from_secs(5);
        let stalled = timeout_error(idle, idle);
        assert_eq!(stalled.code, LOCAL_MCP_TOOL_TIMEOUT);
        assert!(
            stalled.message.contains("no progress"),
            "{}",
            stalled.message
        );
        let capped = timeout_error(TOOL_CALL_MAX_TOTAL, idle);
        assert!(capped.message.contains("total limit"), "{}", capped.message);
    }
}
