//! 后端实现三（macOS）：**隐藏 WKWebView 独立窗口**——agent 的后台浏览器。
//!
//! # 为什么 macOS 不走 CDP
//!
//! Windows 侧 agent 浏览器是「系统 Edge `--headless=new` + CDP」。macOS 上没有
//! 对应物：系统自带的只有 Safari，而 Safari **不支持 CDP**——它只有 WebKit
//! Inspector 协议，对外仅通过 `safaridriver` 暴露 W3C WebDriver，且要求用户
//! `safaridriver --enable`（管理员密码）并手动勾「允许远程自动化」，不支持
//! headless、同一时刻只允许一个自动化会话，还会抢占用户正在用的 Safari 窗口。
//! 这与「agent 后台浏览器对用户不可见、不干扰」的前提直接冲突。
//!
//! 因此 macOS 把 agent 页面落在我们自己的 WKWebView 上：
//!
//! - **每个标签一扇 `visible(false)` 的独立窗口**。窗口不进 Dock / Mission
//!   Control / Spaces，用户完全看不见，也不占用编辑区（与 [`super::webview2`]
//!   那个「复用编辑区可见标签」的兜底后端不同）。
//! - 求值与快照复用 [`dom`] / [`capture`] 的 macOS 原生路径。隐藏窗口下
//!   `takeSnapshotWithConfiguration` 仍返回真实像素：WebKit 会为快照主动驱动一次
//!   渲染，不受 NSWindow 可见性的图层节流影响（已实测，1280x800 视口出 2560x1600
//!   Retina 快照）。
//! - 渲染引擎就是 Safari 的 WebKit，UA 也是真 Safari（见
//!   `commands::browser_tab::constants::MACOS_BROWSER_USER_AGENT`），反爬特征优于
//!   headless Chromium，因此不需要移植 `edge::antibot` 那套「headless 被拦→升级成
//!   屏外真实窗口」的路径。
//!
//! # 登录态共享
//!
//! Windows 侧靠 Cookie 双向导入导出（Edge 是独立进程、独立 user-data-dir，两边的
//! 登录态本来不通）。macOS 不需要搬运 Cookie，直接决定隐藏窗口挂哪个
//! `WKWebsiteDataStore`：
//!
//! - 共享开：用**默认 data store**——主窗口与编辑区浏览器标签用的就是它，于是登录态
//!   天然双向一致，且连 `localStorage` / IndexedDB 一起共享（Cookie 搬运做不到这点，
//!   那是设计文档里登记过的取舍）；
//! - 共享关：用 [`super::webkit_store::AGENT_DATA_STORE_ID`] 这个独立 data store，与用户数据彻底隔开。
//!   `dataStoreForIdentifier` 只在 macOS 14+ 可用，wry 在更旧的系统上会**静默回落默认
//!   store**（agent 反而拿到用户的登录态）。因此 macOS 14 以下改用非持久 store
//!   （`incognito`）：隔离成立，代价是独立身份只在单个标签内有效、关闭即清除，
//!   设置页据 [`BrowserBackend::isolated_identity_persistent`] 提示（M3）。
//!
//! 因此 [`BrowserBackend::supports_cookie_sync`] 保持 `false`：不是缺能力，而是这条
//! 路径上不存在需要同步的两份数据。切换开关时服务层会 `shutdown_all`，下次 `open`
//! 自然落到新的 data store。
//!
//! # 边界
//!
//! 与 CDP 后端相比，这里没有独立浏览器进程，因此拿不到 CDP 的真实按键派发
//! （`press_key` 用 [`super::synthetic_key_script`] 的默认实现）与 Network 域。

use super::super::{capture, dom, dom_webview, profile, AgentBrowserError};
use super::webkit_store::{
    checked_action_script, custom_store_available, darwin_major, store_choice, StoreChoice,
};
use super::{BackendKind, BackendResult, BoxFuture, BrowserBackend, OpenOutcome};
use crate::ipc::constants::windows as win_labels;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

