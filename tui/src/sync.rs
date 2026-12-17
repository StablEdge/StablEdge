//! 跟随外部改动：宿主推 `threads_changed`（`hello.threads_changed` 为 `true` 时）后要刷新什么。
//!
//! 别处（图形版、手机、渠道、别的终端）改了对话，终端不再要 `/use` 才看得到：
//! - 对话新建、删除、改名时重拉对话列表（`/threads`、`/use 序号` 用的那份）；
//! - 改的是当前打开的对话：消息变了重拉消息（同 `/use`），模型变了重拉 `models.list`；
//! - 本连接自己正在跑一轮（或刚发出、刚结束）时，开始 / 结束 / 消息这几类就是这一轮自己带来的
//!   回声，流式内容已经在屏上，不重拉（重拉会把这一轮的耗时、改动文件这些只在本地的块清掉）；
//!   模型、标题这类先记脏，等 `turn_end` 再拉；
//! - 别处正在跑一轮时，中途的消息落库先记脏，等那一轮结束（`turn_ended`）一起拉：开始、结束各刷新一次。
//!
//! 决策写成纯函数 [`decide`]，由 `app/sync.rs` 执行。

use std::time::{Duration, Instant};

use serde_json::Value;

/// `hello` 应答里的能力位（宿主 `tui_bridge/thread_sync.rs` 同名常量）。
pub const HELLO_FIELD: &str = "threads_changed";
/// 本连接一轮结束后多久内，开始 / 结束 / 消息类改动仍算这一轮的回声（宿主去抖 300 毫秒，留足余量）。
pub const OWN_TURN_ECHO_GRACE: Duration = Duration::from_secs(3);
const THREAD_ID_FIELD: &str = "thread_id";
const KINDS_FIELD: &str = "kinds";

/// `threads_changed` 的 `kinds` 取值（宿主 `thread_sync::kinds`）。
pub mod kinds {
    pub const CREATED: &str = "created";
    pub const TITLE: &str = "title";
    pub const MESSAGES: &str = "messages";
    pub const MODEL: &str = "model";
    pub const DELETED: &str = "deleted";
    pub const TURN_STARTED: &str = "turn_started";
    pub const TURN_ENDED: &str = "turn_ended";
}

/// 一条 `threads_changed`。
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Change {
    pub thread_id: Option<String>,
    pub kinds: Vec<String>,
}

impl Change {
    pub fn parse(data: &Value) -> Self {
        let thread_id = data
            .get(THREAD_ID_FIELD)
            .and_then(Value::as_str)
            .filter(|id| !id.is_empty())
            .map(str::to_owned);
        let kinds = data
            .get(KINDS_FIELD)
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_owned)
                    .collect()
            })
            .unwrap_or_default();
        Self { thread_id, kinds }
    }

    pub fn has(&self, kind: &str) -> bool {
        self.kinds.iter().any(|k| k == kind)
    }
}

/// 跟随状态（挂在 `App` 上）。
#[derive(Debug, Default)]
pub struct SyncState {
    /// 宿主会推 `threads_changed`（`hello` 能力位）；老宿主为 `false`，行为不变。
    pub enabled: bool,
    /// 当前对话正在别处跑一轮（状态栏提示）。
    pub busy_elsewhere: bool,
    /// 记了脏、等一轮结束后再拉的消息 / 模型。
    pub dirty_messages: bool,
    pub dirty_model: bool,
    /// 本连接正在发 `turn.send`、还没拿到应答（这时的开始事件也是回声）。
    pub sending: bool,
    /// 本连接上次自己改对话（一轮结束、新建对话）的时刻（回声宽限从这里算）。
    pub own_change_at: Option<Instant>,
    /// 上次 `/threads` 的条数，静默重拉列表时沿用。
    pub list_limit: Option<u64>,
    /// 当前对话往前翻到哪了（`app/history_paging.rs`）。
    pub paging: crate::app::history_paging::Paging,
}

impl SyncState {
    /// 换了一条对话（或刚重拉了当前对话）：别处在跑、记脏、翻页位置都作废。
    pub fn reset_thread(&mut self) {
        self.busy_elsewhere = false;
        self.dirty_messages = false;
        self.dirty_model = false;
        self.paging = Default::default();
    }

    /// 记下本连接刚自己改了对话：之后 [`OWN_TURN_ECHO_GRACE`] 内的开始 / 结束 / 消息类算回声。
    pub fn mark_own_change(&mut self, now: Instant) {
        self.own_change_at = Some(now);
    }

    /// 现在是否还在本连接上次自己改对话的回声宽限里。
    pub fn in_echo_grace(&self, now: Instant) -> bool {
        self.own_change_at
            .is_some_and(|ended| now.saturating_duration_since(ended) < OWN_TURN_ECHO_GRACE)
    }
}

/// 决策要看的上下文。
#[derive(Debug, Clone, Copy, Default)]
pub struct Context<'a> {
    /// 当前打开的对话。
    pub current: Option<&'a str>,
    /// 本连接正在跑一轮（含刚发出还没应答）。
    pub own_turn: bool,
    /// 本连接一轮刚结束，还在回声宽限里。
    pub echo_grace: bool,
    /// 当前对话正在别处跑一轮。
    pub busy_elsewhere: bool,
}

/// 收到一条改动后要做的事。
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Plan {
    pub reload_list: bool,
    pub reload_messages: bool,
    pub reload_model: bool,
    /// 记脏，等一轮结束再拉。
    pub defer_messages: bool,
    pub defer_model: bool,
    /// 「别处在跑」的新值（`None` 不变）。
    pub busy_elsewhere: Option<bool>,
    /// 当前对话在别处被删了。
    pub deleted: bool,
}

/// 收到 `threads_changed` 后怎么刷新。
pub fn decide(change: &Change, ctx: &Context<'_>) -> Plan {
    // 列表只在条目增删、改名时重拉：别的对话消息变了只影响排序，每次都拉会让 `/use 序号`
    // 对着的条目在用户眼皆底下换位（`/threads` 自己每次都重拉）。
    let mut plan = Plan {
        reload_list: [kinds::CREATED, kinds::DELETED, kinds::TITLE]
            .iter()
            .any(|kind| change.has(kind)),
        ..Plan::default()
    };
    let is_current = matches!(
        (change.thread_id.as_deref(), ctx.current),
        (Some(id), Some(current)) if id == current
    );
    if !is_current {
        return plan;
    }
    if change.has(kinds::DELETED) {
        plan.deleted = true;
        return plan;
    }
    if change.has(kinds::MODEL) {
        if ctx.own_turn {
            plan.defer_model = true;
        } else {
            plan.reload_model = true;
        }
    }
    // 本连接自己这一轮的开始 / 结束 / 消息：内容已在屏上，不重拉。
    if ctx.own_turn || ctx.echo_grace {
        return plan;
    }
    if change.has(kinds::TURN_STARTED) {
        plan.busy_elsewhere = Some(true);
        plan.reload_messages = true;
    } else if change.has(kinds::TURN_ENDED) {
        plan.busy_elsewhere = Some(false);
        plan.reload_messages = true;
    } else if change.has(kinds::MESSAGES) {
        if ctx.busy_elsewhere {
            plan.defer_messages = true;
        } else {
            plan.reload_messages = true;
        }
    }
    plan
}

#[cfg(test)]
#[path = "sync_tests.rs"]
mod tests;
