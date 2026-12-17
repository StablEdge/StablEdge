//! 管理面板（方案 C t1e）：`/sync` 任务同步、接单设置、外部来源（三个页签），`/schedule`
//! 对话定时，`/secret-groups` 密钥分组；另有 `/tasks` 任务中心（[`tasks`]）。共用一个浮层变体
//! `Overlay::SyncPanels`；`/inbox` 同事消息（[`crate::inbox`]）、`/notices` 通知也借这个浮层。
//!
//! 面板只管状态和按键：要拉的数据用 [`Load`] 交给 App 去调（[`app`]），要写的用 [`Request`]；
//! 调完把结果交回面板（`fill` / `accept`）。画面由 `ui::overlays::sync_panels_view` 照 [`View`] 画。
//! 宿主不推本族的事件，写完一律重拉。凭据输入只在内存里，这里的类型都不派生 `Debug`。
//!
//! `/settings <组>` 的可写面板（[`crate::settings_edit`]）也借这个浮层：它多两件事——写被拒时自己
//! 处理（[`SyncOverlay::refuse`]：过期刷新、确认卡），长文字交给外部编辑器（[`Action::Edit`]），
//! 以及宿主推 `settings_changed` 时重拉（[`SyncOverlay::settings_changed`]）。

mod app;
/// 确认与输入两种小交互（`/git`、`/branches`、`/issues`、`/inbox`、记忆与规则等面板也用）。
pub(crate) mod form;
mod schedule;
mod schedule_rows;
mod secret_groups;
/// `/settings <组>` 借用本浮层的三个钩子（写被拒、编辑器回来、`settings_changed`）。
mod settings_hooks;
mod sync_options;
mod sync_panel;
mod sync_platforms;
mod sync_rows;
mod task_rows;
mod tasks;

use schedule::SchedulePanel;
use secret_groups::SecretGroupsPanel;
use sync_panel::SyncPanel;
use tasks::TasksPanel;

use std::sync::atomic::{AtomicBool, Ordering};

use crossterm::event::KeyCode;
use serde_json::Value;

use crate::protocol::host_info::{
    HostInfo, INTAKE_MANAGE, ISSUE_SYNC_MANAGE, SCHEDULES_MANAGE, SECRET_ENV_GROUPS,
};
use crate::protocol::sync::fields;
use crate::settings_edit::SettingsPanel;
use crate::theme::{Glyphs, Tone};

/// 命令表没有 App 可问：连上（重连）时把宿主有没有这几块记在这里（同 `oauth::publish_available`）。
static SYNC_AVAILABLE: AtomicBool = AtomicBool::new(false);
static SCHEDULE_AVAILABLE: AtomicBool = AtomicBool::new(false);
static SECRET_GROUPS_AVAILABLE: AtomicBool = AtomicBool::new(false);

/// 三条命令各自列不列：`/sync` 有任务同步或接单任一项就列出。
fn flags(host: &HostInfo) -> [bool; 3] {
    [
        host.has(ISSUE_SYNC_MANAGE) || host.has(INTAKE_MANAGE),
        host.has(SCHEDULES_MANAGE),
        host.has(SECRET_ENV_GROUPS),
    ]
}

/// 记下宿主报的管理类能力（单测只测 [`flags`]：全局开关会串到并行跑的命令表测试里）。
pub fn publish_available(host: &HostInfo) {
    let [sync, schedule, secret_groups] = flags(host);
    SYNC_AVAILABLE.store(sync, Ordering::Relaxed);
    SCHEDULE_AVAILABLE.store(schedule, Ordering::Relaxed);
    SECRET_GROUPS_AVAILABLE.store(secret_groups, Ordering::Relaxed);
}

/// 三块面板现在能不能开（命令表据此列不列）。
pub fn sync_available() -> bool {
    SYNC_AVAILABLE.load(Ordering::Relaxed)
}
pub fn schedule_available() -> bool {
    SCHEDULE_AVAILABLE.load(Ordering::Relaxed)
}
pub fn secret_groups_available() -> bool {
    SECRET_GROUPS_AVAILABLE.load(Ordering::Relaxed)
}

