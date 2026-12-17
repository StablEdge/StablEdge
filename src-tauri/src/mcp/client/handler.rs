//! rmcp 客户端回调：日志通知进连接事件（打码），`tools/list_changed` 置脏标记，
//! `notifications/progress` 按 token 记到进行中的调用（空闲计时的重置由 rmcp 在分发前完成），
//! elicitation 一律 `decline`（P3 才接确认卡），不声明 sampling / roots。

use super::super::constants_text::CLIENT_NAME;
use super::events::EventLog;
use super::progress::ProgressRoutes;
use crate::security::secret_env::mask::Masker;
use rmcp::model::{
    ClientCapabilities, ClientConfig, Implementation, InitializeRequestParams,
    ProgressNotificationParam, ProtocolVersion,
};
use rmcp::service::{NotificationContext, RoleClient};
use rmcp::ClientHandler;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

/// 单条日志通知进事件表前的字符上限。
const LOG_DATA_MAX_CHARS: usize = 2_000;

#[derive(Clone)]
pub struct McpClientHandler {
    pub events: EventLog,
    pub masker: Arc<Masker>,
    /// 收到 `notifications/tools/list_changed`：下次取目录时重拉。
    pub tools_dirty: Arc<AtomicBool>,
    /// 进行中调用的 progressToken → 进度槽位（与 [`super::Connection`] 共享）。
    pub progress: ProgressRoutes,
    /// `initialize` 里请求的版本：`None` 时由 rmcp 的 Auto 握手决定；旧 HTTP+SSE 固定为该传输所属的版本。
    pub protocol_version: Option<ProtocolVersion>,
}

impl McpClientHandler {
    pub fn new(events: EventLog, masker: Arc<Masker>, tools_dirty: Arc<AtomicBool>) -> Self {
        Self {
            events,
            masker,
            tools_dirty,
            progress: ProgressRoutes::default(),
            protocol_version: None,
        }
    }

    /// 同一组事件 / 打码器 / 进度路由，握手时请求指定版本（旧 HTTP+SSE 用）。
    pub fn with_protocol_version(mut self, version: ProtocolVersion) -> Self {
        self.protocol_version = Some(version);
        self
    }
}

impl ClientHandler for McpClientHandler {
    fn get_info(&self) -> ClientConfig {
        let info = InitializeRequestParams::new(
            ClientCapabilities::default(),
            Implementation::new(CLIENT_NAME, env!("CARGO_PKG_VERSION")),
        );
        match &self.protocol_version {
            Some(version) => info.with_protocol_version(version.clone()),
            None => info,
        }
    }

    // TODO(2026-10-31): rmcp 3.8.0 把 LoggingMessageNotificationParam 标为 deprecated（SEP-2577）；
    // 规范删除日志能力后这里改为只收 stderr。
    #[allow(deprecated)]
    async fn on_logging_message(
        &self,
        params: rmcp::model::LoggingMessageNotificationParam,
        _context: NotificationContext<RoleClient>,
    ) {
        let data = match &params.data {
            serde_json::Value::String(text) => text.clone(),
            other => other.to_string(),
        };
        let data: String = data.chars().take(LOG_DATA_MAX_CHARS).collect();
        let logger = params.logger.as_deref().unwrap_or_default();
        let line = format!("[{:?}] {logger} {data}", params.level);
        self.events.server_log(&self.masker.apply(&line));
    }

    async fn on_tool_list_changed(&self, _context: NotificationContext<RoleClient>) {
        self.tools_dirty.store(true, Ordering::SeqCst);
    }

    async fn on_progress(
        &self,
        mut params: ProgressNotificationParam,
        _context: NotificationContext<RoleClient>,
    ) {
        params.message = params.message.map(|m| self.masker.apply(&m));
        self.progress.deliver(&params);
    }
}
