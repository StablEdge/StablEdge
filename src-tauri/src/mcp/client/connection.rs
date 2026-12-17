//! 一条连接：stdio 启动子进程（远程见 [`super::http`]）→ 双代握手（`ClientLifecycleMode::Auto`：
//! 先 `server/discover`，不支持时回退 `initialize`）→ 拉目录 / 调用 → 关闭。rmcp 错误在这里映射为 `LOCAL_MCP_*`。

use super::super::codes::{
    McpError, McpResult, LOCAL_MCP_CANCELLED, LOCAL_MCP_INVALID_ARGUMENTS,
    LOCAL_MCP_PROTOCOL_ERROR, LOCAL_MCP_SERVER_EXITED, LOCAL_MCP_START_FAILED,
    LOCAL_MCP_START_TIMEOUT, LOCAL_MCP_TOOL_TIMEOUT,
};
use super::super::constants::{SHUTDOWN_GRACE, TOOLS_LIST_MAX_PAGES, TOOLS_LIST_MAX_TOOLS};
use super::super::snapshot::ToolDef;
use super::super::types::McpServerInfo;
use super::handler::McpClientHandler;
use super::progress::ProgressRoutes;
use super::spawn::Spawned;
use super::stderr::StderrRing;
use crate::security::secret_env::mask::Masker;
use rmcp::model::{ErrorCode, PaginatedRequestParams, ProtocolVersion};
use rmcp::service::{ClientInitializeError, RunningService};
use rmcp::{serve_client_with_lifecycle, ClientLifecycleMode, RoleClient, ServiceError};
use serde_json::Value;
use std::collections::HashSet;
use std::sync::Arc;
use std::time::Duration;

const SCHEMA_TYPE_KEY: &str = "type";
const SCHEMA_TYPE_OBJECT: &str = "object";

/// 新协议优先，旧协议由 rmcp 的 legacy initialize 兜底。
fn preferred_versions() -> Vec<ProtocolVersion> {
    vec![ProtocolVersion::V_2026_07_28, ProtocolVersion::V_2025_11_25]
}

/// 回退 `initialize` 时请求的版本：`None` 会让 rmcp 沿用最新版（2026-07-28，已无 initialize），
/// 服务器只能拒绝或改答；固定为最后一个仍有 initialize 的版本。
fn legacy_version() -> ProtocolVersion {
    ProtocolVersion::LATEST_WITH_INITIALIZE
}

/// stdio 与远程共用的握手方式。
pub(super) fn lifecycle() -> ClientLifecycleMode {
    ClientLifecycleMode::Auto {
        preferred_versions: preferred_versions(),
        legacy_version: Some(legacy_version()),
    }
}

pub struct Connection {
    pub(super) service: RunningService<RoleClient, McpClientHandler>,
    #[cfg(windows)]
    job: Option<crate::process::windows_job::KillOnDropJob>,
    pub info: McpServerInfo,
    pub(super) masker: Arc<Masker>,
    /// 与回调共享的进度路由（调用在 [`super::call`]）。
    pub(super) progress: ProgressRoutes,
}

pub struct ToolListing {
    pub tools: Vec<ToolDef>,
    /// 超过页数 / 工具数上限被截断，或剔除了不合规的工具。
    pub notes: Vec<String>,
}

pub(super) fn init_error(error: ClientInitializeError, masker: &Masker) -> McpError {
    let text = masker.apply(&error.to_string());
    match error {
        ClientInitializeError::Cancelled => McpError::new(LOCAL_MCP_CANCELLED, text),
        ClientInitializeError::JsonRpcError(_)
        | ClientInitializeError::NoCompatibleProtocolVersion { .. }
        | ClientInitializeError::ExpectedInitResponse(_)
        | ClientInitializeError::ExpectedInitResult(_) => {
            McpError::new(LOCAL_MCP_PROTOCOL_ERROR, text)
        }
        _ => McpError::new(
            LOCAL_MCP_START_FAILED,
            format!("{text}; see the server log for stderr"),
        ),
    }
}

