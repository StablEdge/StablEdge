//! 宿主记住的内嵌浏览器标签状态，分两类，互不影响：
//!
//! - **当前可见标签**（`active`）：标签变为可见时设置，被隐藏、关闭、对账时已不存在就清空。
//!   只给 `browser_tab_*` 命令判断焦点归还用；浮层打开、切到对话页都会隐藏标签，所以它很容易丢。
//! - **最近一次使用的标签**（`last_used`）：标签创建、变为可见、用户在标签里导航时设置。
//!   标签**被隐藏时保留**，只在标签关闭、对账时已不存在、切换账号时清空。标签关闭或对账清掉
//!   之后仍保留它所属身份的 Profile 目录（`last_used_profile`），供登录态共享按身份读取
//!   （来源顺序见 [`crate::agent_browser::cookies::source`]）。
//!
//! - **编辑区里的网页标签**（`editor_tabs`）：对账时前端报来的全部网页标签（含已降冷、
//!   重启后还没点开的冷标签），不含 `agent-` 标签。降冷只销毁 WebView、标签仍在编辑区，
//!   所以这里不随 `clear_tab` 删除；只在对账和切换账号时更新。`target="user"` 找不到可用
//!   标签时据此区分「编辑区没有网页标签」和「标签还在但已休眠」（见 `user_tab::target`）。
//!
//! 这里只记标签 id 与 Profile 目录，不记 Cookie 或页面内容。
//!
//! 写入口只有图形版的 `browser_tab_*` 命令，标 `cfg(any(feature = "gui", test))`；纯终端
//! 宿主没有内嵌标签，记录恒为空，只留读取与切换账号清空。

use super::AgentBrowserState;
use crate::agent_browser::cookies::source::SourceHints;
use std::collections::HashMap;
use std::path::PathBuf;

/// [`AgentBrowserState`] 上的内嵌标签记录入口（供 `browser_tab_*` 命令与登录态共享调用）。
impl AgentBrowserState {
    /// 记录某浏览器标签的可见状态：`visible=true` 设为当前 active 并记为最近使用；
    /// `false` 时若它正是当前 active 则清空 active，**最近使用不变**。
    /// 由 `browser_tab_set_visible` / `browser_tab_create` 调用。
    #[cfg(any(feature = "gui", test))]
    pub fn note_visibility(&mut self, tab_id: &str, visible: bool) {
        self.embedded_tabs.note_visibility(tab_id, visible);
    }

    /// 用户在标签里有交互（`browser_tab_navigate`）：记为最近使用。
    #[cfg(any(feature = "gui", test))]
    pub fn note_browser_tab_used(&mut self, tab_id: &str) {
        self.embedded_tabs.note_used(tab_id);
    }

    /// 记下标签创建时绑定的身份 Profile 目录（`browser_tab_create`）。
    #[cfg(any(feature = "gui", test))]
    pub fn note_browser_tab_profile(&mut self, tab_id: &str, data_dir: PathBuf) {
        self.embedded_tabs.note_profile(tab_id, data_dir);
    }

    /// 某浏览器标签被关闭：清掉它的 active 与最近使用记录（`browser_tab_close`）。
    #[cfg(any(feature = "gui", test))]
    pub fn clear_tab(&mut self, tab_id: &str) {
        self.embedded_tabs.forget_tab(tab_id);
    }

    /// 对账：不在 `live_tab_ids` 中的标签按关闭处理（`browser_tab_reconcile`）。
    #[cfg(any(feature = "gui", test))]
    pub fn retain_active(&mut self, live_tab_ids: &[String]) {
        self.embedded_tabs.retain_live(live_tab_ids);
    }

    /// 切换账号：清空全部内嵌标签记录。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub fn clear_browser_tabs(&mut self) {
        self.embedded_tabs.clear();
    }

    /// 当前 Host 记录的 active/visible 浏览器标签 id（焦点归还用）。
    pub fn active_browser_tab(&self) -> Option<String> {
        self.embedded_tabs.active()
    }

    /// 最近一次使用的内嵌浏览器标签 id：创建、变为可见、导航时设置；隐藏不清，
    /// 关闭、对账时已不存在、切换账号时清空。
    pub fn last_used_browser_tab(&self) -> Option<String> {
        self.embedded_tabs.last_used()
    }

    /// 最近一次使用的标签所属身份的 Profile 目录（标签关闭后仍保留，切换账号清空）。
    pub fn last_used_browser_profile(&self) -> Option<PathBuf> {
        self.embedded_tabs.last_used_profile()
    }

    /// 编辑区里还有没有用户的网页标签（含冷标签；以最近一次对账为准）。
    /// 只有图形版的 `target="user"` 定位（`user_tab::target::webview_tab`）用。
    #[cfg(any(feature = "gui", test))]
    pub fn has_editor_browser_tabs(&self) -> bool {
        self.embedded_tabs.has_editor_tabs()
    }

    /// 登录态来源选择用的快照。
    pub fn cookie_source_hints(&self) -> SourceHints {
        let active_tab = self.active_browser_tab();
        SourceHints {
            active_profile: active_tab
                .as_deref()
                .and_then(|id| self.embedded_tabs.profile_of(id)),
            active_tab,
            last_used_tab: self.last_used_browser_tab(),
            last_used_profile: self.last_used_browser_profile(),
        }
    }
}

