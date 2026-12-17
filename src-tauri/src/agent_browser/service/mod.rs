//! Host AgentBrowser 服务层：唯一管控 URL 校验、会话 / 标签解析、落盘，并把具体
//! 页面操作委托给当前 [`BrowserBackend`]。
//!
//! Security Gateway 路由只做反序列化 + 调用本层 + JSON 映射；本层不感知 HTTP，
//! 把领域结果 / [`AgentBrowserError`] 交回路由层映射成响应。
//!
//! 标签解析 [`resolve_target`]：
//! 1. 调用方显式给了 `tab_id` → 必须属于本 thread 的会话；
//! 2. 否则用本 thread 会话的活动标签；
//! 3. 都没有 → 返回明确可执行错误（提示先 `browser_open`）。
//!
//! agent 动作**不会**隐式回退到用户正在看的内嵌浏览器标签：agent 只能在自己的
//! 浏览器里活动。用户正在看的页面只能通过显式 `target="user"` **只读**获取
//! （[`user_page`]：文本快照 / 截图），写动作没有 `user` 目标。
//!
//! 岛形态下用户可以把浏览器工具设成「只用我的浏览器」（`island_mode`，只进图形版），
//! 此时后台浏览器整体停用：门禁见 `background_gate`（纯终端宿主恒放行）。
//!
//! 子模块：[`sharing`]（登录态共享 / Cookie 同步）、[`login`]（agent 自有账号登录、
//! 同站点多账号选号与注册填密）、[`user_page`]（用户表面只读）。

mod background_gate;
mod cookie_io;
pub(crate) mod external;
mod file_entry;
#[cfg(test)]
mod file_entry_tests;
mod login;
mod sharing;
mod target;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod turn_end_tests;
#[cfg(feature = "gui")]
mod user_page;
#[cfg(not(feature = "gui"))]
#[path = "user_page_headless.rs"]
mod user_page;

pub use background_gate::background_browser_disabled;
use background_gate::ensure_background_allowed;
pub use external::{apply_login_choice, spawn_turn_end_write_back, sync_cookies_back};
pub(crate) use file_entry::normalize_url;
pub use login::{fill_generated_password, login, GeneratedPasswordForm, LoginOutcome};
pub use sharing::{set_login_mode, set_login_sharing, LoginChoicePrompt};
pub(crate) use target::resolve_target;
// 用户标签找不到时按当前形态给出路（`user_tab/target/webview_tab.rs`，只进图形版）。
#[cfg(feature = "gui")]
pub(crate) use user_page::{current_user_surface, UserSurface};
pub use user_page::{read_user_page, screenshot_user_page};

use super::backend::BrowserBackend;
use super::{validate_thread_id, AgentBrowserError, AgentBrowserSession, AgentBrowserState};
use std::path::Path;
use std::sync::Arc;
use tokio::sync::RwLock;

/// 落盘成功后回传给路由层的快照产物信息。
pub struct ScreenshotOutcome {
    pub path: String,
    pub file_name: String,
    pub file_size: u64,
    /// 相对 `conversations_dir` 的存储路径，供前端渲染输出产物卡片。
    pub stored_path: String,
}

/// `browser_tabs` 的返回：本 thread 全部标签与活动标签。
pub struct TabsOutcome {
    pub tabs: Vec<super::TabInfo>,
    pub active_tab: Option<String>,
}

pub(crate) type SharedState = Arc<RwLock<AgentBrowserState>>;

pub(super) fn no_target() -> AgentBrowserError {
    AgentBrowserError::NoTarget(
        "当前没有可操作的浏览器标签：请先调用 browser_open 打开网页".to_string(),
    )
}

pub(crate) async fn backend_of(state: &SharedState) -> Arc<dyn BrowserBackend> {
    state.read().await.backend()
}

/// `browser_open` 的返回：标签 id + 可选附加说明（反爬升级等）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpenResult {
    pub tab_id: String,
    pub notice: Option<String>,
    /// `ask` 模式下该站点还没选过登录态：页面已按未登录打开，需询问用户。
    pub login_choice: Option<LoginChoicePrompt>,
}

