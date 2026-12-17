//! 右侧对话栏的状态（宽终端常驻「当前对话 + 对话列表」，画在 `ui/sidebar.rs`）：
//! 开关（Ctrl+B，只在本次运行里有效）、各对话在跑 / 未读（跟 `threads_changed`），
//! 以及去抖重拉对话列表。重拉只在主循环里做（[`App::run_due_sidebar_reload`]），
//! 不在推送处理里就地发请求，免得嵌套请求。侧栏收起或窗口太窄时不发任何请求。

use std::collections::HashSet;
use std::time::{Duration, Instant};

use super::{App, Screen};
use crate::i18n::t;
use crate::sync::{kinds, Change};

/// 终端至少这么宽才显示侧栏（正文 120 列之外，侧栏约 26 列以上）。
pub const SIDEBAR_MIN_WIDTH: u16 = 150;
/// 列表有变化后过这么久再重拉；这段时间里的多次变化合成一次。
pub const SIDEBAR_RELOAD_DEBOUNCE: Duration = Duration::from_millis(300);
/// 窄屏按 Ctrl+B 时的提示。
const KEY_TOO_NARROW: &str = "tui:sidebar.tooNarrow";
/// 别的对话出现这几类改动时重拉列表，让排序跟上最近的活动。
const RELOAD_KINDS: [&str; 3] = [kinds::MESSAGES, kinds::CREATED, kinds::TURN_STARTED];

/// 侧栏这一帧该不该出现：开着，并且窗口够宽。
pub fn sidebar_visible(area_width: u16, on: bool) -> bool {
    on && area_width >= SIDEBAR_MIN_WIDTH
}

/// 侧栏状态（挂在 `App` 上）。
#[derive(Debug)]
pub struct SidebarState {
    /// Ctrl+B 开关，默认开；不落盘。
    pub on: bool,
    /// 正在跑一轮的对话 id（`turn_started` 加、`turn_ended` 减）。本窗口自己的一轮渲染时另外合进去。
    pub running: HashSet<String>,
    /// 有新消息、还没打开看过的对话 id（当前对话不算）。
    pub unread: HashSet<String>,
    /// 什么时候重拉列表（去抖；已有值时不往后推）。
    pub reload_due: Option<Instant>,
    /// 系统通知推来的新待办 / 新消息件数（状态栏显示，跟未读一起清）。
    pub notices: crate::os_notify::Pending,
}

impl Default for SidebarState {
    fn default() -> Self {
        Self {
            on: true,
            running: HashSet::new(),
            unread: HashSet::new(),
            reload_due: None,
            notices: crate::os_notify::Pending::default(),
        }
    }
}

impl SidebarState {
    /// 按一条 `threads_changed` 更新在跑 / 未读；返回要不要安排重拉列表
    /// （别的对话来了消息、新建了、开始跑了）。删除、改名的重拉原来的 `decide` 已经管了。
    pub fn apply_change(&mut self, change: &Change, current: Option<&str>) -> bool {
        // 自己新建对话时，回声可能比 `self.thread` 先到：当前对话一律不算未读。
        if let Some(current) = current {
            self.unread.remove(current);
        }
        let Some(id) = change.thread_id.as_deref() else {
            return false;
        };
        if change.has(kinds::DELETED) {
            self.running.remove(id);
            self.unread.remove(id);
            return false;
        }
        // 宿主去抖会把一轮的开始和结束并成一条：先加后减，结果是不在跑。
        if change.has(kinds::TURN_STARTED) {
            self.running.insert(id.to_owned());
        }
        if change.has(kinds::TURN_ENDED) {
            self.running.remove(id);
        }
        let other = current != Some(id);
        if other && change.has(kinds::MESSAGES) {
            self.unread.insert(id.to_owned());
        }
        other && RELOAD_KINDS.iter().any(|kind| change.has(kind))
    }

    /// 安排一次重拉：侧栏看不见时什么都不做；已经安排了就不往后推。
    pub fn schedule_reload(&mut self, now: Instant, visible: bool) {
        if visible && self.reload_due.is_none() {
            self.reload_due = Some(now + SIDEBAR_RELOAD_DEBOUNCE);
        }
    }

    /// 到点了就清掉安排，返回要不要真的重拉（`can_reload` 为假——收起、窄屏、不在对话屏——时只清不拉）。
    pub fn take_due(&mut self, now: Instant, can_reload: bool) -> bool {
        match self.reload_due {
            Some(due) if now >= due => {
                self.reload_due = None;
                can_reload
            }
            _ => false,
        }
    }

    /// 离到点还有多久（`wait_time` 用）；没安排时为 `None`。
    pub fn reload_wait(&self, now: Instant) -> Option<Duration> {
        self.reload_due
            .map(|due| due.saturating_duration_since(now))
    }

    /// 断线、重连、换账号：在跑 / 未读都作废（宿主没有「在跑列表」的快照，只能从头跟）。
    pub fn clear_marks(&mut self) {
        self.running.clear();
        self.unread.clear();
        self.notices.clear();
    }

    /// 打开了这条对话：它不再算未读。
    pub fn opened(&mut self, id: &str) {
        self.unread.remove(id);
        self.notices.opened(id);
    }
}

impl App {
    /// 侧栏现在看不看得见（按画布宽度）。
    pub fn sidebar_visible(&self) -> bool {
        sidebar_visible(self.size.width, self.sidebar.on)
    }

    /// 侧栏看得见、在转圈（有对话在跑）：`wait_time` 按 spinner 间隔醒来。
    pub(super) fn sidebar_spinning(&self) -> bool {
        matches!(self.screen, Screen::Chat)
            && self.sidebar_visible()
            && !self.sidebar.running.is_empty()
    }

    /// Ctrl+B：开关侧栏。窗口太窄时不切，只提示一句。
    pub(super) fn toggle_sidebar(&mut self) {
        if self.size.width < SIDEBAR_MIN_WIDTH {
            return self.flash(t(KEY_TOO_NARROW));
        }
        self.sidebar.on = !self.sidebar.on;
        self.sidebar_need_list();
    }

    /// 侧栏看得见、列表还空着（进对话屏、刚打开侧栏、窗口拉宽）：安排一次重拉。
    pub(super) fn sidebar_need_list(&mut self) {
        if matches!(self.screen, Screen::Chat) && self.listed.is_empty() {
            let visible = self.sidebar_visible();
            self.sidebar.schedule_reload(Instant::now(), visible);
        }
    }

    /// `threads_changed` 一进来先记侧栏的在跑 / 未读（不看能力位和屏幕，不影响原来的 `decide`）。
    pub(super) fn sidebar_on_change(&mut self, change: &Change) {
        let current = self.thread.as_ref().map(|thread| thread.id.as_str());
        let reload = self.sidebar.apply_change(change, current);
        if reload && matches!(self.screen, Screen::Chat) {
            let visible = self.sidebar_visible();
            self.sidebar.schedule_reload(Instant::now(), visible);
        }
    }

    /// 主循环每处理完一条消息、每次超时醒来调：到点、看得见、在对话屏才重拉。
    /// 这里不在任何 `call` 里面，重拉发的请求不会嵌套。
    pub(super) fn run_due_sidebar_reload(&mut self) {
        let can_reload = matches!(self.screen, Screen::Chat) && self.sidebar_visible();
        if self.sidebar.take_due(Instant::now(), can_reload) {
            self.reload_listed();
        }
    }
}

#[cfg(test)]
#[path = "sidebar_tests.rs"]
mod tests;