/// 隐藏窗口的视口。与 [`super::super::edge::process::WINDOW_SIZE`] 对齐，保证两端
/// 截图与响应式布局表现一致。
const VIEWPORT: (f64, f64) = (1280.0, 800.0);
/// 创建窗口（含派发到主线程）的等待上限。
const BUILD_TIMEOUT: Duration = Duration::from_secs(10);
/// 等待导航到 `document.readyState === "complete"` 的上限。超时不算失败：页面可能
/// 长期挂在子资源上，此时已可求值，交给后续动作自行处理。
const READY_TIMEOUT: Duration = Duration::from_secs(15);
/// `readyState` 轮询间隔。
const READY_POLL: Duration = Duration::from_millis(150);

pub struct WebkitHiddenBackend {
    /// `thread_id` → 该 thread 下的标签（按创建序，`tabs` 动作照序返回）。
    tabs: Mutex<HashMap<String, Vec<String>>>,
    /// 标签 id 递增序号，保证同一 thread 内多标签 label 不撞。
    seq: AtomicU64,
    /// 当前 profile 根目录。这里只用它反推登录态共享开关（见模块文档）——WKWebView
    /// 没有 user-data-dir，目录本身不参与承载。
    profile_dir: super::super::edge::ProfileDirProvider,
}

impl std::fmt::Debug for WebkitHiddenBackend {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("WebkitHiddenBackend")
            .field("tabs", &self.tabs)
            .finish_non_exhaustive()
    }
}

impl WebkitHiddenBackend {
    pub fn new(profile_dir: super::super::edge::ProfileDirProvider) -> Self {
        Self {
            tabs: Mutex::new(HashMap::new()),
            seq: AtomicU64::new(0),
            profile_dir,
        }
    }

    /// 本次开窗该用哪个 data store。
    fn data_store(&self) -> StoreChoice {
        let root = (self.profile_dir)();
        store_choice(profile::is_shared_profile_root(&root), darwin_major())
    }

    /// 在隐藏标签里同步执行动作脚本并把页面内的错误（如元素不存在）传回调用方。
    async fn run_checked(tab_id: &str, action: String) -> BackendResult<()> {
        let tab = tab_id.to_string();
        let raw = Self::blocking(move || {
            let webview = Self::webview_for_tab(&tab)?;
            dom_webview::evaluate(&webview, checked_action_script(&action))
        })
        .await?;
        dom::parse_envelope(&raw).map(|_| ())
    }

    /// 取标签对应的隐藏 WebView 句柄。
    fn webview_for_tab(tab_id: &str) -> BackendResult<tauri::Webview> {
        let label = win_labels::agent_hidden_label(tab_id);
        crate::host::gui::app_handle()
            .map_err(AgentBrowserError::Internal)?
            // 隐藏窗口是 WebviewWindow，webview 与窗口同 label；按 webview 取，不用
            // get_webview_window（window_form::injection_guard 门禁，0.4.5 起全域禁用）。
            .get_webview(&label)
            .ok_or_else(|| {
                AgentBrowserError::WebviewNotReady(format!("agent 后台浏览器标签已关闭: {tab_id}"))
            })
    }

    /// 分配 label-safe 的标签 id。
    fn next_tab_id(&self, thread_id: &str) -> String {
        let seq = self.seq.fetch_add(1, Ordering::SeqCst);
        format!("{}-{seq}", super::super::agent_browser_tab_id(thread_id))
    }

    fn remember(&self, thread_id: &str, tab_id: &str) {
        let mut tabs = self.tabs.lock().unwrap_or_else(|e| e.into_inner());
        tabs.entry(thread_id.to_string())
            .or_default()
            .push(tab_id.to_string());
    }

