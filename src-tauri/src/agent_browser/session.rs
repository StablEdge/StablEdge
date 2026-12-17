//! agent 浏览器会话簿记的数据形状：标签与会话（由 [`super::AgentBrowserState`] 持有）。

/// agent 会话里的一个标签。
#[derive(Debug, Clone, serde::Serialize)]
pub struct TabInfo {
    pub tab_id: String,
    pub url: String,
}

/// 一个 agent 浏览器会话：`thread_id` → 它拥有的标签集合与当前活动标签。
#[derive(Debug, Clone)]
pub struct AgentBrowserSession {
    pub tabs: Vec<TabInfo>,
    pub active_tab: String,
    /// 本会话曾经打开过的主机名（去重），供 Cookie 回写时过滤只同步触达过的站点。
    pub touched_hosts: Vec<String>,
    /// 上次回写之后 agent 又用过这个会话（打开 / 导航 / 任何按标签解析的动作）；
    /// 轮末只在为真时回写 Cookie，任何一次回写都会清掉它（见 `service::external`）。
    pub cookies_dirty: bool,
}

impl AgentBrowserSession {
    /// 当前活动标签 id。
    #[cfg(test)]
    pub fn tab_id(&self) -> &str {
        &self.active_tab
    }

    /// 当前活动标签的 URL。
    pub fn url(&self) -> &str {
        self.tabs
            .iter()
            .find(|t| t.tab_id == self.active_tab)
            .map(|t| t.url.as_str())
            .unwrap_or_default()
    }
}
