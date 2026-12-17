//! 任务中心到期看守（两种宿主共用的 tick loop；模块名沿用 plan-c-t1a C3 时的叫法）。
//!
//! 每 tick 重读任务索引，用同一套到期推算（[`super::due`]）推进到期表，把到期点逐个交给
//! [`super::dispatch::fire`]：图形版有窗口交前端图引擎，否则由宿主任务引擎跑；到期表发布给
//! `task_list` 显示「下一次运行」。任务被禁用 / 删除 / 改配置后最迟一个 tick 内收敛。
//!
//! 宿主引擎跑不了的到期点记 `skipped`（[`NEEDS_GUI_CODE`]），每个任务在本进程里只提醒终端一次：
//! 桥广播 `task_needs_gui`（有连接收到才算提醒过），同时记一条 info 日志。

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use chrono::{DateTime, Utc};
use serde_json::{Map, Value};

use super::constants::TICK_INTERVAL_SECS;
use super::dispatch::{self, Env, FrontendExecutor, Handoff, Load, Outcome, NEEDS_GUI_CODE};
use super::due::{miss_tolerance, next_due_after};
use crate::commands::task_storage::definitions;
use crate::commands::task_storage::types::{TaskIndexEntry, TaskTrigger};
use crate::task_engine::codes::UnsupportedNode;
use crate::tui_bridge::NeedsGuiNotice;

/// 图形版调度入口交来的前端执行器（纯终端宿主没有）。放在进程级，终端桥 `task.run` 判断
/// 「有没有窗口」时与调度同一个口径（[`frontend_has_window`]）。
static FRONTEND: OnceLock<FrontendExecutor> = OnceLock::new();

/// 图形版现在有没有能接任务的窗口；纯终端宿主、图形版在托盘里时为 `false`（同 [`dispatch::fire`]）。
pub(crate) fn frontend_has_window() -> bool {
    FRONTEND.get().is_some_and(|frontend| frontend.has_window())
}

/// 终端 `task.run` 在图形版开着窗口时转交窗口跑（触发方式 `manual`）：落 `queued` run → `TASK_DUE`。
/// 返回预落记录的 run_id；没窗口、宿主未就绪、没落成盘或前端没接到时回 `None`。
pub(crate) async fn hand_manual(task_id: &str, start_inputs: Map<String, Value>) -> Option<String> {
    let frontend = FRONTEND.get().filter(|frontend| frontend.has_window())?;
    let ctx = crate::host::context().ok()?;
    let scope_token = ctx.try_state()?.issue_account_scope_token()?;
    let handoff = Handoff {
        task_id: task_id.to_string(),
        trigger: TaskTrigger::Manual,
        start_inputs,
    };
    match dispatch::hand_to_frontend(ctx, &scope_token, handoff, Utc::now(), &**frontend).await {
        Some((run_id, true)) => Some(run_id),
        _ => None,
    }
}

/// 宿主 `AppState` 就绪后拉起（常驻后台任务，随进程退出）。图形版由 `scheduler::start` 带上前端
/// 执行器调用，纯终端宿主传 `None`。
pub(crate) fn spawn(frontend: Option<FrontendExecutor>) {
    crate::commands::task_storage::list_item::register_next_due(super::due_registry::next_due_at);
    if let Some(frontend) = frontend {
        if FRONTEND.set(frontend).is_err() {
            tracing::warn!("task_sched.frontend_already_set");
        }
    }
    crate::runtime::spawn_background(async move {
        let mut due_map: HashMap<String, DateTime<Utc>> = HashMap::new();
        let mut reminded = Reminded::default();
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(TICK_INTERVAL_SECS)).await;
            let frontend = FRONTEND.get().map(|frontend| &**frontend);
            tick(&mut due_map, &mut reminded, frontend).await;
            super::due_registry::publish(&due_map);
        }
    });
}

/// 本进程里提醒过的任务：日志每个任务只记一次；终端推送到有连接收到为止。
#[derive(Default)]
struct Reminded {
    logged: HashSet<String>,
    reached: HashSet<String>,
}

