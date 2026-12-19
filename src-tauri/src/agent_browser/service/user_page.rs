//! `target="user"`：只读用户正在看的浏览表面。
//!
//! agent 自己的浏览器（`target="agent"`）对用户不可见；当用户说「这个网页 / 当前页 /
//! 我在看的」时，agent 需要看到用户眼前的页面。本模块把 `user` 映射到**当前运行形态**
//! 下用户正在看的那块表面，并且只提供读取（文本快照、截图），任何写动作都不经过这里。
//!
//! 形态与表面的映射由 Host 决定，agent 不感知：
//! - 主工作区 → 编辑区内嵌浏览器的活动标签（Windows 上是 WebView2，Linux 上是 WebKitGTK）；
//! - 岛化 → 用户的系统浏览器当前窗口（UI Automation + 窗口截图，见 `system_browser`）；
//! - 对话工作区 → 没有用户浏览表面，返回明确错误（待接入）。

use super::{save_screenshot_blocking, ScreenshotOutcome, SharedState};
use crate::agent_browser::{
    capture, dom, dom_webview, offscreen_capture, system_browser, user_tab, validate_thread_id,
    AgentBrowserError, DOM_RESULT_MAX_CHARS,
};
use crate::commands::window_form::{self, AppForm};
use std::path::Path;

/// 用户当前正在看的浏览表面。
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

/// 形态 → 表面的唯一映射点。
pub fn surface_for(form: AppForm) -> UserSurface {
    match form {
        AppForm::Workspace => UserSurface::Workspace,
        AppForm::Island => UserSurface::SystemBrowser,
    }
}

/// 当前运行形态下用户的浏览表面。
pub fn current_user_surface() -> UserSurface {
    surface_for(window_form::current())
}

/// `text(target="user")` 的返回。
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

/// `screenshot(target="user")` 的返回：落盘结果 + 表面信息。
pub struct UserScreenshot {
    pub outcome: ScreenshotOutcome,
    pub surface: UserSurface,
    pub browser: String,
}

/// 取用户标签 id：与写动作共用唯一 resolver（[`user_tab::target`]）。仅工作区形态使用。
async fn active_workspace_tab(
    state: &SharedState,
    thread_id: &str,
) -> Result<String, AgentBrowserError> {
    user_tab::target::resolve_user_tab_id(state, thread_id).await
}

fn workspace_webview(tab_id: &str) -> Result<tauri::Webview, AgentBrowserError> {
    user_tab::target::user_tab_webview(tab_id)
}

/// 解析快照脚本的 `value`（JSON 字符串）。
fn parse_snapshot(tab_id: &str, raw_value: &str) -> Result<UserPageSnapshot, AgentBrowserError> {
    let v: serde_json::Value = serde_json::from_str(raw_value).map_err(|_| {
        AgentBrowserError::Internal(format!("Unexpected page snapshot: {raw_value}"))
    })?;
    let field = |k: &str| v.get(k).and_then(|x| x.as_str()).unwrap_or("").to_string();
    Ok(UserPageSnapshot {
        tab_id: tab_id.to_string(),
        url: field("url"),
        title: field("title"),
        text: field("text"),
        surface: UserSurface::Workspace,
        browser: String::new(),
    })
}

/// 系统浏览器窗口的 `tab_id`（`system:<hwnd>`）。
fn system_tab_id(hwnd: isize) -> String {
    format!("system:{hwnd}")
}

async fn read_workspace_page(
    state: &SharedState,
    thread_id: &str,
    selector: Option<&str>,
) -> Result<UserPageSnapshot, AgentBrowserError> {
    let tab_id = active_workspace_tab(state, thread_id).await?;
    let webview = workspace_webview(&tab_id)?;
    // 读过页面后再写不算 PAGE_CHANGED。
    user_tab::events::note_read(&tab_id, &user_tab::actions::current_url(&webview));
    let raw =
        dom_webview::evaluate_async(webview, dom_webview::page_snapshot_script(selector)).await?;
    let value = dom::parse_envelope(&raw)?;
    parse_snapshot(&tab_id, &value)
}

async fn read_system_page(thread_id: &str) -> Result<UserPageSnapshot, AgentBrowserError> {
    validate_thread_id(thread_id).map_err(AgentBrowserError::Validation)?;
    let page = system_browser::read_page(DOM_RESULT_MAX_CHARS).await?;
    Ok(UserPageSnapshot {
        tab_id: system_tab_id(page.hwnd),
        url: page.url,
        title: page.title,
        text: page.text,
        surface: UserSurface::SystemBrowser,
        browser: page.browser,
    })
}

