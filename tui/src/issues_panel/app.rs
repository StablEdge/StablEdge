//! 三块面板的接线：命令打开面板（借 `sync_panels` 的打开、拉数据、按键收发），宿主推送到了且面板
//! 闲着时重拉。调宿主的时候面板从 `overlay` 里取出，调完放回去。

use serde_json::Value;

use super::{IssuesOverlay, IssuesPanel};
#[cfg(not(feature = "me"))]
use crate::allowlist_panel::AllowlistPanel;
use crate::app::{App, Overlay};
use crate::i18n::t;
#[cfg(not(feature = "me"))]
use crate::protocol::host_info::DISPATCH_ALLOWLIST;
use crate::protocol::host_info::{ISSUES_MANAGE, QUESTIONS_MANAGE};
use crate::questions_panel::QuestionsPanel;
use crate::sync_panels::SyncOverlay;

impl App {
    /// `/issues`：先看未结束的，Tab 换到全部。
    pub fn issues_open(&mut self) {
        if !self.host.has(ISSUES_MANAGE) {
            return self.flash(t("tui:issues.unavailable"));
        }
        self.sidebar.notices.clear_todos();
        // 同事任务（协作族）只有团队版有。
        #[cfg(not(feature = "me"))]
        let collab = self.host.has(crate::protocol::issues::COLLAB_INBOX);
        #[cfg(feature = "me")]
        let collab = false;
        let panel = IssuesPanel::new(collab);
        self.open_issues_overlay(IssuesOverlay::Issues(Box::new(panel)));
    }

    /// `/questions`。
    pub fn questions_open(&mut self) {
        if !self.host.has(QUESTIONS_MANAGE) {
            return self.flash(t("tui:questions.unavailable"));
        }
        self.open_issues_overlay(IssuesOverlay::Questions(QuestionsPanel::new()));
    }

    /// `/allowlist`。
    #[cfg(not(feature = "me"))]
    pub fn allowlist_open(&mut self) {
        if !self.host.has(DISPATCH_ALLOWLIST) {
            return self.flash(t("tui:allowlist.unavailable"));
        }
        self.open_issues_overlay(IssuesOverlay::Allowlist(AllowlistPanel::new()));
    }

    fn open_issues_overlay(&mut self, panel: IssuesOverlay) {
        self.open_sync_panel(SyncOverlay::Issues(Box::new(panel)));
    }

    /// 本族推送：开着的正是那块面板、且没在输入或确认，就重拉。
    pub(crate) fn on_issues_push(&mut self, name: &str, data: &Value) {
        let listening = matches!(
            &self.overlay,
            Some(Overlay::SyncPanels(panel)) if panel.listens(name, data)
        );
        if !listening {
            return;
        }
        let Some(Overlay::SyncPanels(mut panel)) = self.overlay.take() else {
            return;
        };
        self.load_sync_panel(&mut panel);
        self.overlay = Some(Overlay::SyncPanels(panel));
    }
}

#[cfg(test)]
#[path = "app_tests.rs"]
mod tests;