#[derive(Debug, Default)]
pub struct EmbeddedTabMemory {
    active: Option<String>,
    last_used: Option<String>,
    last_used_profile: Option<PathBuf>,
    /// tab_id → 创建时绑定的身份 Profile 目录（`data_directory`）。
    profiles: HashMap<String, PathBuf>,
    /// 最近一次对账报来的编辑区网页标签 id（含冷标签，不含 `agent-` 标签）。
    /// 只有对账写、只有图形版定位读，纯终端宿主不编进来。
    #[cfg(any(feature = "gui", test))]
    editor_tabs: Vec<String>,
}

impl EmbeddedTabMemory {
    /// 记下标签的身份 Profile 目录（`browser_tab_create`）。
    #[cfg(any(feature = "gui", test))]
    pub fn note_profile(&mut self, tab_id: &str, data_dir: PathBuf) {
        if self.last_used.as_deref() == Some(tab_id) {
            self.last_used_profile = Some(data_dir.clone());
        }
        self.profiles.insert(tab_id.to_string(), data_dir);
    }

    /// 用户用到了这个标签（创建、变为可见、在标签里导航）。agent 自己的回落标签
    /// （`agent-<thread>`）不算用户使用，不记。
    #[cfg(any(feature = "gui", test))]
    pub fn note_used(&mut self, tab_id: &str) {
        if tab_id.starts_with(super::AGENT_BROWSER_TAB_PREFIX) {
            return;
        }
        self.last_used = Some(tab_id.to_string());
        self.last_used_profile = self.profiles.get(tab_id).cloned();
    }

    /// 标签可见状态变化：可见时同时记为最近使用；隐藏只清「当前可见」，不动最近使用。
    #[cfg(any(feature = "gui", test))]
    pub fn note_visibility(&mut self, tab_id: &str, visible: bool) {
        if visible {
            self.active = Some(tab_id.to_string());
            self.note_used(tab_id);
        } else if self.active.as_deref() == Some(tab_id) {
            self.active = None;
        }
    }

    /// 标签关闭：清掉它的可见与最近使用记录，保留最近使用的身份 Profile。
    #[cfg(any(feature = "gui", test))]
    pub fn forget_tab(&mut self, tab_id: &str) {
        if self.active.as_deref() == Some(tab_id) {
            self.active = None;
        }
        if self.last_used.as_deref() == Some(tab_id) {
            self.last_used = None;
        }
        self.profiles.remove(tab_id);
    }

    /// 对账：不在 `live_tab_ids` 里的标签按关闭处理；`live_tab_ids` 同时记为编辑区现有标签。
    #[cfg(any(feature = "gui", test))]
    pub fn retain_live(&mut self, live_tab_ids: &[String]) {
        self.editor_tabs = live_tab_ids
            .iter()
            .filter(|id| !id.starts_with(super::AGENT_BROWSER_TAB_PREFIX))
            .cloned()
            .collect();
        let is_live = |id: &str| live_tab_ids.iter().any(|live| live == id);
        if self.active.as_deref().is_some_and(|id| !is_live(id)) {
            self.active = None;
        }
        if self.last_used.as_deref().is_some_and(|id| !is_live(id)) {
            self.last_used = None;
        }
        self.profiles.retain(|id, _| is_live(id.as_str()));
    }

    /// 切换账号：全部清空（含身份 Profile，旧账号的目录不能带进新账号）。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub fn clear(&mut self) {
        *self = Self::default();
    }

    pub fn active(&self) -> Option<String> {
        self.active.clone()
    }

    pub fn last_used(&self) -> Option<String> {
        self.last_used.clone()
    }

    pub fn last_used_profile(&self) -> Option<PathBuf> {
        self.last_used_profile.clone()
    }

    /// 某标签创建时绑定的身份 Profile 目录。
    pub fn profile_of(&self, tab_id: &str) -> Option<PathBuf> {
        self.profiles.get(tab_id).cloned()
    }

    /// 编辑区里还有用户的网页标签（含冷标签）。
    #[cfg(any(feature = "gui", test))]
    pub fn has_editor_tabs(&self) -> bool {
        !self.editor_tabs.is_empty()
    }
}