/// `browser_open` / `browser_navigate`：在本 thread 的浏览器里打开 URL。
///
/// `new_tab=false` 时复用活动标签（不存在则新建）；`true` 时总是新开标签。
/// 后端若因反爬升级重启了进程（`session_restarted`），旧标签全部作废，这里清空簿记
/// 后只登记新标签。
///
/// `keep_alive=true` 把会话钉成常驻，豁免空闲回收与超额淘汰。只增不减：传 `false`
/// 不会取消已置位的常驻，否则后续任意一次普通 `open` 都会意外解钉。
pub async fn open(
    state: &SharedState,
    thread_id: &str,
    url: &str,
    new_tab: bool,
    keep_alive: bool,
) -> Result<OpenResult, AgentBrowserError> {
    validate_thread_id(thread_id).map_err(AgentBrowserError::Validation)?;
    ensure_background_allowed(state).await?;
    let normalized = normalize_url(url)?;
    file_entry::ensure_file_guard(backend_of(state).await.as_ref(), &normalized)?;
    external::isolate(state, thread_id).await?;
    let reuse = if new_tab {
        None
    } else {
        state
            .read()
            .await
            .session_for_thread(thread_id)
            .map(|s| s.active_tab)
    };
    let login = external::sync_cookies_to_agent(state, thread_id, &normalized).await;
    let backend = backend_of(state).await;
    let outcome = cookie_io::open_then_reinject(state, thread_id, &normalized, reuse, &login);
    let outcome = outcome.await?;
    if keep_alive {
        backend.set_keep_alive(thread_id, true).await;
    }
    {
        let mut guard = state.write().await;
        if outcome.session_restarted {
            guard.reset_tabs(thread_id);
        }
        guard.record_tab(thread_id, &outcome.tab_id, &normalized);
    }
    Ok(OpenResult {
        tab_id: outcome.tab_id,
        notice: cookie_io::merge_notice(outcome.notice, login.note),
        login_choice: login.prompt,
    })
}

/// `browser_click`：点击选择器元素。
pub async fn click(
    state: &SharedState,
    thread_id: &str,
    tab_id: Option<&str>,
    selector: &str,
) -> Result<(), AgentBrowserError> {
    let tab = resolve_target(state, thread_id, tab_id).await?;
    backend_of(state)
        .await
        .click(thread_id, &tab, selector)
        .await
}

/// `browser_type`：向输入框写入文本。
pub async fn type_text(
    state: &SharedState,
    thread_id: &str,
    tab_id: Option<&str>,
    selector: &str,
    text: &str,
) -> Result<(), AgentBrowserError> {
    let tab = resolve_target(state, thread_id, tab_id).await?;
    backend_of(state)
        .await
        .type_text(thread_id, &tab, selector, text)
        .await
}

/// `browser_get_text`：读取选择器元素文本。
pub async fn get_text(
    state: &SharedState,
    thread_id: &str,
    tab_id: Option<&str>,
    selector: &str,
) -> Result<String, AgentBrowserError> {
    let tab = resolve_target(state, thread_id, tab_id).await?;
    let raw = backend_of(state)
        .await
        .evaluate(thread_id, &tab, super::dom::get_text_script(selector))
        .await?;
    let text = super::dom::parse_envelope(&raw)?;
    Ok(state.read().await.redact(thread_id, text))
}

/// `browser_execute_js`：执行用户 JS 并返回结果。
pub async fn execute_js(
    state: &SharedState,
    thread_id: &str,
    tab_id: Option<&str>,
    script: &str,
) -> Result<String, AgentBrowserError> {
    let tab = resolve_target(state, thread_id, tab_id).await?;
    let raw = backend_of(state)
        .await
        .evaluate(thread_id, &tab, super::dom::execute_js_script(script))
        .await?;
    let text = super::dom::parse_envelope(&raw)?;
    Ok(state.read().await.redact(thread_id, text))
}

/// `browser_screenshot`：页面快照 → 落盘 `conversations/<thread>/out/`。
pub async fn screenshot(
    state: &SharedState,
    conversations_dir: &Path,
    thread_id: &str,
    tab_id: Option<&str>,
) -> Result<ScreenshotOutcome, AgentBrowserError> {
    let tab = resolve_target(state, thread_id, tab_id).await?;
    let png = backend_of(state)
        .await
        .screenshot_png(thread_id, &tab)
        .await?;
    save_screenshot_blocking(conversations_dir, thread_id, png).await
}

/// [`save_screenshot`] 的异步入口：PNG 解码与 JPEG 编码放到阻塞线程池。
pub(super) async fn save_screenshot_blocking(
    conversations_dir: &Path,
    thread_id: &str,
    png: Vec<u8>,
) -> Result<ScreenshotOutcome, AgentBrowserError> {
    let conversations_dir = conversations_dir.to_path_buf();
    let thread_id = thread_id.to_string();
    tokio::task::spawn_blocking(move || save_screenshot(&conversations_dir, &thread_id, &png))
        .await
        .map_err(|e| AgentBrowserError::Internal(format!("Screenshot task failed: {e}")))?
}

