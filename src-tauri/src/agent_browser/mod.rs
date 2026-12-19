//! Agent 浏览器工具的 Host 侧模块。
//!
//! agent 的 `browser_*` 工具经本模块操控一个**对用户不可见**的浏览器。本模块是
//! 三层边界里的「Host AgentBrowser 服务」层真相源：
//!
//! - [`mod@self`]（本文件）：进程内共享状态 [`AgentBrowserState`]（会话簿记 +
//!   当前后端）、`thread_id` / `tab_id` 校验与领域错误
//!   [`AgentBrowserError`]。
//! - [`service`]：浏览器控制逻辑（open / navigate / screenshot / click / type /
//!   get_text / execute_js / tabs / close）与会话解析 `resolve_target`。
//! - [`backend`]：后端抽象 [`backend::BrowserBackend`]；实现有系统 Edge headless +
//!   CDP（默认，两种构建都有）与兜底（图形版是内嵌 WebView2，纯终端宿主是回
//!   `AGENT_BROWSER_UNAVAILABLE` 的占位后端）。
//! - `capture` / `dom_webview`（只进图形版）：WebView2 后端专用的原生快照与原生求值；
//!   [`dom`] 里的脚本生成与信封解析同时被两种后端复用。
//!
//! Security Gateway 路由 `routes/browser_tool.rs` 只做反序列化 + 调本模块服务 +
//! JSON 映射，不持有 WebView 句柄、不抓屏、不落盘（见 `docs/工程化强制性要求.md`
//! §7.1）。

pub mod backend;
#[cfg(feature = "gui")]
pub mod capture;
pub mod cookies;
pub mod dom;
#[cfg(feature = "gui")]
pub mod dom_webview;
pub mod edge;
mod error;
pub mod file_access;
mod ids;
#[cfg(feature = "gui")]
pub mod island_mode;
#[cfg(feature = "gui")]
pub mod offscreen_capture;
pub mod profile;
pub mod scroll;
pub mod service;
mod session;
pub mod settings;
mod startup;
/// 系统浏览器接管（读取用户当前页面 / 截图）：进程与窗口枚举、标题清洗等辅助项
/// 只服务于 `system_browser::windows`。非 Windows 下 `read_page` / `capture_png`
/// 走同文件的不支持分支，这些辅助项随之无消费者，保留形态待其它平台后端接入。
#[cfg(feature = "gui")]
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub mod system_browser;
pub mod system_edge;
pub mod tab_memory;
pub mod user_tab;

pub use error::AgentBrowserError;
#[cfg(any(feature = "gui", test))]
pub use ids::agent_browser_tab_id;
pub use ids::validate_thread_id;
pub use session::{AgentBrowserSession, TabInfo};

use backend::BrowserBackend;
use std::collections::HashMap;
use std::sync::Arc;

/// agent 会话浏览器标签 id 前缀（`agent-<thread>`）。
pub const AGENT_BROWSER_TAB_PREFIX: &str = "agent-";

/// `browser_open` 不带 URL 时的默认空白页。
pub const DEFAULT_OPEN_URL: &str = "about:blank";

/// DOM 求值 / 文本提取结果的最大字符数（防止超大页面文本撑爆通道）。
///
/// 这是所有动作的宿主硬上限。sidecar 的
/// `python/app/tools/browser_constants.py::BROWSER_GET_TEXT_MODEL_MAX_CHARS` 是 get_text
/// 交给模型的软上限，有意更低以省 token，必须 ≤ 本值（parity 测试读本行）。
pub const DOM_RESULT_MAX_CHARS: usize = 16_000;

/// 脱敏替换文本。
pub const REDACTED: &str = "***";

/// 本机能否跑 agent 后台浏览器（找得到系统 Edge 即可）。两种构建都编：纯终端宿主的
/// 能力表据此决定要不要向 sidecar 暴露 `browser_*` 工具。
pub fn backend_probe() -> bool {
    edge::locate::locate_edge().is_some()
}

