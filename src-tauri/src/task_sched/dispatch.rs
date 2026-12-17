//! 到期点分派（两种宿主共用）：一个到期点该跳过、交前端，还是由宿主任务引擎自己跑。
//!
//! 判定顺序（[`decide`]）：错过 → 同任务在跑 → 全局并发满 → 定义读不出 / 无人值守校验不过 →
//! 预检（[`crate::task_engine::preflight`]）。被拦下的记一条 `skipped` run，绝不静默丢（设计 §5.4）。
//!
//! 放行之后（[`fire`]）：
//!
//! - 带了前端执行器（图形版）且有窗口：落 `queued` run，`TASK_DUE` 交给前端图引擎（前端什么节点
//!   都能跑，预检结果不影响）；
//! - 其余情况（纯终端宿主；图形版在托盘里、一个窗口都没开）：预检通过就交宿主引擎后台跑
//!   （[`crate::task_engine::spawn_run`]），预检不过记 `skipped`（`TASK_SCHEDULE_NEEDS_GUI`，
//!   带第一个跑不了的节点）。
//!
//! 前端执行器由图形版调度入口交给 tick loop（`headless_due::spawn(Some(..))`），纯终端宿主传 `None`；
//! 本文件不碰窗口与应用句柄。

use std::collections::HashSet;

use chrono::{DateTime, Utc};
use serde_json::{Map, Value};

use super::guard;
use super::headless_due::Fired;
use super::run_record::{make_run_id, skipped_record};
use crate::commands::task_storage::types::{
    TaskDefinition, TaskIndexEntry, TaskRunRecord, TaskRunStatus, TaskTrigger, TASK_SCHEMA_VERSION,
};
use crate::commands::task_storage::{core_runs, layout, runs, validate};
use crate::host::context::HostContext;
use crate::ipc::payloads::TaskDuePayload;
use crate::state::{AccountScopeToken, AppState};
use crate::task_engine::codes::{UnsupportedNode, TASK_ENGINE_BUSY, TASK_ENGINE_MODEL_REQUIRED};
use crate::task_engine::text::{keys, params, RunText};
use crate::task_engine::RunOpts;

/// `skipped` 记录与 `task_needs_gui` 的错误码：图里有宿主引擎跑不了的节点，要图形版窗口来跑。
pub(crate) const NEEDS_GUI_CODE: &str = "TASK_SCHEDULE_NEEDS_GUI";

/// 前端图引擎（图形版窗口）。
pub(crate) trait Frontend: Send + Sync {
    /// 现在有没有能接任务的窗口。
    fn has_window(&self) -> bool;
    /// 交给前端（`TASK_DUE`）；没交出去返回 `false`。
    fn run(&self, ctx: &HostContext, payload: &TaskDuePayload) -> bool;
}

/// 图形版调度入口交给 tick loop 的前端执行器。
pub(crate) type FrontendExecutor = Box<dyn Frontend>;

/// 本 tick 的并发口径：哪些任务有活跃 run、全局活跃几条（`runs_index` + 本进程引擎）。
pub(super) struct Load {
    active_tasks: HashSet<String>,
    active_total: usize,
}

impl Load {
    pub fn measure(state: &AppState, entries: &[TaskIndexEntry], now: DateTime<Utc>) -> Self {
        let mut active_tasks = HashSet::new();
        for t in entries.iter().filter(|t| t.enabled && t.schedule.is_some()) {
            let in_index = layout::runs_dir(state, &t.id)
                .ok()
                .and_then(|root| runs::read_runs_index(&root).ok())
                .is_some_and(|idx| guard::task_has_active_run(&idx, now));
            if in_index || crate::task_engine::active::task_is_active(&t.id) {
                active_tasks.insert(t.id.clone());
            }
        }
        let active_total = active_tasks.len();
        Self {
            active_tasks,
            active_total,
        }
    }

    fn started(&mut self, task_id: &str) {
        self.active_tasks.insert(task_id.to_string());
        self.active_total += 1;
    }
}

/// 一个到期点的判定。
pub(super) enum DueDecision {
    /// 记 `skipped`，summary 是原因（[`RunText`] 的落盘串）。
    Skip(String),
    /// 宿主引擎跑不了（预检不过）：有窗口交前端，否则记 `NEEDS_GUI`。
    NeedsGui(UnsupportedNode),
    /// 宿主引擎能跑。
    Run(Box<TaskDefinition>),
}

