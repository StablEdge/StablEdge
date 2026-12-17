//! 系统通知的终端一侧（桥事件 `notify` / `notify_retract`，`docs/桥协议.md`；系统通知方案
//! `.scratch-review/os-notify/方案.md` §10、§14）。宿主已按用户设置过滤、按隐私档改写好，
//! 推到这里的都是该提醒的，终端不再看开关。这里只做两件事：
//! - 系统通知没弹出来（`os_delivered=false`：SSH、没有桌面会话）又不是静默的（`silent` / `quiet`），响一下终端铃；
//! - 数新待办（`topic=todo`）和渠道新消息（`topic=message`），显示在状态栏；打开 `/issues` 清待办，
//!   打开那条对话清它的消息，宿主撤回（`notify_retract`）按 `tag` 扣掉。

use std::collections::BTreeMap;
use std::io::Write;
use std::time::{Duration, Instant};

use serde_json::Value;

use crate::app::App;

/// 推送事件名（宿主 `tui_bridge/protocol_notify.rs`）。
pub mod events {
    pub const NOTIFY: &str = "notify";
    pub const NOTIFY_RETRACT: &str = "notify_retract";
}

const TAG: &str = "tag";
const TOPIC: &str = "topic";
const QUIET: &str = "quiet";
/// 宿主判了静默或关了声音：只计数、不响铃。
const SILENT: &str = "silent";
const OS_DELIVERED: &str = "os_delivered";
/// 这一条新增的件数（整数，≥1，不受隐私改写影响）。
const COUNT: &str = "count";
/// 目标是对话时带的对话 id。
const THREAD_ID: &str = "thread_id";
/// 老宿主没有顶层 `count` 时，新待办的件数在 `params.count`（十进制字符串，隐私档 `none` 时被清空）。
const PARAMS: &str = "params";
const TOPIC_TODO: &str = "todo";
const TOPIC_MESSAGE: &str = "message";
/// 渠道来信的合并组 tag 是 `channel:<thread_id>`（方案 §14）；老宿主不带 `thread_id` 时从这里取。
const CHANNEL_TAG_PREFIX: &str = "channel:";
/// 连着来的提醒在这段时间里只响一次铃。
const BELL_GAP: Duration = Duration::from_secs(1);
const BELL: &[u8] = b"\x07";

const TODOS_KEY: &str = "tui:status.notifyTodos";
const MESSAGES_KEY: &str = "tui:status.notifyMessages";
const SUMMARY_SEP: &str = " · ";

/// 这两个推送归这里处理。
pub fn is_push(name: &str) -> bool {
    matches!(name, events::NOTIFY | events::NOTIFY_RETRACT)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
    Todo,
    Message,
}

/// 一个合并组里记下的件数。
#[derive(Debug)]
struct Group {
    kind: Kind,
    count: usize,
    /// 来信属于哪条对话（打开它时清掉）。
    thread: Option<String>,
}

/// 状态栏上的新待办 / 新消息件数，和上次响铃的时刻（挂在侧栏状态上，随断线、换账号一起清）。
#[derive(Debug, Default)]
pub struct Pending {
    /// 按合并组 `tag` 记；撤回按 `tag` 整组扣掉。
    groups: BTreeMap<String, Group>,
    last_bell: Option<Instant>,
}

fn text<'a>(data: &'a Value, key: &str) -> &'a str {
    data.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn flag(data: &Value, key: &str) -> Option<bool> {
    data.get(key).and_then(Value::as_bool)
}

/// 这一条新增几件：先看顶层 `count`，没有再看 `params.count`，都拿不到按 1。
fn count(data: &Value) -> usize {
    let top = data
        .get(COUNT)
        .and_then(Value::as_u64)
        .and_then(|count| usize::try_from(count).ok());
    let param = || {
        data.get(PARAMS)
            .and_then(|params| params.get(COUNT))
            .and_then(Value::as_str)
            .and_then(|count| count.trim().parse::<usize>().ok())
    };
    top.or_else(param).filter(|count| *count > 0).unwrap_or(1)
}

/// 这一条属于哪条对话：先看 `thread_id`，没有再看来信的 tag。
fn thread_of<'a>(data: &'a Value, tag: &'a str) -> Option<&'a str> {
    let id = text(data, THREAD_ID).trim();
    if !id.is_empty() {
        return Some(id);
    }
    tag.strip_prefix(CHANNEL_TAG_PREFIX)
        .filter(|id| !id.is_empty())
}

