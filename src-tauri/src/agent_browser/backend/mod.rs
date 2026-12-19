//! agent 浏览器**后端抽象**：服务层只依赖本 trait，不感知底层是内嵌 WebView2
//! 还是独立的 headless Edge 进程。
//!
//! 边界约定：
//! - 后端负责「拿到一个可操作的页面并在其上执行动作」，不做 URL 校验、不落盘、
//!   不解析会话——这些留在 [`super::service`]。
//! - 标签身份（`tab_id`）由后端分配并保证在同一 thread 内唯一；服务层只把它当
//!   不透明字符串记账。
//! - 求值统一返回 **原始 JSON 字符串**（`{ ok, value | error }` 信封由
//!   [`super::dom`] 生成 / 解析），两种后端因此共用同一套 DOM 脚本。
//!
//! 异步返回值沿用仓内 `credentials::broker` 的 `BoxFuture` 写法（不引入
//! `async-trait`），保证 trait 对象安全。

use super::cookies::{cdp::InjectReport, CookieRecord};
use super::AgentBrowserError;
use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;

/// macOS 的 agent 后台浏览器：隐藏 WKWebView 独立窗口（本平台图形版默认后端）。
#[cfg(all(target_os = "macos", feature = "gui"))]
pub mod webkit_hidden;
#[cfg(all(target_os = "macos", feature = "gui"))]
mod webkit_store;
#[cfg(not(feature = "gui"))]
pub mod unavailable;
#[cfg(feature = "gui")]
pub mod webview2;

/// 系统 Edge 用不了时的兜底后端：图形版是内嵌 WebView2；纯终端宿主没有 WebView，
/// 用回 `AGENT_BROWSER_UNAVAILABLE` 的占位后端。
#[cfg(feature = "gui")]
pub fn fallback() -> std::sync::Arc<dyn BrowserBackend> {
    std::sync::Arc::new(webview2::WebView2Backend)
}

/// 系统 Edge 用不了时的兜底后端：图形版是内嵌 WebView2；纯终端宿主没有 WebView，
/// 用回 `AGENT_BROWSER_UNAVAILABLE` 的占位后端。
#[cfg(not(feature = "gui"))]
pub fn fallback() -> std::sync::Arc<dyn BrowserBackend> {
    std::sync::Arc::new(unavailable::UnavailableBackend)
}

/// 对象安全的异步返回值别名。
pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// 后端操作结果。
pub type BackendResult<T> = Result<T, AgentBrowserError>;

/// 后端种类（用于日志 / 设置页只读展示）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum BackendKind {
    /// 复用编辑区内嵌 WebView2 标签（历史实现，作为兜底）。
    // 11-23：写死取值。含数字时 serde 的 snake_case 得 `web_view2`、specta 生成 `web_view_2`，
    // 前端按 `webview2` 判断，三处对不上，设置页回落时把引擎误显示成 Edge。
    #[serde(rename = "webview2")]
    WebView2,
    /// 系统 Edge headless 进程 + CDP（Windows 默认）。
    EdgeCdp,
    /// 隐藏 WKWebView 独立窗口（macOS 默认）。Safari 不支持 CDP，故本平台不走
    /// [`BackendKind::EdgeCdp`]，除非用户另外装了 Chromium 系浏览器。
    WebkitHidden,
}

/// `open` 的结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpenOutcome {
    /// 实际承载页面的 `tab_id`。
    pub tab_id: String,
    /// 需要转达给 agent 的附加说明（例如反爬升级 / 仍被拦截）。
    pub notice: Option<String>,
    /// 为 `true` 表示后端进程已重启、本 thread 之前的所有标签均已失效，
    /// 调用方须清空旧标签簿记。
    pub session_restarted: bool,
}

impl OpenOutcome {
    pub fn tab(tab_id: impl Into<String>) -> Self {
        Self {
            tab_id: tab_id.into(),
            notice: None,
            session_restarted: false,
        }
    }
}

/// agent 浏览器后端。所有方法都以 `thread_id` 为隔离单位。
pub trait BrowserBackend: Send + Sync + std::fmt::Debug {
    /// 后端种类。
    fn kind(&self) -> BackendKind;

