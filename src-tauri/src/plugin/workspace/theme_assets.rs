//! 插件 UI 的宿主主题资源：`__stabledge_theme.css` 的下发与 manifest `ui.theme` 的会话级开关。
//!
//! 单独成文件，避免 `assets.rs` / 路由文件继续膨胀；样式表正文是编译期嵌入的生成物
//! （`crate::plugin::generated_theme`），这里只做会话校验。

use super::{PluginWorkspaceError, PluginWorkspaceService, SessionRecord};

impl PluginWorkspaceService {
    /// 宿主主题样式表。内容是公开样式、不含会话信息；仍按 token 校验会话，
    /// 保持「token 是该端口上唯一资源凭据」的口径。
    pub fn theme_stylesheet(&self, token: &str) -> Result<&'static [u8], PluginWorkspaceError> {
        self.live_session(token)?;
        Ok(crate::plugin::generated_theme::STYLESHEET_CSS.as_bytes())
    }

    /// 入口 HTML 是否注入主题样式表（manifest `ui.theme` 在签发会话时写入）。
    /// 会话已失效时返回 `false`：随后的资产读取本身会以会话错误拒绝。
    pub fn uses_host_theme(&self, token: &str) -> bool {
        self.live_session(token)
            .map(|record| record.host_theme)
            .unwrap_or(false)
    }

    fn live_session(&self, token: &str) -> Result<SessionRecord, PluginWorkspaceError> {
        self.sessions
            .read()
            .map_err(|_| PluginWorkspaceError::Storage)?
            .get(token)
            .filter(|record| record.expires_at >= chrono::Utc::now().timestamp())
            .cloned()
            .ok_or(PluginWorkspaceError::SessionExpired)
    }
}
