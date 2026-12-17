//! 谁来认领投递，以及宿主这边每条对话的闸门。
//!
//! [`host_claims`]：只有本进程是无窗口宿主（纯终端宿主，或 `--headless` 启动的图形版），并且一个
//! 前端窗口都没登记时才由宿主投；正常启动的图形版恒为假，前端投递器照旧（`peer::inbox::window_may_deliver`）。
//! 每认领一条都重新算一次：窗口半途登记后宿主不再接新活，手上的轮跑完结算，租约保证不会重投。
//!
//! [`admit`]：同一条对话同时只投一轮；起轮失败后冷却一阵（释放认领会再广播一次，不冷却会原地打转）；
//! 宿主在同一条对话上连续开轮最多 [`MAX_CHAINED_TURNS`] 次（peer 消息互相触发也算），用户自己发一句
//! （[`note_user_turn`]）或重启进程才清零。

use std::collections::{HashMap, HashSet};
use std::sync::{LazyLock, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use crate::storage::{window_threads, window_workspaces};

/// 同 `channel/background_wake.rs` 的 `MAX_CHAINED_WAKES`。
pub(super) const MAX_CHAINED_TURNS: u32 = 8;
/// 起轮失败（没登录、没模型、写库失败等）后这条对话多久不再试；30 秒补查会再来。
const FAILURE_COOLDOWN: Duration = Duration::from_secs(60);

/// 本进程现在是不是投递的认领者。
pub(crate) fn host_claims() -> bool {
    let headless = crate::host::role::is_terminal_host() || crate::tui_bridge::headless_requested();
    headless && window_workspaces::is_empty() && window_threads::all().is_empty()
}

/// 传给各服务函数的归属判断（`deliverable(thread, workspace)`）。
pub(super) fn deliverable(thread_id: &str, _workspace: Option<&str>) -> bool {
    host_claims() && window_threads::owner_of(thread_id).is_none()
}

#[derive(Default)]
struct Gate {
    in_flight: HashSet<String>,
    chain: HashMap<String, u32>,
    /// 已经为超限报过一次的对话：之后静默跳过。
    chain_reported: HashSet<String>,
    cooldown: HashMap<String, Instant>,
    /// 宿主正在投的定时运行（run id）。
    runs: HashSet<String>,
}

static GATE: LazyLock<Mutex<Gate>> = LazyLock::new(Mutex::default);

fn gate() -> MutexGuard<'static, Gate> {
    GATE.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 进闸的结果。
pub(super) enum Admit {
    Go(Lease),
    Skip,
    /// 轮链刚超限（每条对话只报这一次）。
    ChainLimit,
}

/// 这条对话正由宿主投着；放掉（drop）后才会再投。
pub(super) struct Lease {
    thread_id: String,
}

impl Lease {
    pub(super) fn thread_id(&self) -> &str {
        &self.thread_id
    }

    /// 真的起了一轮：轮链计数加一。
    pub(super) fn started(&self) {
        *gate().chain.entry(self.thread_id.clone()).or_default() += 1;
    }

    /// 起轮失败或刚软释放：冷却一阵。
    pub(super) fn cool_down(&self) {
        let until = Instant::now() + FAILURE_COOLDOWN;
        gate().cooldown.insert(self.thread_id.clone(), until);
    }
}

impl Drop for Lease {
    fn drop(&mut self) {
        gate().in_flight.remove(&self.thread_id);
    }
}

#[derive(Debug, PartialEq, Eq)]
enum Verdict {
    Go,
    Skip,
    ChainLimit,
}

impl Gate {
    /// 放不放行；放行时记上在投。
    fn judge(&mut self, thread_id: &str, chained: bool, now: Instant) -> Verdict {
        self.cooldown.retain(|_, until| *until > now);
        if self.in_flight.contains(thread_id) || self.cooldown.contains_key(thread_id) {
            return Verdict::Skip;
        }
        if chained && self.chain.get(thread_id).copied().unwrap_or(0) >= MAX_CHAINED_TURNS {
            return if self.chain_reported.insert(thread_id.to_owned()) {
                Verdict::ChainLimit
            } else {
                Verdict::Skip
            };
        }
        self.in_flight.insert(thread_id.to_owned());
        Verdict::Go
    }

    fn reset(&mut self, thread_id: &str) {
        self.chain.remove(thread_id);
        self.chain_reported.remove(thread_id);
        self.cooldown.remove(thread_id);
    }
}

/// 想在这条对话上投一轮。`chained` 为假的（定时轮）不计轮链。
pub(super) fn admit(thread_id: &str, chained: bool) -> Admit {
    if !deliverable(thread_id, None) {
        return Admit::Skip;
    }
    match gate().judge(thread_id, chained, Instant::now()) {
        Verdict::Go => Admit::Go(Lease {
            thread_id: thread_id.to_owned(),
        }),
        Verdict::Skip => Admit::Skip,
        Verdict::ChainLimit => Admit::ChainLimit,
    }
}

/// 用户自己发了一句：这条对话的轮链计数、超限记录、冷却全部清掉。
pub(crate) fn note_user_turn(thread_id: &str) {
    gate().reset(thread_id);
}

/// 这条定时运行由宿主接手；已在投时返回 `None`。
pub(super) fn hold_run(run_id: &str) -> Option<RunHold> {
    gate()
        .runs
        .insert(run_id.to_owned())
        .then(|| RunHold(run_id.to_owned()))
}

/// 定时运行的占位；放掉后同一条运行才会再被接手。
pub(super) struct RunHold(String);

impl Drop for RunHold {
    fn drop(&mut self) {
        gate().runs.remove(&self.0);
    }
}

#[cfg(test)]
#[path = "claimer_tests.rs"]
mod tests;
