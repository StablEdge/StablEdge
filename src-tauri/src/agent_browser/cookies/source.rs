//! 登录态来源：从工作台内嵌浏览器的**哪个 Profile** 读 / 写 Cookie。
//!
//! 内嵌浏览器标签按身份各用一个 WebView2 Profile（`browser_identities/<id>`，默认身份是
//! `browser_identities/default`），主窗口 WebView 的 Profile 与它们都不共享，所以不能再从
//! 主窗口读。选择规则（[`select_source`]，纯函数，输入是 [`SourceHints`] 与 [`SourceProbe`]）：
//! 1. 当前可见的内嵌标签还活着 → 用这个标签的 WebView（它的 Profile 就是它的身份）；
//! 2. 否则最近一次使用的内嵌标签还活着 → 用它的 WebView。标签被浮层挂起、切到对话页而隐藏时
//!    「当前可见」会被清空，但「最近一次使用」保留（见 [`crate::agent_browser::tab_memory`]）；
//! 3. 否则最近一次使用的标签所属身份的 Profile 目录还在 → 用隐藏的临时 WebView 绑定它去读；
//! 4. 最后才用默认身份的 Profile；
//! 5. 旧版共享 Profile 的迁移还没做决定（保留 / 复制 / 清空）时第 4 步**不回退**任何目录，返回
//!    [`CookieSource::Unavailable`] 和提示。
//!
//! 从标签读取失败时（WebView 未就绪、超时等），[`read_with_fallback`] 改按该标签身份的 Profile
//! 用隐藏 WebView 再读一次；隐藏 WebView 同样先走 `Network.getAllCookies`，`partitionKey` 得以保留。
//!
//! 每个 thread 最近一次用的来源会被记住（[`remember`] / [`recall`]），回写时写回同一个
//! Profile；只记 label 或目录，不记 Cookie。
//!
//! 宿主探测 `HostProbe` 在 `host_probe.rs`（只进图形版）；纯终端宿主的 [`resolve`] 恒回
//! `LOGIN_SOURCE_WEBVIEW_UNAVAILABLE`。

use super::{notes, CookieRecord};
use crate::agent_browser::AgentBrowserError;
use std::collections::HashMap;
#[cfg(any(feature = "gui", test))]
use std::path::Path;
use std::path::PathBuf;
use std::sync::{LazyLock, Mutex};

#[cfg(feature = "gui")]
pub use super::host_probe::resolve;

#[cfg(test)]
#[path = "source_tests.rs"]
mod tests;

/// 日志里的来源类型（不含 label 或路径）。
pub const KIND_TAB: &str = "tab";
pub const KIND_PROFILE: &str = "profile";
pub const KIND_UNAVAILABLE: &str = "unavailable";

/// Cookie 的读写来源。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CookieSource {
    /// 内嵌浏览器标签（WebView label）；`profile` 是它的身份目录，读取失败时按它回退。
    Tab {
        label: String,
        profile: Option<PathBuf>,
    },
    /// 身份 Profile 目录（用隐藏 WebView 绑定）。
    Profile { data_dir: PathBuf },
    /// 不可读写；`code` 与 `note` 见 [`notes`]。
    Unavailable {
        code: &'static str,
        note: &'static str,
    },
}

impl CookieSource {
    fn unavailable(code: &'static str, note: &'static str) -> Self {
        Self::Unavailable { code, note }
    }

    /// 给模型看的提示（只有 `Unavailable` 有）。
    pub fn note(&self) -> Option<String> {
        match self {
            Self::Unavailable { code, note } => Some(notes::tagged(code, note)),
            _ => None,
        }
    }

    /// 日志用的来源类型。
    pub fn kind(&self) -> &'static str {
        match self {
            Self::Tab { .. } => KIND_TAB,
            Self::Profile { .. } => KIND_PROFILE,
            Self::Unavailable { .. } => KIND_UNAVAILABLE,
        }
    }

    /// 从标签读取失败时的退路：同一身份的 Profile 目录。
    pub fn fallback(&self) -> Option<CookieSource> {
        match self {
            Self::Tab {
                profile: Some(dir), ..
            } => Some(Self::Profile {
                data_dir: dir.clone(),
            }),
            _ => None,
        }
    }
}

/// 默认身份 Profile 的状态。
#[cfg(any(feature = "gui", test))]
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DefaultProfile {
    Ready(PathBuf),
    /// 旧版共享 Profile 迁移还没做决定。
    MigrationPending,
    Failed,
}

/// 某个内嵌浏览器标签的状态。
#[cfg(any(feature = "gui", test))]
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ActiveTab {
    None,
    /// 标签的 WebView 还在（label）。
    Live(String),
    /// 账号作用域切换中，拿不到当前账号的 label。
    ScopeSwitching,
}

/// 选择来源用的宿主记录（来自 [`crate::agent_browser::AgentBrowserState::cookie_source_hints`]）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SourceHints {
    pub active_tab: Option<String>,
    pub active_profile: Option<PathBuf>,
    pub last_used_tab: Option<String>,
    pub last_used_profile: Option<PathBuf>,
}

/// 选择来源所需的宿主信息；单测注入假实现。
#[cfg(any(feature = "gui", test))]
pub trait SourceProbe {
    /// 按 tab_id 查标签的 WebView 是否还活着。
    fn tab(&self, tab_id: &str) -> ActiveTab;
    /// 身份 Profile 目录是否还可用（存在且属于当前账号）。
    fn profile_ready(&self, data_dir: &Path) -> bool;
    fn default_profile(&self) -> DefaultProfile;
}