impl Pending {
    /// 收到一条 `notify`：记件数（正看着的那条对话来的消息不算）；返回这次要不要响铃。
    pub fn on_notify(&mut self, data: &Value, current: Option<&str>, now: Instant) -> bool {
        let tag = text(data, TAG);
        let thread = thread_of(data, tag);
        match text(data, TOPIC) {
            TOPIC_TODO => self.add(tag, Kind::Todo, count(data), None),
            TOPIC_MESSAGE => {
                let watching = current.is_some() && thread == current;
                if !watching {
                    self.add(tag, Kind::Message, count(data), thread);
                }
            }
            _ => {}
        }
        self.should_ring(data, now)
    }

    fn add(&mut self, tag: &str, kind: Kind, count: usize, thread: Option<&str>) {
        let group = self.groups.entry(tag.to_owned()).or_insert(Group {
            kind,
            count: 0,
            thread: None,
        });
        group.kind = kind;
        group.count = group.count.saturating_add(count);
        if let Some(thread) = thread {
            group.thread = Some(thread.to_owned());
        }
    }

    /// 系统通知弹出来了、宿主判了静默或关了声音就不响；一秒内连着来的只响一次。
    fn should_ring(&mut self, data: &Value, now: Instant) -> bool {
        let hushed = [SILENT, QUIET]
            .iter()
            .any(|key| flag(data, key).unwrap_or(false));
        if hushed || flag(data, OS_DELIVERED).unwrap_or(true) {
            return false;
        }
        if self
            .last_bell
            .is_some_and(|at| now.saturating_duration_since(at) < BELL_GAP)
        {
            return false;
        }
        self.last_bell = Some(now);
        true
    }

    /// 宿主撤回一组（`notify_retract`）。
    pub fn on_retract(&mut self, data: &Value) {
        let tag = text(data, TAG);
        if !tag.is_empty() {
            self.groups.remove(tag);
        }
    }

    /// 打开了 `/issues`：新待办看过了。
    pub fn clear_todos(&mut self) {
        self.groups.retain(|_, group| group.kind != Kind::Todo);
    }

    /// 打开了这条对话：它的新消息看过了。
    pub fn opened(&mut self, thread_id: &str) {
        self.groups.retain(|_, group| {
            group.kind != Kind::Message || group.thread.as_deref() != Some(thread_id)
        });
    }

    /// 断线、重连、换账号：件数作废。
    pub fn clear(&mut self) {
        self.groups.clear();
    }

    /// `(新待办, 新消息)` 件数。
    pub fn counts(&self) -> (usize, usize) {
        self.groups
            .values()
            .fold((0, 0), |(todos, messages), group| match group.kind {
                Kind::Todo => (todos.saturating_add(group.count), messages),
                Kind::Message => (todos, messages.saturating_add(group.count)),
            })
    }

    /// 状态栏上的一段：「3 条新待办 · 2 条新消息」，哪项是 0 就不写；都是 0 给 `None`。
    pub fn summary(&self) -> Option<String> {
        let (todos, messages) = self.counts();
        let mut parts = Vec::new();
        if todos > 0 {
            parts.push(t!(TODOS_KEY, count = todos));
        }
        if messages > 0 {
            parts.push(t!(MESSAGES_KEY, count = messages));
        }
        (!parts.is_empty()).then(|| parts.join(SUMMARY_SEP))
    }
}

/// 终端铃（BEL）；写不出去就算了，提醒是辅助通道。
fn ring() {
    let mut out = std::io::stdout();
    let _ = out.write_all(BELL).and_then(|()| out.flush());
}

impl App {
    /// `notify` / `notify_retract` 推送。
    pub(crate) fn on_os_notify(&mut self, name: &str, data: &Value) {
        if name == events::NOTIFY_RETRACT {
            return self.sidebar.notices.on_retract(data);
        }
        let current = self.thread.as_ref().map(|thread| thread.id.as_str());
        if self
            .sidebar
            .notices
            .on_notify(data, current, Instant::now())
        {
            ring();
        }
    }
}

#[cfg(test)]
#[path = "os_notify_tests.rs"]
mod tests;