/// 关停全部 agent 浏览器实例并清空会话登记。
///
/// 宿主退出、退出登录、切换账号都必须经过这里。宿主进程消失时 Edge 有 Job Object 与
/// 「调试管道断开即自行关闭」两条兜底，但退出登录、切换账号时宿主还活着，只能靠这里收。
pub async fn shutdown_all(state: &tokio::sync::RwLock<AgentBrowserState>) {
    let backend = state.read().await.backend();
    if let Err(error) = backend.shutdown_all().await {
        tracing::warn!(
            target: "stabledge::agent_browser",
            %error,
            "agent browser shutdown_all failed; job object / pipe closure will reap leftovers"
        );
    }
    state.write().await.clear_sessions();
}

/// 进程内共享的 agent 浏览器状态。
///
/// 由 Security Gateway 路由（经服务层）与 `browser_tab_*` 命令共享：
/// - `backend`：当前生效的浏览器后端（启动时选定，进程内不变）。
/// - `sessions_by_thread`：thread → agent 会话（`browser_open` 建立）。
/// - `embedded_tabs`：Host 记录的内嵌浏览器标签状态（当前可见 / 最近一次使用，见
///   [`tab_memory`]）；agent 动作**不会**隐式回退到它们。
#[derive(Debug)]
pub struct AgentBrowserState {
    backend: Arc<dyn BrowserBackend>,
    sessions_by_thread: HashMap<String, AgentBrowserSession>,
    embedded_tabs: tab_memory::EmbeddedTabMemory,
    /// 当前账号的用户根目录（读设置 / 保管箱用）；单测与早期启动可为 `None`。
    user_root: Option<std::path::PathBuf>,
    /// thread → 本会话经 `login` / `fill_generated_password` 用过的密码明文；
    /// `get_text` / `execute_js` 返回值命中即替换为 `***`，防止密码回流到模型。
    redactions: HashMap<String, Vec<String>>,
}

impl Default for AgentBrowserState {
    fn default() -> Self {
        Self::with_backend(backend::fallback())
    }
}

impl AgentBrowserState {
    // 应用启动用的 `for_account`（选后端并接上 fs_guard 判定器）在 `startup.rs`。

    /// 用指定后端构造状态。
    pub fn with_backend(backend: Arc<dyn BrowserBackend>) -> Self {
        Self {
            backend,
            sessions_by_thread: HashMap::new(),
            embedded_tabs: tab_memory::EmbeddedTabMemory::default(),
            user_root: None,
            redactions: HashMap::new(),
        }
    }

    /// 登记一段需要脱敏的明文（密码）。空串忽略；同一 thread 去重。
    pub fn add_redaction(&mut self, thread_id: &str, secret: &str) {
        if secret.is_empty() {
            return;
        }
        let list = self.redactions.entry(thread_id.to_string()).or_default();
        if !list.iter().any(|s| s == secret) {
            list.push(secret.to_string());
        }
    }

    /// 把文本中命中的密码替换为 `***`。
    pub fn redact(&self, thread_id: &str, text: String) -> String {
        match self.redactions.get(thread_id) {
            Some(list) if !list.is_empty() => list
                .iter()
                .fold(text, |acc, secret| acc.replace(secret, REDACTED)),
            _ => text,
        }
    }

    /// 绑定用户根目录（设置真相源 `tap.db` 与保管箱所在）。
    pub fn with_user_root(mut self, user_root: std::path::PathBuf) -> Self {
        self.user_root = Some(user_root);
        self
    }