impl Reminded {
    /// 记了 `NEEDS_GUI` 的到期点：日志每任务一次，终端推到有连接收到为止。
    fn needs_gui(&mut self, point: &Fired, run_id: &str, node: &UnsupportedNode) {
        if self.logged.insert(point.task_id.clone()) {
            tracing::info!(
                "task_sched.needs_gui: task={} run={} code={} node={} type={}",
                point.task_id,
                run_id,
                NEEDS_GUI_CODE,
                node.node_id,
                node.node_type
            );
        }
        if self.reached.contains(&point.task_id) {
            return;
        }
        let due_at = point.due.to_rfc3339();
        let reached = crate::tui_bridge::notify_task_needs_gui(&NeedsGuiNotice {
            task_id: &point.task_id,
            task_name: &point.task_name,
            due_at: &due_at,
            run_id,
            code: NEEDS_GUI_CODE,
            node_id: &node.node_id,
            node_type: &node.node_type,
        });
        if reached > 0 {
            self.reached.insert(point.task_id.clone());
        }
    }
}

/// 本 tick 到期的一个点。
#[derive(Debug, PartialEq)]
pub(super) struct Fired {
    pub task_id: String,
    pub task_name: String,
    pub due: DateTime<Utc>,
    /// 过期超过一个周期（睡眠 / 宿主没开）。
    pub missed: bool,
}

/// 推进到期表：清掉已删除 / 停用 / 摘掉定时的；首次登记只推算不触发；
/// 到期的先把下一个点推到未来（错过多个周期也一步到位），再报出来。
pub(super) fn advance(
    due_map: &mut HashMap<String, DateTime<Utc>>,
    entries: &[TaskIndexEntry],
    now: DateTime<Utc>,
) -> Vec<Fired> {
    due_map.retain(|id, _| {
        entries
            .iter()
            .any(|t| t.id == *id && t.enabled && t.schedule.is_some())
    });
    let mut fired = Vec::new();
    for t in entries.iter().filter(|t| t.enabled) {
        let Some(schedule) = &t.schedule else {
            continue;
        };
        let Some(due) = due_map.get(&t.id).copied() else {
            match next_due_after(schedule, now) {
                Some(d) => {
                    due_map.insert(t.id.clone(), d);
                }
                None => tracing::warn!(
                    "task_sched.schedule_invalid: task={} expr={}",
                    t.id,
                    schedule.expr
                ),
            }
            continue;
        };
        if now < due {
            continue;
        }
        match next_due_after(schedule, now) {
            Some(next) => due_map.insert(t.id.clone(), next),
            None => due_map.remove(&t.id),
        };
        fired.push(Fired {
            task_id: t.id.clone(),
            task_name: t.name.clone(),
            due,
            missed: now - due > miss_tolerance(schedule),
        });
    }
    fired
}

async fn tick(
    due_map: &mut HashMap<String, DateTime<Utc>>,
    reminded: &mut Reminded,
    frontend: Option<&dyn dispatch::Frontend>,
) {
    let Ok(ctx) = crate::host::context() else {
        return;
    };
    let Some(state) = ctx.try_state() else {
        return;
    };
    let Some(scope_token) = state.issue_account_scope_token() else {
        return;
    };
    let entries = match definitions::read_task_index(&state.tasks_dir()) {
        Ok(v) => v,
        Err(e) => {
            tracing::warn!("task_sched.read_index: {}", e);
            return;
        }
    };
    let now = Utc::now();
    let fired = advance(due_map, &entries, now);
    if fired.is_empty() {
        return;
    }
    let mut load = Load::measure(state, &entries, now);
    let env = Env {
        ctx,
        scope_token: &scope_token,
        frontend,
    };
    for point in fired {
        if let Outcome::NeedsGui { run_id, node } =
            dispatch::fire(&env, &point, now, &mut load).await
        {
            reminded.needs_gui(&point, &run_id, &node);
        }
    }
}

#[cfg(test)]
#[path = "headless_due_tests.rs"]
mod tests;