/// 读出完整定义并做内存迁移（不写回磁盘，迁移落盘只在 `task_get` 时做）。
fn load_definition(state: &AppState, task_id: &str) -> Result<TaskDefinition, String> {
    let path = layout::task_dir(state, task_id)
        .map_err(|error| error.message)?
        .join(layout::fs_layout::TASK_DEFINITION);
    let bytes = std::fs::read(&path).map_err(|error| error.to_string())?;
    let raw = serde_json::from_slice(&bytes).map_err(|error| error.to_string())?;
    let migrated = crate::node::migrate::migrate_task_definition(raw)?;
    serde_json::from_value(migrated.value).map_err(|error| error.to_string())
}

fn invalid_text(detail: impl std::fmt::Display) -> RunText {
    RunText::new(keys::SKIP_INVALID_CONFIG).with(params::DETAIL, detail.to_string())
}

fn invalid(detail: impl std::fmt::Display) -> DueDecision {
    DueDecision::Skip(invalid_text(detail).render())
}

/// 判定一个到期点（纯读，不落盘）。
pub(super) fn decide(state: &AppState, point: &Fired, load: &Load) -> DueDecision {
    if let Some(key) = gate(point, load) {
        return DueDecision::Skip(RunText::new(key).render());
    }
    match load_definition(state, &point.task_id) {
        Ok(definition) => judge(definition),
        Err(error) => invalid(error),
    }
}

/// 不读盘的三道闸：错过 → 同任务在跑 → 全局并发满；拦下时回跳过原因的文案键。
fn gate(point: &Fired, load: &Load) -> Option<&'static str> {
    if point.missed {
        return Some(keys::SKIP_MISSED);
    }
    if load.active_tasks.contains(&point.task_id) {
        return Some(keys::SKIP_ACTIVE_RUN);
    }
    if guard::global_capacity_reached(load.active_total) {
        return Some(keys::SKIP_CAPACITY);
    }
    None
}

/// 定义读出来以后：无人值守校验 → 预检。
fn judge(definition: TaskDefinition) -> DueDecision {
    // 迁移只负责结构版本，不猜测模型；空值和历史 `auto` 保持未选择，在这里要求用户修正。
    if let Err(error) = validate::validate_unattended(&definition.graph) {
        return invalid(error);
    }
    match crate::task_engine::preflight(&definition) {
        Ok(()) => DueDecision::Run(Box::new(definition)),
        Err(node) if node.reason_code == TASK_ENGINE_MODEL_REQUIRED => DueDecision::Skip(
            invalid_text(node.to_error().message)
                .code(TASK_ENGINE_MODEL_REQUIRED)
                .render(),
        ),
        Err(node) => DueDecision::NeedsGui(node),
    }
}

/// 一个到期点分派完的结果。
pub(super) enum Outcome {
    Skipped,
    /// 交给了前端图引擎（`run_id` 是预落的 `queued` 记录）。
    Handed,
    /// 宿主引擎后台在跑。
    Started,
    /// 记了 `NEEDS_GUI`；调用方据此提醒终端。
    NeedsGui {
        run_id: String,
        node: UnsupportedNode,
    },
}

async fn persist_skip(
    ctx: &HostContext,
    scope_token: &AccountScopeToken,
    point: &Fired,
    now: DateTime<Utc>,
    reason: &str,
) -> Option<String> {
    let record = skipped_record(&point.task_id, point.due, now, reason);
    match core_runs::save_run(ctx, &record, scope_token).await {
        Ok(()) => Some(record.run_id),
        Err(e) => {
            tracing::warn!(
                "task_sched.save_skipped: task={} err={}",
                point.task_id,
                e.message
            );
            None
        }
    }
}

/// 交给前端的一次运行：哪个任务、谁触发、起始输入（调度为空表）。
pub(super) struct Handoff {
    pub task_id: String,
    pub trigger: TaskTrigger,
    pub start_inputs: Map<String, Value>,
}

/// 落 `queued` run → `TASK_DUE` 交前端；返回 run_id 与前端接没接到，没落成盘回 `None`。
pub(super) async fn hand_to_frontend(
    ctx: &HostContext,
    scope_token: &AccountScopeToken,
    handoff: Handoff,
    now: DateTime<Utc>,
    frontend: &dyn Frontend,
) -> Option<(String, bool)> {
    let run_id = make_run_id(now);
    let record = TaskRunRecord {
        schema_version: TASK_SCHEMA_VERSION,
        run_id: run_id.clone(),
        task_id: handoff.task_id.clone(),
        trigger: handoff.trigger,
        status: TaskRunStatus::Queued,
        started_at: now.to_rfc3339(),
        finished_at: None,
        summary: String::new(),
        node_runs: vec![],
        logs: None,
    };
    if let Err(e) = core_runs::save_run(ctx, &record, scope_token).await {
        tracing::warn!(
            "task_sched.save_queued: task={} err={}",
            handoff.task_id,
            e.message
        );
        return None;
    }
    let payload = TaskDuePayload {
        task_id: handoff.task_id,
        run_id: run_id.clone(),
        trigger: handoff.trigger,
        start_inputs: handoff.start_inputs,
    };
    let delivered = frontend.run(ctx, &payload);
    if !delivered {
        tracing::warn!(
            "task_sched.emit_due: task={} run={}",
            payload.task_id,
            run_id
        );
    }
    Some((run_id, delivered))
}