pub enum SyncOverlay {
    Sync(Box<SyncPanel>),
    Schedule(SchedulePanel),
    SecretGroups(SecretGroupsPanel),
    /// `/issues`、`/questions`、`/allowlist`（支 7b，见 [`crate::issues_panel`]）。
    Issues(Box<crate::issues_panel::IssuesOverlay>),
    /// `/inbox`（状态与按键在 [`crate::inbox`]）、`/notices`：只有团队版有。
    #[cfg(not(feature = "me"))]
    Inbox(Box<crate::inbox::InboxPanel>),
    #[cfg(not(feature = "me"))]
    Notices(Box<crate::notices::NoticesPanel>),
    Tasks(TasksPanel),
    /// `/quota`、`/kb`（账号服务，[`crate::team_gate`]）借用这套浮层；只有团队版有。
    #[cfg(not(feature = "me"))]
    Quota(crate::team_gate::QuotaPanel),
    #[cfg(not(feature = "me"))]
    Kb(Box<crate::team_gate::KbPanel>),
    /// 登录后的 `/join`（个人账号用邀请码加入企业）。
    #[cfg(not(feature = "me"))]
    Join(Box<crate::team_gate::JoinPanel>),
    Settings(Box<SettingsPanel>),
}

/// 面板要的一份数据落在哪。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Slot {
    Platforms,
    Conflicts,
    Intake,
    Sources,
    Schedules,
    Runs,
    Secrets,
    /// 支 7b 的面板按方法名分（一个方法一份数据）。
    Part(&'static str),
    /// 同事消息的一页列表 / 一条详情（只有团队版有）。
    #[cfg(not(feature = "me"))]
    Shares,
    #[cfg(not(feature = "me"))]
    Share,
    Tasks,
    TaskRuns,
    TaskRun,
    /// 账号服务的三份数据（只有团队版有）。
    #[cfg(not(feature = "me"))]
    Quota,
    #[cfg(not(feature = "me"))]
    Recharge,
    #[cfg(not(feature = "me"))]
    Kb,
    /// 可写设置的一组（`settings.<组>.get`）。
    Settings,
}

/// 拉一份数据。
pub struct Load {
    pub method: &'static str,
    pub params: Value,
    pub slot: Slot,
}

/// 调完写操作之后怎么收尾。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Then {
    /// 提示 `done`，重拉。
    Reload,
    /// 校验连接：按结果提示，不重拉。
    Verify,
    /// 接单来源校验：按结果提示，不重拉。
    Check,
    /// 拿到这个平台可绑定的仓库 / 空间：打开选择。
    Targets(String),
    /// 拿到正在编辑选项的平台的工作项类型：打开选择，选中的填回输入。
    Types,
    /// 应答就是写后的整组值：换上，提示 `done`，不重拉。
    Apply,
    /// 结果面板自己写在屏上：不提示 `done`，不重拉。只有团队版的加入面板用（StablEdge Me 不编）。
    #[cfg(not(feature = "me"))]
    Quiet,
}

impl Then {
    /// 成功后不提示 `done`：取目标、取工作项类型只是打开选择，`Quiet` 的结果写在面板上。
    pub fn silent(&self) -> bool {
        #[cfg(not(feature = "me"))]
        let quiet = *self == Then::Quiet;
        #[cfg(feature = "me")]
        let quiet = false;
        quiet || matches!(self, Then::Targets(_) | Then::Types)
    }
}

/// 调一次宿主。
pub struct Request {
    pub method: &'static str,
    pub params: Value,
    /// 成功时的提示（语言键）；`accept` 给了别的话就用那句。
    pub done: &'static str,
    pub then: Then,
}

/// 交给外部编辑器改的一段文字。
pub struct TextEdit {
    pub initial: String,
    /// 临时文件扩展名（编辑器按它高亮）。
    pub extension: &'static str,
}