    fn forget(&self, thread_id: &str, tab_id: &str) {
        let mut tabs = self.tabs.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(list) = tabs.get_mut(thread_id) {
            list.retain(|item| item != tab_id);
            if list.is_empty() {
                tabs.remove(thread_id);
            }
        }
    }

    fn tabs_of(&self, thread_id: &str) -> Vec<String> {
        self.tabs
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(thread_id)
            .cloned()
            .unwrap_or_default()
    }

    /// 在主线程创建一扇隐藏窗口并加载 `url`。
    ///
    /// macOS 上 NSWindow 必须在主线程创建，而后端方法跑在 tokio 上下文，因此经
    /// `run_on_main_thread` 派发并等结果回传。
    fn build_hidden_window(tab_id: &str, url: &str, data_store: StoreChoice) -> BackendResult<()> {
        let app = crate::host::gui::app_handle().map_err(AgentBrowserError::Internal)?;
        let parsed = url
            .parse::<tauri::Url>()
            .map_err(|e| AgentBrowserError::Validation(format!("{url}: {e}")))?;
        let label = win_labels::agent_hidden_label(tab_id);
        let (tx, rx) = std::sync::mpsc::channel::<Result<(), String>>();
        let handle = app.clone();
        app.run_on_main_thread(move || {
            let mut builder =
                WebviewWindowBuilder::new(&handle, &label, WebviewUrl::External(parsed))
                    // 用户不可见：不进 Dock / Mission Control / Spaces，也不抢焦点。
                    .visible(false)
                    .skip_taskbar(true)
                    .decorations(false)
                    .focused(false)
                    .inner_size(VIEWPORT.0, VIEWPORT.1);
            match data_store {
                StoreChoice::Default => {}
                StoreChoice::Agent(id) => builder = builder.data_store_identifier(id),
                StoreChoice::Ephemeral => builder = builder.incognito(true),
            }
            let result = builder.build().map(|_| ()).map_err(|e| e.to_string());
            let _ = tx.send(result);
        })
        .map_err(|e| {
            AgentBrowserError::Internal(format!("dispatch hidden window build failed: {e}"))
        })?;
        match rx.recv_timeout(BUILD_TIMEOUT) {
            Ok(Ok(())) => Ok(()),
            Ok(Err(message)) => Err(AgentBrowserError::Internal(format!(
                "build hidden agent window failed: {message}"
            ))),
            Err(_) => Err(AgentBrowserError::Timeout(BUILD_TIMEOUT.as_secs())),
        }
    }

    /// 轮询到 `document.readyState === "complete"`；超时按「已可用」返回。
    fn await_ready(tab_id: &str) {
        let deadline = Instant::now() + READY_TIMEOUT;
        while Instant::now() < deadline {
            let Ok(webview) = Self::webview_for_tab(tab_id) else {
                return;
            };
            // `dom_webview::evaluate` 在 macOS 上把结果 `JSON.stringify`，故比对带引号的值。
            match dom_webview::evaluate(&webview, "document.readyState".to_string()) {
                Ok(raw) if raw.trim() == "\"complete\"" => return,
                Ok(_) => {}
                Err(_) => return,
            }
            std::thread::sleep(READY_POLL);
        }
        tracing::debug!(
            target: "stabledge::agent_browser",
            tab_id,
            "hidden agent tab still loading after {}s; proceeding",
            READY_TIMEOUT.as_secs()
        );
    }

    /// 关闭一扇隐藏窗口（幂等）。
    fn destroy_window(tab_id: &str) -> BackendResult<()> {
        let label = win_labels::agent_hidden_label(tab_id);
        let app = crate::host::gui::app_handle().map_err(AgentBrowserError::Internal)?;
        if let Some(window) = app.get_window(&label) {
            window.destroy().map_err(|e| {
                AgentBrowserError::Internal(format!("close hidden agent window failed: {e}"))
            })?;
        }
        Ok(())
    }

