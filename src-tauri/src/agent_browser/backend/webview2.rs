//! 后端实现一：复用编辑区**内嵌 WebView2 标签**（历史实现，现为兜底）。
//!
//! - 每个 thread 固定一个标签 `agent-<thread>`（[`agent_browser_tab_id`]），
//!   由前端在收到 `BROWSER_TOOL_OPEN_REQUESTED` 事件后创建 / 激活；
//! - click / type 用 Tauri `Webview::eval`（fire-and-forget）；
//! - 求值 / 截图走 [`super::super::dom_webview`] / [`super::super::capture`] 的
//!   WebView2 原生路径。
//!
//! 该后端对用户**可见**（标签落在编辑区），仅在系统 Edge 不可用时启用。

use super::super::{agent_browser_tab_id, capture, dom, dom_webview, AgentBrowserError};
use super::{BackendKind, BackendResult, BoxFuture, BrowserBackend, OpenOutcome};
use crate::ipc::constants::{events, windows as win_labels};
use crate::ipc::payloads::{BrowserToolCloseRequestedPayload, BrowserToolOpenRequestedPayload};
use tauri::{Emitter, Manager};

#[derive(Debug, Default)]
pub struct WebView2Backend;

impl WebView2Backend {
    /// 取目标标签对应的内嵌 WebView 句柄。
    fn webview_for_tab(tab_id: &str) -> BackendResult<tauri::Webview> {
        let app = crate::host::gui::app_handle().map_err(AgentBrowserError::Internal)?;
        let state = app.state::<crate::state::AppState>();
        let label = state.browser_tab_label(tab_id).ok_or_else(|| {
            AgentBrowserError::WebviewNotReady("账号作用域切换中，浏览器不可用".to_owned())
        })?;
        app.get_webview(&label).ok_or_else(|| {
            AgentBrowserError::WebviewNotReady(format!("内置浏览器 WebView 尚未就绪: {label}"))
        })
    }

    fn emit_close(thread_id: &str, tab_id: &str) -> BackendResult<()> {
        crate::host::gui::app_handle()
            .map_err(AgentBrowserError::Internal)?
            .emit_to(
                win_labels::MAIN,
                events::BROWSER_TOOL_CLOSE_REQUESTED,
                BrowserToolCloseRequestedPayload {
                    thread_id: thread_id.to_string(),
                    tab_id: tab_id.to_string(),
                },
            )
            .map_err(|e| AgentBrowserError::Internal(format!("Emit browser close failed: {e}")))
    }
}

impl BrowserBackend for WebView2Backend {
    fn kind(&self) -> BackendKind {
        BackendKind::WebView2
    }

    fn open<'a>(
        &'a self,
        thread_id: &'a str,
        url: &'a str,
        _reuse_tab: Option<&'a str>,
    ) -> BoxFuture<'a, BackendResult<OpenOutcome>> {
        Box::pin(async move {
            // 内嵌后端每 thread 只有一个标签：无论 reuse 与否都落到同一个 id。
            let tab_id = agent_browser_tab_id(thread_id);
            crate::host::gui::app_handle()
                .map_err(AgentBrowserError::Internal)?
                .emit_to(
                    win_labels::MAIN,
                    events::BROWSER_TOOL_OPEN_REQUESTED,
                    BrowserToolOpenRequestedPayload {
                        thread_id: thread_id.to_string(),
                        tab_id: tab_id.clone(),
                        url: url.to_string(),
                        activate: true,
                    },
                )
                .map_err(|e| {
                    AgentBrowserError::Internal(format!("Emit browser open failed: {e}"))
                })?;
            Ok(OpenOutcome::tab(tab_id))
        })
    }

    fn click<'a>(
        &'a self,
        _thread_id: &'a str,
        tab_id: &'a str,
        selector: &'a str,
    ) -> BoxFuture<'a, BackendResult<()>> {
        Box::pin(async move {
            let webview = Self::webview_for_tab(tab_id)?;
            webview
                .eval(dom::click_script(selector))
                .map_err(|e| AgentBrowserError::Internal(format!("Browser eval failed: {e}")))
        })
    }

    fn type_text<'a>(
        &'a self,
        _thread_id: &'a str,
        tab_id: &'a str,
        selector: &'a str,
        text: &'a str,
    ) -> BoxFuture<'a, BackendResult<()>> {
        Box::pin(async move {
            let webview = Self::webview_for_tab(tab_id)?;
            webview
                .eval(dom_webview::type_script(selector, text))
                .map_err(|e| AgentBrowserError::Internal(format!("Browser eval failed: {e}")))
        })
    }

    fn evaluate<'a>(
        &'a self,
        _thread_id: &'a str,
        tab_id: &'a str,
        script: String,
    ) -> BoxFuture<'a, BackendResult<String>> {
        Box::pin(async move {
            let webview = Self::webview_for_tab(tab_id)?;
            dom_webview::evaluate_async(webview, script).await
        })
    }

    fn screenshot_png<'a>(
        &'a self,
        _thread_id: &'a str,
        tab_id: &'a str,
    ) -> BoxFuture<'a, BackendResult<Vec<u8>>> {
        Box::pin(async move {
            let webview = Self::webview_for_tab(tab_id)?;
            capture::capture_png_async(webview).await
        })
    }

    fn close_tab<'a>(
        &'a self,
        thread_id: &'a str,
        tab_id: &'a str,
    ) -> BoxFuture<'a, BackendResult<()>> {
        Box::pin(async move { Self::emit_close(thread_id, tab_id) })
    }

    fn close_all<'a>(&'a self, thread_id: &'a str) -> BoxFuture<'a, BackendResult<()>> {
        Box::pin(async move { Self::emit_close(thread_id, &agent_browser_tab_id(thread_id)) })
    }
}