/// 面板按键的结果。
pub enum Action {
    Stay,
    Close,
    /// 重拉（切页签、换范围、F5）。
    Reload,
    Call(Request),
    /// 起外部编辑器；回来后经 [`SyncOverlay::edited`] 交回。
    Edit(TextEdit),
    /// 关掉面板、回登录页（`/join` 加入后或登录已失效）；带卡片上灰字提示的语言键。只有团队版有。
    #[cfg(not(feature = "me"))]
    Relogin(Option<&'static str>),
}

/// 画面上的一行。
pub struct Row {
    pub left: String,
    pub right: String,
    pub tone: Tone,
    /// 小标题行（不可选）。
    pub heading: bool,
}

impl Row {
    pub fn item(left: impl Into<String>, right: impl Into<String>, tone: Tone) -> Self {
        Self {
            left: left.into(),
            right: right.into(),
            tone,
            heading: false,
        }
    }
    pub fn heading(text: impl Into<String>) -> Self {
        Self {
            left: text.into(),
            right: String::new(),
            tone: Tone::Muted,
            heading: true,
        }
    }
}

/// 一帧要画的东西。
pub struct View {
    pub title: String,
    /// 页签：名字、是不是当前页。
    pub tabs: Vec<(String, bool)>,
    /// 列表上方的一行（出错、范围说明）。
    pub banner: Option<(String, Tone)>,
    pub rows: Vec<Row>,
    /// 光标所在的行（`rows` 下标）。
    pub cursor: Option<usize>,
    /// 列表为空时的说明。
    pub empty: String,
    /// 列表下方的确认 / 输入行。
    pub footer: Vec<(String, Tone)>,
    /// 底边按键说明（按键、说明都可以是语言键）。
    pub hints: Vec<(String, String)>,
}

impl SyncOverlay {
    pub fn key(&mut self, code: KeyCode) -> Action {
        match self {
            Self::Sync(panel) => panel.key(code),
            Self::Schedule(panel) => panel.key(code),
            Self::SecretGroups(panel) => panel.key(code),
            Self::Issues(panel) => panel.key(code),
            #[cfg(not(feature = "me"))]
            Self::Inbox(panel) => panel.key(code),
            #[cfg(not(feature = "me"))]
            Self::Notices(panel) => panel.key(code),
            Self::Tasks(panel) => panel.key(code),
            #[cfg(not(feature = "me"))]
            Self::Quota(panel) => panel.key(code),
            #[cfg(not(feature = "me"))]
            Self::Kb(panel) => panel.key(code),
            #[cfg(not(feature = "me"))]
            Self::Join(panel) => panel.key(code),
            Self::Settings(panel) => panel.key(code),
        }
    }

    /// 现在要拉哪些数据（顺手清掉上次的出错说明）。
    pub fn loads(&mut self) -> Vec<Load> {
        match self {
            Self::Sync(panel) => panel.loads(),
            Self::Schedule(panel) => panel.loads(),
            Self::SecretGroups(panel) => {
                panel.error = None;
                secret_groups::loads()
            }
            Self::Issues(panel) => panel.loads(),
            #[cfg(not(feature = "me"))]
            Self::Inbox(panel) => panel.loads(),
            #[cfg(not(feature = "me"))]
            Self::Notices(panel) => panel.loads(),
            Self::Tasks(panel) => panel.loads(),
            #[cfg(not(feature = "me"))]
            Self::Quota(panel) => panel.loads(),
            #[cfg(not(feature = "me"))]
            Self::Kb(panel) => panel.loads(),
            #[cfg(not(feature = "me"))]
            Self::Join(_) => Vec::new(),
            Self::Settings(panel) => panel.loads(),
        }
    }