#[cfg(any(feature = "gui", test))]
fn scope_switching() -> CookieSource {
    CookieSource::unavailable(notes::CODE_SCOPE_SWITCHING, notes::NOTE_SCOPE_SWITCHING)
}

/// 按模块文档的规则选择来源。
#[cfg(any(feature = "gui", test))]
pub fn select_source(hints: &SourceHints, probe: &dyn SourceProbe) -> CookieSource {
    let candidates = [
        (hints.active_tab.as_deref(), hints.active_profile.as_ref()),
        (
            hints.last_used_tab.as_deref(),
            hints.last_used_profile.as_ref(),
        ),
    ];
    for (tab_id, profile) in candidates {
        let Some(tab_id) = tab_id else { continue };
        match probe.tab(tab_id) {
            ActiveTab::Live(label) => {
                return CookieSource::Tab {
                    label,
                    profile: profile.cloned(),
                }
            }
            ActiveTab::ScopeSwitching => return scope_switching(),
            ActiveTab::None => {}
        }
    }
    if let Some(dir) = hints.last_used_profile.as_ref() {
        if probe.profile_ready(dir) {
            return CookieSource::Profile {
                data_dir: dir.clone(),
            };
        }
    }
    match probe.default_profile() {
        DefaultProfile::Ready(data_dir) => CookieSource::Profile { data_dir },
        DefaultProfile::MigrationPending => CookieSource::unavailable(
            notes::CODE_PROFILE_MIGRATION_PENDING,
            notes::NOTE_PROFILE_MIGRATION_PENDING,
        ),
        DefaultProfile::Failed => {
            CookieSource::unavailable(notes::CODE_SOURCE_FAILED, notes::NOTE_SOURCE_FAILED)
        }
    }
}

/// 一次读取的结果：Cookie、实际用到的来源（成功时）与给模型的提示（失败 / 不可用时）。
#[derive(Debug, Default)]
pub struct ReadOutcome {
    pub records: Vec<CookieRecord>,
    pub used: Option<CookieSource>,
    pub note: Option<String>,
}

/// 从 `source` 读取；标签读取失败时按它的身份 Profile 再读一次。读到 0 条不算失败、不出提示。
pub fn read_with_fallback(
    source: CookieSource,
    read: impl Fn(&CookieSource) -> Result<Vec<CookieRecord>, AgentBrowserError>,
) -> ReadOutcome {
    if let Some(note) = source.note() {
        return ReadOutcome {
            note: Some(note),
            ..ReadOutcome::default()
        };
    }
    let first_error = match read(&source) {
        Ok(records) => {
            return ReadOutcome {
                records,
                used: Some(source),
                note: None,
            }
        }
        Err(e) => e,
    };
    tracing::warn!(target: "stabledge::agent_browser", source = source.kind(), error = %first_error, "read embedded browser cookies failed");
    if let Some(fallback) = source.fallback() {
        match read(&fallback) {
            Ok(records) => {
                tracing::info!(target: "stabledge::agent_browser", count = records.len(), "embedded browser cookies read from identity profile after tab read failed");
                return ReadOutcome {
                    records,
                    used: Some(fallback),
                    note: None,
                };
            }
            Err(e) => {
                tracing::warn!(target: "stabledge::agent_browser", error = %e, "read identity profile cookies failed");
            }
        }
    }
    ReadOutcome {
        note: Some(notes::tagged(
            notes::CODE_SOURCE_FAILED,
            notes::NOTE_SOURCE_FAILED,
        )),
        ..ReadOutcome::default()
    }
}

static LAST_SOURCE: LazyLock<Mutex<HashMap<String, CookieSource>>> = LazyLock::new(Mutex::default);

/// 记住 thread 最近一次读取用的来源（`Unavailable` 不记）。
pub fn remember(thread_id: &str, source: &CookieSource) {
    if matches!(source, CookieSource::Unavailable { .. }) {
        return;
    }
    if let Ok(mut map) = LAST_SOURCE.lock() {
        map.insert(thread_id.to_string(), source.clone());
    }
}

/// 取回 thread 记住的来源（不移除：登录后与关闭时可能各回写一次）。
pub fn recall(thread_id: &str) -> Option<CookieSource> {
    LAST_SOURCE.lock().ok()?.get(thread_id).cloned()
}

/// 切换账号：旧账号的来源记录与回写快照（[`super::snapshot`]）全部作废。
#[cfg_attr(feature = "me", allow(dead_code))]
pub fn forget_all() {
    if let Ok(mut map) = LAST_SOURCE.lock() {
        map.clear();
    }
    super::snapshot::forget_all();
}

/// 纯终端宿主没有内嵌浏览器：来源恒为不可用，后台 Edge 用自己那一份登录态。
#[cfg(not(feature = "gui"))]
pub fn resolve(hints: &SourceHints) -> CookieSource {
    let hinted = hints.active_tab.is_some()
        || hints.active_profile.is_some()
        || hints.last_used_tab.is_some()
        || hints.last_used_profile.is_some();
    tracing::debug!(target: "stabledge::agent_browser", hinted, "headless host: embedded browser login source unavailable");
    CookieSource::unavailable(
        notes::CODE_WEBVIEW_UNAVAILABLE,
        notes::NOTE_WEBVIEW_UNAVAILABLE,
    )
}