/// 本 tick 的分派环境：宿主上下文、账号令牌、前端执行器（纯终端宿主为 `None`）。
pub(super) struct Env<'a> {
    pub ctx: &'static HostContext,
    pub scope_token: &'a AccountScopeToken,
    pub frontend: Option<&'a dyn Frontend>,
}

/// 分派一个到期点。
pub(super) async fn fire(
    env: &Env<'_>,
    point: &Fired,
    now: DateTime<Utc>,
    load: &mut Load,
) -> Outcome {
    let (ctx, scope_token) = (env.ctx, env.scope_token);
    let decision = decide(ctx.state(), point, load);
    if let DueDecision::Skip(reason) = &decision {
        persist_skip(ctx, scope_token, point, now, reason).await;
        return Outcome::Skipped;
    }
    // 托盘场景（图形版在、没开窗口）与纯终端宿主一样走宿主引擎。
    if let Some(frontend) = env.frontend.filter(|frontend| frontend.has_window()) {
        // 多窗口下只交给最近聚焦的一个窗口，否则每个窗口各跑一遍。
        let handoff = Handoff {
            task_id: point.task_id.clone(),
            trigger: TaskTrigger::Schedule,
            start_inputs: Map::new(),
        };
        return match hand_to_frontend(ctx, scope_token, handoff, now, frontend).await {
            Some((run_id, _)) => {
                load.started(&point.task_id);
                tracing::info!(
                    "task_sched.dispatched: task={} run={}",
                    point.task_id,
                    run_id
                );
                Outcome::Handed
            }
            None => Outcome::Skipped,
        };
    }
    run_on_host(ctx, scope_token, point, now, load, decision).await
}

/// `NEEDS_GUI` 的 `skipped` summary：带第一个跑不了的节点（类型翻成显示名、id 原样）和错误码。
pub(super) fn needs_gui_reason(node: &UnsupportedNode) -> String {
    RunText::new(keys::SKIP_NEEDS_GUI)
        .with(params::NODE_TYPE, node.node_type.as_str())
        .with(params::NODE, node.node_id.as_str())
        .code(NEEDS_GUI_CODE)
        .render()
}

/// 宿主引擎接手：预检通过的后台跑，预检不过的记 `NEEDS_GUI`。
async fn run_on_host(
    ctx: &'static HostContext,
    scope_token: &AccountScopeToken,
    point: &Fired,
    now: DateTime<Utc>,
    load: &mut Load,
    decision: DueDecision,
) -> Outcome {
    let definition = match decision {
        DueDecision::Run(definition) => *definition,
        DueDecision::NeedsGui(node) => {
            let reason = needs_gui_reason(&node);
            return match persist_skip(ctx, scope_token, point, now, &reason).await {
                Some(run_id) => Outcome::NeedsGui { run_id, node },
                None => Outcome::Skipped,
            };
        }
        DueDecision::Skip(reason) => {
            persist_skip(ctx, scope_token, point, now, &reason).await;
            return Outcome::Skipped;
        }
    };
    let opts = RunOpts {
        trigger: TaskTrigger::Schedule,
        run_id: Some(make_run_id(now)),
        start_inputs: Default::default(),
        on_node: None,
    };
    match crate::task_engine::spawn_run(ctx, definition, opts) {
        Ok(run_id) => {
            load.started(&point.task_id);
            tracing::info!("task_sched.host_run: task={} run={}", point.task_id, run_id);
            Outcome::Started
        }
        Err(e) => {
            let reason = if e.code == TASK_ENGINE_BUSY {
                RunText::new(keys::SKIP_ACTIVE_RUN).render()
            } else {
                invalid_text(e.message).render()
            };
            persist_skip(ctx, scope_token, point, now, &reason).await;
            Outcome::Skipped
        }
    }
}

#[cfg(test)]
#[path = "dispatch_tests.rs"]
mod tests;