/// rmcp 调用错误 → `LOCAL_MCP_*`。远程传输的 401 / 403 等先由 [`super::http_errors`] 识别。
pub fn service_error(error: ServiceError, masker: &Masker) -> McpError {
    let text = masker.apply(&error.to_string());
    if let ServiceError::TransportSend(transport) = &error {
        if let Some(code) = super::http_errors::remote_send_code(transport) {
            return McpError::new(code, text);
        }
    }
    match error {
        ServiceError::McpError(data) if data.code == ErrorCode::INVALID_PARAMS => {
            McpError::new(LOCAL_MCP_INVALID_ARGUMENTS, text)
        }
        ServiceError::TransportSend(_) | ServiceError::TransportClosed => {
            McpError::new(LOCAL_MCP_SERVER_EXITED, text)
        }
        ServiceError::Cancelled { .. } => McpError::new(LOCAL_MCP_CANCELLED, text),
        ServiceError::Timeout { .. } => McpError::new(LOCAL_MCP_TOOL_TIMEOUT, text),
        _ => McpError::new(LOCAL_MCP_PROTOCOL_ERROR, text),
    }
}

fn str_of(value: &Value, key: &str) -> Option<String> {
    value.get(key).and_then(Value::as_str).map(str::to_owned)
}

/// rmcp `Tool` 序列化后转成宿主的 [`ToolDef`]（不依赖 non_exhaustive 结构体字段）。
pub fn tool_def(raw: &Value) -> Option<ToolDef> {
    let name = str_of(raw, "name").filter(|n| !n.trim().is_empty())?;
    let input_schema = raw.get("inputSchema").cloned().unwrap_or(Value::Null);
    let is_object_schema = input_schema.is_object()
        && input_schema
            .get(SCHEMA_TYPE_KEY)
            .is_none_or(|t| t.as_str() == Some(SCHEMA_TYPE_OBJECT));
    if !is_object_schema {
        return None;
    }
    Some(ToolDef {
        name,
        title: str_of(raw, "title"),
        description: str_of(raw, "description"),
        input_schema,
        output_schema: raw.get("outputSchema").filter(|v| v.is_object()).cloned(),
        annotations: raw
            .get("annotations")
            .filter(|v| v.is_object())
            .cloned()
            .unwrap_or_else(|| serde_json::json!({})),
        meta: raw.get("_meta").filter(|v| v.is_object()).cloned(),
    })
}

impl Connection {
    /// 对已启动的子进程（[`super::spawn::spawn`]，由调用方先起，便于分段计时）握手。
    pub async fn open(
        spawned: Spawned,
        handler: McpClientHandler,
        stderr: StderrRing,
        startup_timeout: Duration,
    ) -> McpResult<Self> {
        let masker = handler.masker.clone();
        let progress = handler.progress.clone();
        let transport = spawned.transport;
        #[cfg(windows)]
        let job = spawned.job;
        if let Some(pipe) = spawned.stderr {
            crate::runtime::spawn_background(stderr.pump(pipe, masker.clone()));
        }
        let service = tokio::time::timeout(
            startup_timeout,
            serve_client_with_lifecycle(handler, transport, lifecycle()),
        )
        .await
        .map_err(|_| {
            McpError::new(
                LOCAL_MCP_START_TIMEOUT,
                format!(
                    "server did not finish the handshake within {}s; first runs of npx/uvx may need a longer startupTimeoutSec",
                    startup_timeout.as_secs()
                ),
            )
        })?
        .map_err(|e| init_error(e, &masker))?;
        #[cfg_attr(not(windows), allow(unused_mut))]
        let mut conn = Self::from_service(service, masker, progress);
        #[cfg(windows)]
        {
            conn.job = job;
        }
        Ok(conn)
    }

    /// 握手完成后的连接（远程没有进程树，Job 为空）。
    pub(super) fn from_service(
        service: RunningService<RoleClient, McpClientHandler>,
        masker: Arc<Masker>,
        progress: ProgressRoutes,
    ) -> Self {
        let info = service
            .peer_info()
            .map(|peer| {
                let implementation = peer.server_info.as_ref();
                McpServerInfo {
                    name: implementation.map(|i| i.name.clone()),
                    version: implementation.map(|i| i.version.clone()),
                    title: implementation.and_then(|i| i.title.clone()),
                    instructions: peer.instructions.clone(),
                    protocol_version: Some(peer.protocol_version.as_str().to_owned()),
                }
            })
            .unwrap_or_default();
        Self {
            service,
            #[cfg(windows)]
            job: None,
            info,
            masker,
            progress,
        }
    }