/// 只读快照用户正在看的页面：URL、标题、可见文本。
///
/// 工作区形态支持 `selector`（缺省 `body`）；系统浏览器没有 DOM 可选，忽略 selector
/// 返回整页可见文本。文本经本 thread 的脱敏表处理。
pub async fn read_user_page(
    state: &SharedState,
    thread_id: &str,
    selector: Option<&str>,
) -> Result<UserPageSnapshot, AgentBrowserError> {
    let mut snapshot = match current_user_surface() {
        UserSurface::Workspace => read_workspace_page(state, thread_id, selector).await?,
        UserSurface::SystemBrowser => read_system_page(thread_id).await?,
    };
    snapshot.text = state.read().await.redact(thread_id, snapshot.text);
    tracing::info!(
        target: "stabledge::agent_browser",
        thread = thread_id,
        tab = %snapshot.tab_id,
        surface = snapshot.surface.wire(),
        url = %snapshot.url,
        "agent read user page (read-only)"
    );
    Ok(snapshot)
}

/// 截取用户正在看的页面，落盘到会话产物目录。
pub async fn screenshot_user_page(
    state: &SharedState,
    conversations_dir: &Path,
    thread_id: &str,
) -> Result<UserScreenshot, AgentBrowserError> {
    let surface = current_user_surface();
    let (tab_id, browser, png) = match surface {
        UserSurface::Workspace => {
            let tab_id = active_workspace_tab(state, thread_id).await?;
            let webview = workspace_webview(&tab_id)?;
            let visible = webview.clone();
            let shot = capture::run_blocking("user tab capture", move || {
                capture::capture_png_if_visible(&visible)
            })
            .await?;
            // 隐藏的 WebView2 不出新画面：临时在客户区外渲染一次再截（见 offscreen_capture；Linux 上不做，直接报不可见）。
            let png = match shot {
                Some(png) => png,
                None => offscreen_capture::capture_hidden_tab(webview).await?,
            };
            (tab_id, String::new(), png)
        }
        UserSurface::SystemBrowser => {
            validate_thread_id(thread_id).map_err(AgentBrowserError::Validation)?;
            let (window, png) = system_browser::capture_png().await?;
            (system_tab_id(window.hwnd), window.browser.to_string(), png)
        }
    };
    tracing::info!(
        target: "stabledge::agent_browser",
        thread = thread_id,
        tab = %tab_id,
        surface = surface.wire(),
        "agent captured user page (read-only)"
    );
    let outcome = save_screenshot_blocking(conversations_dir, thread_id, png).await?;
    Ok(UserScreenshot {
        outcome,
        surface,
        browser,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent_browser::backend::mock::MockBackend;
    use crate::agent_browser::AgentBrowserState;
    use std::sync::Arc;
    use tokio::sync::RwLock;

    fn state() -> SharedState {
        Arc::new(RwLock::new(AgentBrowserState::with_backend(Arc::new(
            MockBackend::default(),
        ))))
    }

    #[tokio::test]
    async fn workspace_read_without_active_user_tab_is_no_target() {
        let s = state();
        let err = read_workspace_page(&s, "t1", None).await.unwrap_err();
        assert!(matches!(err, AgentBrowserError::NoTarget(m) if m.contains("open")));
    }

    #[tokio::test]
    async fn read_user_page_validates_thread_id() {
        let s = state();
        let err = read_user_page(&s, "../x", None).await.unwrap_err();
        assert!(matches!(err, AgentBrowserError::Validation(_)));
    }

    #[tokio::test]
    async fn workspace_read_does_not_touch_agent_sessions() {
        // 用户标签为空时不会误用 agent 自己的标签。
        let s = state();
        super::super::open(&s, "t1", "https://example.com", false, false)
            .await
            .unwrap();
        assert!(matches!(
            read_workspace_page(&s, "t1", None).await,
            Err(AgentBrowserError::NoTarget(_))
        ));
    }

    #[test]
    fn parse_snapshot_extracts_fields() {
        let snap = parse_snapshot(
            "tab-1",
            r#"{"url":"https://a.example/x","title":"A","text":"hello"}"#,
        )
        .unwrap();
        assert_eq!(snap.tab_id, "tab-1");
        assert_eq!(snap.url, "https://a.example/x");
        assert_eq!(snap.title, "A");
        assert_eq!(snap.text, "hello");
        assert_eq!(snap.surface, UserSurface::Workspace);
        assert!(parse_snapshot("tab-1", "garbage").is_err());
    }

    #[test]
    fn form_maps_to_surface() {
        assert_eq!(surface_for(AppForm::Workspace), UserSurface::Workspace);
        assert_eq!(surface_for(AppForm::Island), UserSurface::SystemBrowser);
        assert_eq!(UserSurface::SystemBrowser.wire(), "system_browser");
        assert_eq!(system_tab_id(42), "system:42");
    }
}