    /// 收下一份数据（`Err` 是给人看的出错说明）。
    pub fn fill(&mut self, slot: Slot, result: Result<Value, String>) {
        match self {
            Self::Sync(panel) => panel.fill(slot, result),
            Self::Schedule(panel) => panel.fill(slot, result),
            Self::SecretGroups(panel) => panel.fill(result),
            Self::Issues(panel) => panel.fill(slot, result),
            #[cfg(not(feature = "me"))]
            Self::Inbox(panel) => panel.fill(slot, result),
            #[cfg(not(feature = "me"))]
            Self::Notices(panel) => panel.fill(slot, result),
            Self::Tasks(panel) => panel.fill(slot, result),
            #[cfg(not(feature = "me"))]
            Self::Quota(panel) => panel.fill(slot, result),
            #[cfg(not(feature = "me"))]
            Self::Kb(panel) => panel.fill(result),
            #[cfg(not(feature = "me"))]
            Self::Join(_) => {}
            Self::Settings(panel) => panel.fill(result),
        }
    }

    /// 写操作成功了：按 `then` 收尾；返回要换掉默认提示的那句话。
    pub fn accept(&mut self, then: &Then, result: &Value) -> Option<String> {
        match self {
            Self::Sync(panel) => panel.accept(then, result),
            Self::Issues(panel) => panel.accept(result),
            #[cfg(not(feature = "me"))]
            Self::Inbox(panel) => panel.accept(result),
            #[cfg(not(feature = "me"))]
            Self::Notices(panel) => panel.accept(result),
            Self::Tasks(panel) => panel.accept(result),
            #[cfg(not(feature = "me"))]
            Self::Join(panel) => panel.accept(result),
            Self::Settings(panel) => {
                panel.accept(result);
                None
            }
            Self::Schedule(_) | Self::SecretGroups(_) => None,
            #[cfg(not(feature = "me"))]
            Self::Quota(_) | Self::Kb(_) => None,
        }
    }

    pub fn view(&self, g: &Glyphs) -> View {
        match self {
            Self::Sync(panel) => panel.view(g),
            Self::Schedule(panel) => panel.view(g),
            Self::SecretGroups(panel) => panel.view(g),
            Self::Issues(panel) => panel.view(g),
            #[cfg(not(feature = "me"))]
            Self::Inbox(panel) => panel.view(g),
            #[cfg(not(feature = "me"))]
            Self::Notices(panel) => panel.view(g),
            Self::Tasks(panel) => panel.view(g),
            #[cfg(not(feature = "me"))]
            Self::Quota(panel) => panel.view(g),
            #[cfg(not(feature = "me"))]
            Self::Kb(panel) => panel.view(g),
            #[cfg(not(feature = "me"))]
            Self::Join(panel) => panel.view(g),
            Self::Settings(panel) => panel.view(g),
        }
    }
}

/// `{items: [..]}` 里的条目；形状不对当空。
pub fn items_of(value: &Value) -> Vec<Value> {
    value[fields::ITEMS].as_array().cloned().unwrap_or_default()
}

/// 字符串字段，没有当空串。
pub fn s<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or_default()
}

/// 光标上下移，停在两头。
pub fn step(cursor: usize, len: usize, code: KeyCode) -> usize {
    match code {
        KeyCode::Up => cursor.saturating_sub(1),
        KeyCode::Down if cursor + 1 < len => cursor + 1,
        _ => cursor.min(len.saturating_sub(1)),
    }
}

/// 语言键有就用，没有（宿主多了新取值）就照原样显示取值。
pub fn label_or_raw(prefix: &str, value: &str) -> String {
    let key = format!("{prefix}{value}");
    match crate::i18n::t(&key) {
        text if text == key => value.to_owned(),
        text => text,
    }
}

#[cfg(test)]
#[path = "schedule_groups_tests.rs"]
mod schedule_groups_tests;
#[cfg(test)]
#[path = "sync_options_tests.rs"]
mod sync_options_tests;
#[cfg(test)]
#[path = "tasks_tests.rs"]
mod tasks_tests;
#[cfg(test)]
#[path = "sync_panels_tests.rs"]
mod tests;