    /// 全部分页拉完（cursor 不透明；最多 50 页 / 2000 个工具）；剔除名称为空、重复、schema 根不是 object 的工具。
    // TODO(2026-10-31): rmcp 3.8.0 的 list_tools 带响应缓存但不暴露 clear_response_cache；
    // 手动刷新时可能拿到 ttl 内的旧目录，界面标「可能过时」。
    pub async fn list_tools(&self) -> McpResult<ToolListing> {
        let mut listing = ToolListing {
            tools: Vec::new(),
            notes: Vec::new(),
        };
        let mut seen = HashSet::new();
        let mut cursor: Option<String> = None;
        for page in 0..TOOLS_LIST_MAX_PAGES {
            let params = PaginatedRequestParams::default().with_cursor(cursor.clone());
            let result = self
                .service
                .list_tools(Some(params))
                .await
                .map_err(|e| service_error(e, &self.masker))?;
            for tool in &result.tools {
                let raw = serde_json::to_value(tool).unwrap_or(Value::Null);
                match tool_def(&raw) {
                    Some(def) if seen.insert(def.name.clone()) => listing.tools.push(def),
                    _ => listing
                        .notes
                        .push(format!("dropped invalid or duplicate tool `{}`", tool.name)),
                }
            }
            if listing.tools.len() >= TOOLS_LIST_MAX_TOOLS {
                listing.tools.truncate(TOOLS_LIST_MAX_TOOLS);
                listing
                    .notes
                    .push(format!("tool list truncated at {TOOLS_LIST_MAX_TOOLS}"));
                break;
            }
            cursor = result.next_cursor;
            if cursor.is_none() {
                break;
            }
            if page + 1 == TOOLS_LIST_MAX_PAGES {
                listing.notes.push(format!(
                    "tool list truncated after {TOOLS_LIST_MAX_PAGES} pages"
                ));
            }
        }
        Ok(listing)
    }

    pub fn is_closed(&self) -> bool {
        self.service.is_closed()
    }

    /// 本次启动注入的密钥打码器（结果整理与错误文本共用）。
    pub fn masker(&self) -> Arc<Masker> {
        self.masker.clone()
    }

    /// 关 stdin → 等进程自行退出（rmcp 内部最多 3 秒后 kill）→ 关 Job 结束整棵进程树。
    /// 远程：关闭传输（rmcp 会对有会话的服务器发 DELETE 结束会话）。
    pub async fn shutdown(mut self) {
        if let Err(error) = self.service.close_with_timeout(SHUTDOWN_GRACE).await {
            tracing::debug!(%error, "mcp service close join failed");
        }
        #[cfg(windows)]
        drop(self.job.take());
    }
}

/// 还有进行中调用持有连接时：先取消服务循环，宽限期后随最后一个引用释放 Job。
pub async fn shutdown_shared(connection: Arc<Connection>) {
    match Arc::try_unwrap(connection) {
        Ok(owned) => owned.shutdown().await,
        Err(shared) => {
            shared.service.cancellation_token().cancel();
            tokio::time::sleep(SHUTDOWN_GRACE).await;
            drop(shared);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn tool_def_filters_invalid_schemas() {
        let ok = tool_def(
            &json!({"name": "a", "inputSchema": {"type": "object"}, "annotations": {"readOnlyHint": true}}),
        );
        assert_eq!(ok.unwrap().annotations["readOnlyHint"], true);
        assert!(tool_def(&json!({"name": "", "inputSchema": {"type": "object"}})).is_none());
        assert!(tool_def(&json!({"name": "a", "inputSchema": {"type": "string"}})).is_none());
        assert!(tool_def(&json!({"name": "a"})).is_none());
        let bare = tool_def(&json!({"name": "a", "inputSchema": {}})).unwrap();
        assert_eq!(bare.annotations, json!({}));
    }

    #[test]
    fn legacy_handshake_requests_a_version_that_still_has_initialize() {
        assert_eq!(legacy_version(), ProtocolVersion::V_2025_11_25);
        assert!(preferred_versions().contains(&legacy_version()));
        assert!(legacy_version().has_initialize());
    }

    #[test]
    fn service_errors_map_to_local_codes() {
        let masker = Masker::default();
        assert_eq!(
            service_error(ServiceError::TransportClosed, &masker).code,
            LOCAL_MCP_SERVER_EXITED
        );
        assert_eq!(
            service_error(ServiceError::Cancelled { reason: None }, &masker).code,
            LOCAL_MCP_CANCELLED
        );
        assert_eq!(
            service_error(
                ServiceError::Timeout {
                    timeout: Duration::from_secs(1)
                },
                &masker
            )
            .code,
            LOCAL_MCP_TOOL_TIMEOUT
        );
        assert_eq!(
            service_error(ServiceError::UnexpectedResponse, &masker).code,
            LOCAL_MCP_PROTOCOL_ERROR
        );
    }
}