/// 校验 PNG、转成 JPEG 并落盘到 `conversations/<thread>/out/`，返回产物信息。
pub(super) fn save_screenshot(
    conversations_dir: &Path,
    thread_id: &str,
    png: &[u8],
) -> Result<ScreenshotOutcome, AgentBrowserError> {
    let format = image::guess_format(png)
        .map_err(|e| AgentBrowserError::Internal(format!("Invalid screenshot bytes: {e}")))?;
    if format != image::ImageFormat::Png {
        return Err(AgentBrowserError::Internal(
            "Browser screenshot must be PNG".to_string(),
        ));
    }
    let decoded = image::load_from_memory_with_format(png, image::ImageFormat::Png)
        .map_err(|e| AgentBrowserError::Internal(format!("Decode screenshot failed: {e}")))?;
    let jpeg =
        crate::screenshot_encode::encode_jpeg(&decoded).map_err(AgentBrowserError::Internal)?;

    let timestamp = chrono::Utc::now().format("%Y%m%d-%H%M%S");
    let suffix = uuid::Uuid::new_v4().simple().to_string();
    let file_name = format!(
        "browser-{}-{}.{}",
        timestamp,
        &suffix[..8],
        crate::screenshot_encode::SCREENSHOT_EXTENSION
    );
    let out_dir = conversations_dir.join(thread_id).join("out");
    std::fs::create_dir_all(&out_dir)
        .map_err(|e| AgentBrowserError::Internal(format!("Create out dir failed: {e}")))?;
    let path = out_dir.join(&file_name);
    std::fs::write(&path, &jpeg)
        .map_err(|e| AgentBrowserError::Internal(format!("Save screenshot failed: {e}")))?;
    let file_size = jpeg.len() as u64;
    let stored_path = path
        .strip_prefix(conversations_dir)
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_else(|_| path.to_string_lossy().to_string());

    Ok(ScreenshotOutcome {
        path: path.to_string_lossy().to_string(),
        file_name,
        file_size,
        stored_path,
    })
}

/// `browser_tabs`：列出本 thread 的标签。
pub async fn list_tabs(
    state: &SharedState,
    thread_id: &str,
) -> Result<TabsOutcome, AgentBrowserError> {
    validate_thread_id(thread_id).map_err(AgentBrowserError::Validation)?;
    let session: Option<AgentBrowserSession> = state.read().await.session_for_thread(thread_id);
    Ok(match session {
        Some(s) => TabsOutcome {
            active_tab: Some(s.active_tab.clone()),
            tabs: s.tabs,
        },
        None => TabsOutcome {
            tabs: Vec::new(),
            active_tab: None,
        },
    })
}

/// `browser_switch_tab`：切换活动标签。
pub async fn switch_tab(
    state: &SharedState,
    thread_id: &str,
    tab_id: &str,
) -> Result<(), AgentBrowserError> {
    // 复用解析逻辑做归属校验。
    let tab = resolve_target(state, thread_id, Some(tab_id)).await?;
    if !state.write().await.set_active_tab(thread_id, &tab) {
        return Err(no_target());
    }
    Ok(())
}

/// `browser_close_tab`：关闭单个标签（缺省关活动标签）；最后一个标签关掉后会话
/// 一并释放。
pub async fn close_tab(
    state: &SharedState,
    thread_id: &str,
    tab_id: Option<&str>,
) -> Result<String, AgentBrowserError> {
    let tab = resolve_target(state, thread_id, tab_id).await?;
    let backend = backend_of(state).await;
    let is_last = state
        .read()
        .await
        .session_for_thread(thread_id)
        .map(|s| s.tabs.len() <= 1)
        .unwrap_or(true);
    if is_last {
        sync_cookies_back(state, thread_id).await;
    }
    let (_, emptied) = state.write().await.remove_tab(thread_id, &tab);
    if emptied {
        backend.close_all(thread_id).await?;
        Ok("已关闭最后一个标签，agent 浏览器已释放".to_string())
    } else {
        backend.close_tab(thread_id, &tab).await?;
        Ok(format!("已关闭标签: {tab}"))
    }
}

/// `browser_close`：关闭本 thread 的全部标签并释放后端资源。
pub async fn close(
    state: &SharedState,
    thread_id: &str,
    discard_profile: bool,
) -> Result<String, AgentBrowserError> {
    validate_thread_id(thread_id).map_err(AgentBrowserError::Validation)?;
    let backend = backend_of(state).await;
    if state.read().await.session_for_thread(thread_id).is_some() {
        sync_cookies_back(state, thread_id).await;
    }
    let had_session = state.write().await.remove_session(thread_id).is_some();
    if had_session {
        backend.close_all(thread_id).await?;
    }
    if discard_profile {
        discard_profile_dir(state, thread_id).await;
    }
    Ok("agent 浏览器已关闭".to_string())
}

/// 删掉某个 thread 的 Edge profile 目录。
///
/// 只在调用方明确要求时执行：普通 `close` 必须保留目录，下次 `open` 还要靠它复用
/// 登录态。失败只记日志——目录残留不影响功能。
async fn discard_profile_dir(state: &SharedState, thread_id: &str) {
    let Some(user_root) = state.read().await.user_root().map(Path::to_path_buf) else {
        return;
    };
    let dir = super::profile::edge_profile_root(&user_root)
        .join(super::edge::scripts::sanitize_dir_name(thread_id));
    if let Err(error) = tokio::task::spawn_blocking(move || std::fs::remove_dir_all(dir)).await {
        tracing::warn!(target: "stabledge::agent_browser", %error, "join profile cleanup task failed");
        return;
    }
    tracing::debug!(
        target: "stabledge::agent_browser",
        thread = %thread_id,
        "discarded the agent browser profile directory"
    );
}