    /// 打开页面：`reuse_tab` 为 `Some` 时在该标签内导航，否则新开标签。
    fn open<'a>(
        &'a self,
        thread_id: &'a str,
        url: &'a str,
        reuse_tab: Option<&'a str>,
    ) -> BoxFuture<'a, BackendResult<OpenOutcome>>;

    /// 把会话标记为常驻：豁免空闲回收与超额淘汰，只能由 `close` 或宿主退出收掉。
    ///
    /// 默认空实现：内嵌 WebView2 没有独立浏览器进程，无所谓回收。
    fn set_keep_alive<'a>(&'a self, thread_id: &'a str, keep_alive: bool) -> BoxFuture<'a, ()> {
        let _ = (thread_id, keep_alive);
        Box::pin(async {})
    }

    /// 点击选择器元素。
    fn click<'a>(
        &'a self,
        thread_id: &'a str,
        tab_id: &'a str,
        selector: &'a str,
    ) -> BoxFuture<'a, BackendResult<()>>;

    /// 向输入框写入文本。
    fn type_text<'a>(
        &'a self,
        thread_id: &'a str,
        tab_id: &'a str,
        selector: &'a str,
        text: &'a str,
    ) -> BoxFuture<'a, BackendResult<()>>;

    /// 在页面上求值脚本，返回结果的**原始 JSON 字符串**。
    fn evaluate<'a>(
        &'a self,
        thread_id: &'a str,
        tab_id: &'a str,
        script: String,
    ) -> BoxFuture<'a, BackendResult<String>>;

    /// 捕获页面内容为 PNG 字节。
    fn screenshot_png<'a>(
        &'a self,
        thread_id: &'a str,
        tab_id: &'a str,
    ) -> BoxFuture<'a, BackendResult<Vec<u8>>>;

    /// 关闭单个标签。
    fn close_tab<'a>(
        &'a self,
        thread_id: &'a str,
        tab_id: &'a str,
    ) -> BoxFuture<'a, BackendResult<()>>;

    /// 关闭该 thread 的全部标签并释放后端资源。
    fn close_all<'a>(&'a self, thread_id: &'a str) -> BoxFuture<'a, BackendResult<()>>;

    /// 向当前焦点元素派发一次按键（如 `Enter`）。默认实现用 DOM `KeyboardEvent`
    /// 模拟并在 Enter 时触发所属表单 `requestSubmit`；CDP 后端派发真实按键。
    fn press_key<'a>(
        &'a self,
        thread_id: &'a str,
        tab_id: &'a str,
        key: &'a str,
    ) -> BoxFuture<'a, BackendResult<()>> {
        Box::pin(async move {
            self.evaluate(thread_id, tab_id, synthetic_key_script(key))
                .await
                .map(|_| ())
        })
    }

    /// 是否支持 Cookie 导入 / 导出（内嵌 WebView2 与用户共享同一 Profile，无需同步）。
    fn supports_cookie_sync(&self) -> bool {
        false
    }

    /// 实际承载的浏览器产品名（如 `Google Chrome`），供设置页显示。
    ///
    /// 只有 CDP 后端有意义：macOS 上它可能是 Edge / Chrome / Brave 等任意一款，而
    /// [`BackendKind`] 一律记作 `EdgeCdp`。其它后端返回 `None`。
    fn engine_name(&self) -> Option<String> {
        None
    }

    /// 「不共享」时 agent 的独立身份能否跨标签 / 重启保留。
    ///
    /// 默认 `true`（Edge 用独立 user-data-dir）。macOS 14 以下的隐藏 WKWebView 只能用
    /// 非持久 data store 隔离，返回 `false`，设置页据此提示。
    fn isolated_identity_persistent(&self) -> bool {
        true
    }

    /// 向该 thread 的浏览器注入 Cookie，返回成功 / 失败条数。不支持的后端返回全 0。
    fn set_cookies<'a>(
        &'a self,
        thread_id: &'a str,
        cookies: Vec<CookieRecord>,
    ) -> BoxFuture<'a, BackendResult<InjectReport>> {
        let _ = (thread_id, cookies);
        Box::pin(async { Ok(InjectReport::default()) })
    }

    /// 导出该 thread 浏览器里的全部 Cookie。不支持的后端返回空。
    fn get_cookies<'a>(
        &'a self,
        thread_id: &'a str,
    ) -> BoxFuture<'a, BackendResult<Vec<CookieRecord>>> {
        let _ = thread_id;
        Box::pin(async { Ok(Vec::new()) })
    }

    /// 关闭全部 thread 的浏览器（切换 profile / 登录态共享开关后调用，下次 `open`
    /// 冷启动到新目录）。
    fn shutdown_all<'a>(&'a self) -> BoxFuture<'a, BackendResult<()>> {
        Box::pin(async { Ok(()) })
    }

    /// 能否给单个 thread 换用独立 profile（外部任务会话隔离用，见 `service::external`）。
    /// 内嵌 WebView2 与用户共用身份，不能。
    fn supports_isolated_profile(&self) -> bool {
        false
    }

    /// 能否拦截页面内的全部 `file://` 请求并逐个判定（Edge 后端的 `file_guard`）。
    /// 拦不住的后端入口就拒绝 `file://`，否则页面里的链接、iframe 会绕过入口判定。
    fn intercepts_file_requests(&self) -> bool {
        false
    }

    /// 给某 thread 指定（`Some`）或取消（`None`）独立 profile 目录。与原设置不同且该 thread
    /// 有进程在跑时先关掉它（换目录必须冷启动），此时返回 `true`。
    fn set_profile_override<'a>(
        &'a self,
        thread_id: &'a str,
        dir: Option<PathBuf>,
    ) -> BoxFuture<'a, bool> {
        let _ = (thread_id, dir);
        Box::pin(async { false })
    }
}

/// 生成「对焦点元素派发键盘事件」脚本；Enter 额外触发所属 `<form>` 提交。
pub fn synthetic_key_script(key: &str) -> String {
    let key_json = serde_json::to_string(key).unwrap_or_else(|_| "\"Enter\"".into());
    format!(
        r#"(() => {{
  const KEY = {key_json};
  const target = document.activeElement || document.body;
  const init = {{ key: KEY, code: KEY, bubbles: true, cancelable: true }};
  if (KEY === "Enter") {{ init.keyCode = 13; init.which = 13; }}
  for (const type of ["keydown", "keypress", "keyup"]) {{
    target.dispatchEvent(new KeyboardEvent(type, init));
  }}
  if (KEY === "Enter" && target.form && typeof target.form.requestSubmit === "function") {{
    target.form.requestSubmit();
  }}
  return true;
}})()"#
    )
}

#[cfg(test)]
pub(crate) mod mock;

#[cfg(test)]
mod wire_tests {
    use super::BackendKind;

    /// 前端 `platform/agentBrowser.ts` 按这两个值判断后端种类。
    #[test]
    fn backend_kind_wire_values() {
        let wire = |kind| serde_json::to_value(kind).unwrap();
        assert_eq!(wire(BackendKind::WebView2), "webview2");
        assert_eq!(wire(BackendKind::EdgeCdp), "edge_cdp");
    }
}