    /// 把阻塞的原生调用挪出 tokio worker：`dom_webview::evaluate` / `capture::capture_png`
    /// 内部都会派发到主线程再阻塞等回调。
    async fn blocking<T, F>(task: F) -> BackendResult<T>
    where
        F: FnOnce() -> BackendResult<T> + Send + 'static,
        T: Send + 'static,
    {
        tokio::task::spawn_blocking(task)
            .await
            .map_err(|e| AgentBrowserError::Internal(format!("hidden backend join: {e}")))?
    }
}

impl BrowserBackend for WebkitHiddenBackend {
    fn kind(&self) -> BackendKind {
        BackendKind::WebkitHidden
    }

    fn isolated_identity_persistent(&self) -> bool {
        custom_store_available(darwin_major())
    }

    fn open<'a>(
        &'a self,
        thread_id: &'a str,
        url: &'a str,
        reuse_tab: Option<&'a str>,
    ) -> BoxFuture<'a, BackendResult<OpenOutcome>> {
        Box::pin(async move {
            // 复用：目标窗口还在就地导航；已被关掉则退化成新开。
            if let Some(tab_id) = reuse_tab {
                if Self::webview_for_tab(tab_id).is_ok() {
                    let tab = tab_id.to_string();
                    let target = url.to_string();
                    Self::blocking(move || {
                        let webview = Self::webview_for_tab(&tab)?;
                        let parsed = target
                            .parse::<tauri::Url>()
                            .map_err(|e| AgentBrowserError::Validation(format!("{target}: {e}")))?;
                        webview.navigate(parsed).map_err(|e| {
                            AgentBrowserError::Internal(format!("navigate failed: {e}"))
                        })?;
                        Self::await_ready(&tab);
                        Ok(())
                    })
                    .await?;
                    return Ok(OpenOutcome::tab(tab_id));
                }
            }

            let tab_id = self.next_tab_id(thread_id);
            Self::build_hidden_window(&tab_id, url, self.data_store())?;
            let ready_tab = tab_id.clone();
            Self::blocking(move || {
                Self::await_ready(&ready_tab);
                Ok(())
            })
            .await?;
            self.remember(thread_id, &tab_id);
            tracing::info!(
                target: "stabledge::agent_browser",
                thread_id,
                tab_id = %tab_id,
                "hidden agent tab opened"
            );
            Ok(OpenOutcome::tab(tab_id))
        })
    }

    fn click<'a>(
        &'a self,
        _thread_id: &'a str,
        tab_id: &'a str,
        selector: &'a str,
    ) -> BoxFuture<'a, BackendResult<()>> {
        Box::pin(async move { Self::run_checked(tab_id, dom::click_script(selector)).await })
    }

    fn type_text<'a>(
        &'a self,
        _thread_id: &'a str,
        tab_id: &'a str,
        selector: &'a str,
        text: &'a str,
    ) -> BoxFuture<'a, BackendResult<()>> {
        Box::pin(async move { Self::run_checked(tab_id, dom_webview::type_script(selector, text)).await })
    }

    fn evaluate<'a>(
        &'a self,
        _thread_id: &'a str,
        tab_id: &'a str,
        script: String,
    ) -> BoxFuture<'a, BackendResult<String>> {
        Box::pin(async move {
            let tab = tab_id.to_string();
            Self::blocking(move || {
                let webview = Self::webview_for_tab(&tab)?;
                dom_webview::evaluate(&webview, script)
            })
            .await
        })
    }

    fn screenshot_png<'a>(
        &'a self,
        _thread_id: &'a str,
        tab_id: &'a str,
    ) -> BoxFuture<'a, BackendResult<Vec<u8>>> {
        Box::pin(async move {
            let tab = tab_id.to_string();
            Self::blocking(move || {
                let webview = Self::webview_for_tab(&tab)?;
                capture::capture_png(&webview)
            })
            .await
        })
    }

    fn close_tab<'a>(
        &'a self,
        thread_id: &'a str,
        tab_id: &'a str,
    ) -> BoxFuture<'a, BackendResult<()>> {
        Box::pin(async move {
            Self::destroy_window(tab_id)?;
            self.forget(thread_id, tab_id);
            Ok(())
        })
    }

    fn close_all<'a>(&'a self, thread_id: &'a str) -> BoxFuture<'a, BackendResult<()>> {
        Box::pin(async move {
            for tab_id in self.tabs_of(thread_id) {
                if let Err(error) = Self::destroy_window(&tab_id) {
                    tracing::warn!(
                        target: "stabledge::agent_browser",
                        thread_id,
                        tab_id = %tab_id,
                        %error,
                        "close hidden agent tab failed; dropping bookkeeping anyway"
                    );
                }
                self.forget(thread_id, &tab_id);
            }
            Ok(())
        })
    }

    fn shutdown_all<'a>(&'a self) -> BoxFuture<'a, BackendResult<()>> {
        Box::pin(async move {
            let threads: Vec<String> = self
                .tabs
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .keys()
                .cloned()
                .collect();
            for thread_id in threads {
                let _ = self.close_all(&thread_id).await;
            }
            Ok(())
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::sync::Arc;

    fn backend_with_root(root: PathBuf) -> WebkitHiddenBackend {
        WebkitHiddenBackend::new(Arc::new(move || root.clone()))
    }

    fn test_backend() -> WebkitHiddenBackend {
        backend_with_root(PathBuf::from("/tmp/stabledge-test"))
    }

    /// data store 选错会让「关闭登录态共享」失效（agent 拿到用户的登录态），
    /// 或反过来让共享失灵，因此两个方向都要钉住。
    #[test]
    fn picks_data_store_by_login_sharing() {
        let root = PathBuf::from("/u");
        let shared = backend_with_root(profile::edge_profile_root_for(&root, true));
        assert_eq!(
            shared.data_store(),
            StoreChoice::Default,
            "共享态必须用默认 data store，才能与用户浏览器同源"
        );
        let isolated = backend_with_root(profile::edge_profile_root_for(&root, false));
        assert_ne!(
            isolated.data_store(),
            StoreChoice::Default,
            "独立身份绝不能落到默认 data store"
        );
    }

    /// 标签簿记：分配即记账、关闭即销账，`tabs` 顺序稳定。
    #[test]
    fn tracks_tabs_per_thread_in_creation_order() {
        let backend = test_backend();
        let first = backend.next_tab_id("thread-a");
        let second = backend.next_tab_id("thread-a");
        let other = backend.next_tab_id("thread-b");
        backend.remember("thread-a", &first);
        backend.remember("thread-a", &second);
        backend.remember("thread-b", &other);

        assert_eq!(backend.tabs_of("thread-a"), vec![first.clone(), second]);
        assert_eq!(backend.tabs_of("thread-b"), vec![other]);

        backend.forget("thread-a", &first);
        assert_eq!(backend.tabs_of("thread-a").len(), 1);
        assert!(!backend.tabs_of("thread-a").contains(&first));
    }

    /// 同一 thread 的标签 id 必须互不相同，否则窗口 label 会撞。
    #[test]
    fn tab_ids_are_unique_and_label_safe() {
        let backend = test_backend();
        let a = backend.next_tab_id("thread/with:unsafe chars");
        let b = backend.next_tab_id("thread/with:unsafe chars");
        assert_ne!(a, b);
        for id in [&a, &b] {
            assert!(
                id.chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'),
                "tab id must be label-safe: {id}"
            );
        }
    }

    /// 空 thread 销账不应留下空列表。
    #[test]
    fn forgetting_last_tab_drops_thread_entry() {
        let backend = test_backend();
        let tab = backend.next_tab_id("thread-a");
        backend.remember("thread-a", &tab);
        backend.forget("thread-a", &tab);
        assert!(backend.tabs.lock().unwrap().get("thread-a").is_none());
    }
}
