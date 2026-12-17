//! `target="user"` 只读（纯终端版）：宿主没有编辑区内嵌浏览器，也没有岛形态，
//! 用户自己开的标签页在这里看不到。
//!
//! 形状与图形版 `user_page.rs` 一致（路由层两种构建共用一份代码）；入口先校验
//! `thread_id`，再回 `AGENT_BROWSER_USER_TAB_NEEDS_GUI`（`docs/error-codes.md` §72.2）。

use super::{ScreenshotOutcome, SharedState};
use crate::agent_browser::user_tab::headless::needs_gui;
use crate::agent_browser::{validate_thread_id, AgentBrowserError};
use std::path::Path;

/// 用户当前正在看的浏览表面（图形版才有；这里只保留 wire 值给路由层）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UserSurface {
    /// 主工作区：编辑区内嵌浏览器（WebView2 标签）。
    Workspace,
    /// 岛形态：用户自己的系统浏览器窗口。
    SystemBrowser,
}

impl UserSurface {
    /// wire 值（随 `text` / `screenshot` 结果返回，agent 据此措辞）。
    pub fn wire(self) -> &'static str {
        match self {
            UserSurface::Workspace => "workspace",
            UserSurface::SystemBrowser => "system_browser",
        }
    }
}

/// `text(target="user")` 的返回（纯终端宿主从不产生）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UserPageSnapshot {
    pub tab_id: String,
    pub url: String,
    pub title: String,
    pub text: String,
    pub surface: UserSurface,
    /// 系统浏览器产品名（岛形态）；工作区形态为空。
    pub browser: String,
}

/// `screenshot(target="user")` 的返回（纯终端宿主从不产生）。
pub struct UserScreenshot {
    pub outcome: ScreenshotOutcome,
    pub surface: UserSurface,
    pub browser: String,
}

/// 校验 thread 后统一拒绝，日志里写明图形版才有的两种表面。
fn refuse(thread_id: &str, what: &'static str) -> AgentBrowserError {
    let surfaces = [UserSurface::Workspace, UserSurface::SystemBrowser].map(UserSurface::wire);
    tracing::info!(
        target: "stabledge::agent_browser",
        thread = thread_id,
        what,
        gui_surfaces = ?surfaces,
        "user page read refused: headless host has no user browser surface"
    );
    needs_gui()
}

/// 只读快照用户正在看的页面：纯终端宿主一律回 `AGENT_BROWSER_USER_TAB_NEEDS_GUI`。
pub async fn read_user_page(
    _state: &SharedState,
    thread_id: &str,
    _selector: Option<&str>,
) -> Result<UserPageSnapshot, AgentBrowserError> {
    validate_thread_id(thread_id).map_err(AgentBrowserError::Validation)?;
    Err(refuse(thread_id, "text"))
}

/// 截取用户正在看的页面：纯终端宿主一律回 `AGENT_BROWSER_USER_TAB_NEEDS_GUI`。
pub async fn screenshot_user_page(
    _state: &SharedState,
    _conversations_dir: &Path,
    thread_id: &str,
) -> Result<UserScreenshot, AgentBrowserError> {
    validate_thread_id(thread_id).map_err(AgentBrowserError::Validation)?;
    Err(refuse(thread_id, "screenshot"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent_browser::backend::mock::MockBackend;
    use crate::agent_browser::user_tab::headless::AGENT_BROWSER_USER_TAB_NEEDS_GUI;
    use crate::agent_browser::AgentBrowserState;
    use std::sync::Arc;
    use tokio::sync::RwLock;

    fn state() -> SharedState {
        Arc::new(RwLock::new(AgentBrowserState::with_backend(Arc::new(
            MockBackend::default(),
        ))))
    }

    #[tokio::test]
    async fn user_page_needs_gui_after_validation() {
        let s = state();
        let err = read_user_page(&s, "../x", None).await.unwrap_err();
        assert!(matches!(err, AgentBrowserError::Validation(_)));
        let code = format!("{AGENT_BROWSER_USER_TAB_NEEDS_GUI}: ");
        let err = read_user_page(&s, "t1", None).await.unwrap_err();
        assert!(matches!(err, AgentBrowserError::Unsupported(m) if m.starts_with(&code)));
        let err = screenshot_user_page(&s, Path::new("."), "t1")
            .await
            .err()
            .unwrap();
        assert!(matches!(err, AgentBrowserError::Unsupported(m) if m.starts_with(&code)));
        assert_eq!(UserSurface::SystemBrowser.wire(), "system_browser");
    }
}