    /// 切换账号：改绑新账号的用户根目录，清空内嵌标签记录与各 thread 记住的 Cookie 来源
    /// （旧账号的标签与 Profile 不能再被读写）。由 `state::account_switch` 在发布新作用域后调用。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub fn rebind_account(&mut self, user_root: std::path::PathBuf) {
        self.user_root = Some(user_root);
        self.clear_browser_tabs();
        cookies::source::forget_all();
    }

    /// 当前绑定的用户根目录。
    pub fn user_root(&self) -> Option<&std::path::Path> {
        self.user_root.as_deref()
    }

    /// 当前后端（克隆 `Arc`，调用方应在释放状态锁后再 await 后端操作）。
    pub fn backend(&self) -> Arc<dyn BrowserBackend> {
        self.backend.clone()
    }

    /// 记录某 thread 打开 / 导航了一个标签：不存在则追加，存在则更新 URL；该标签
    /// 成为活动标签。返回会话快照。
    pub fn record_tab(&mut self, thread_id: &str, tab_id: &str, url: &str) -> AgentBrowserSession {
        let session = self
            .sessions_by_thread
            .entry(thread_id.to_string())
            .or_insert_with(|| AgentBrowserSession {
                tabs: Vec::new(),
                active_tab: tab_id.to_string(),
                touched_hosts: Vec::new(),
                cookies_dirty: false,
            });
        match session.tabs.iter_mut().find(|t| t.tab_id == tab_id) {
            Some(tab) => tab.url = url.to_string(),
            None => session.tabs.push(TabInfo {
                tab_id: tab_id.to_string(),
                url: url.to_string(),
            }),
        }
        if let Some(host) = cookies::host_of(url) {
            if !session.touched_hosts.contains(&host) {
                session.touched_hosts.push(host);
            }
        }
        session.active_tab = tab_id.to_string();
        session.cookies_dirty = true;
        session.clone()
    }

    /// agent 用过某 thread 的会话（动作已按标签解析）：标记待回写 Cookie。没有会话时忽略。
    pub fn mark_cookies_dirty(&mut self, thread_id: &str) {
        if let Some(session) = self.sessions_by_thread.get_mut(thread_id) {
            session.cookies_dirty = true;
        }
    }

    /// 取出并清掉待回写标记；没有会话时为 `false`。
    pub fn take_cookies_dirty(&mut self, thread_id: &str) -> bool {
        self.sessions_by_thread
            .get_mut(thread_id)
            .is_some_and(|session| std::mem::take(&mut session.cookies_dirty))
    }

    /// 切换某 thread 的活动标签；标签不属于该 thread 时返回 `false`。
    pub fn set_active_tab(&mut self, thread_id: &str, tab_id: &str) -> bool {
        let Some(session) = self.sessions_by_thread.get_mut(thread_id) else {
            return false;
        };
        if !session.tabs.iter().any(|t| t.tab_id == tab_id) {
            return false;
        }
        session.active_tab = tab_id.to_string();
        true
    }

    /// 移除某 thread 的一个标签；若移除后没有标签则整个会话一并移除。
    /// 返回 `(是否存在该标签, 会话是否已清空)`。
    pub fn remove_tab(&mut self, thread_id: &str, tab_id: &str) -> (bool, bool) {
        let Some(session) = self.sessions_by_thread.get_mut(thread_id) else {
            return (false, true);
        };
        let before = session.tabs.len();
        session.tabs.retain(|t| t.tab_id != tab_id);
        let existed = session.tabs.len() != before;
        if session.tabs.is_empty() {
            self.sessions_by_thread.remove(thread_id);
            return (existed, true);
        }
        if session.active_tab == tab_id {
            session.active_tab = session.tabs[session.tabs.len() - 1].tab_id.clone();
        }
        (existed, false)
    }

    /// 取某 thread 的 agent 浏览器会话。
    pub fn session_for_thread(&self, thread_id: &str) -> Option<AgentBrowserSession> {
        self.sessions_by_thread.get(thread_id).cloned()
    }

    /// 移除并返回某 thread 的 agent 浏览器会话。
    pub fn remove_session(&mut self, thread_id: &str) -> Option<AgentBrowserSession> {
        self.redactions.remove(thread_id);
        self.sessions_by_thread.remove(thread_id)
    }

    /// 后端进程重启后旧标签全部失效：清空标签簿记但保留 `touched_hosts`（Cookie 回写
    /// 仍需知道访问过哪些站点）。
    pub fn reset_tabs(&mut self, thread_id: &str) {
        if let Some(session) = self.sessions_by_thread.get_mut(thread_id) {
            session.tabs.clear();
            session.active_tab.clear();
        }
    }

    /// 当前有会话的全部 thread id。
    pub fn session_threads(&self) -> Vec<String> {
        self.sessions_by_thread.keys().cloned().collect()
    }

    /// 清空全部会话簿记（后端进程已由调用方关停）。
    pub fn clear_sessions(&mut self) {
        self.sessions_by_thread.clear();
        self.redactions.clear();
    }
    // 内嵌浏览器标签记录（active / 最近使用）的方法在 `tab_memory.rs`。
}

#[cfg(test)]
mod tests;
