//! 任务中心的桥方法：`task.list` / `task.get` / `task.run` / `task.cancel` / `task.runs` / `task.run_detail`。
//!
//! 只做包装：存储读写在 `commands::task_storage::{core, core_runs}`，运行与取消在 `crate::task_engine`。
//! 方法名、字段名、能力串在 `protocol::task`，推送在 [`super::task_events`]。
//!
//! 谁来跑（口径同调度的托盘场景，`task_sched::dispatch::fire`）：图形版开着窗口时任务归窗口跑，
//! `task.run` 落 `queued` 记录、用 `TASK_DUE`（`trigger: manual`）转交窗口，应答带 `delegated: window`；
//! 窗口没接到才回 `TASK_ENGINE_BUSY`（`reason: window_open`）。图形版在托盘里、纯终端宿主都交宿主任务引擎。
//! `task.cancel` 与 `active` 只看宿主任务引擎在本进程里跑的运行。

use chrono::Utc;
use serde_json::{json, Map, Value};

use super::protocol::task::{delegated, fields, keys, methods, reasons};
use super::protocol::{codes, required_str, BridgeError, BridgeResult};
use super::task_events::{progress_hook, wire_value};
use super::text;
use crate::commands::task_storage::core::{host_ctx, list_items, load_definition};
use crate::commands::task_storage::core_runs::{list_runs, read_run};
use crate::commands::task_storage::layout::limits::MAX_RUNS;
use crate::task_engine::codes::{run_not_found, TASK_ENGINE_BUSY};
use crate::task_engine::{run, ActiveRun, RunOpts};

const HANDLED: [&str; 6] = [
    methods::TASK_LIST,
    methods::TASK_GET,
    methods::TASK_RUN,
    methods::TASK_CANCEL,
    methods::TASK_RUNS,
    methods::TASK_RUN_DETAIL,
];

/// 这个方法归不归这里分派。
pub(super) fn handles(method: &str) -> bool {
    HANDLED.contains(&method)
}

pub(super) async fn dispatch(method: &str, params: &Value) -> BridgeResult {
    match method {
        methods::TASK_LIST => list(),
        methods::TASK_GET => get(params).await,
        methods::TASK_RUN => run_task(params).await,
        methods::TASK_CANCEL => cancel(params),
        methods::TASK_RUNS => runs(params),
        _ => run_detail(params),
    }
}

fn bad_param(name: &str) -> BridgeError {
    text::localized(
        codes::BAD_REQUEST,
        super::mode::keys::BAD_PARAM,
        &[("name", name)],
    )
}

fn active_json(runs: &[ActiveRun]) -> Value {
    let rows: Vec<Value> = runs
        .iter()
        .map(|run| {
            json!({
                fields::RUN_ID: run.run_id,
                fields::TASK_ID: run.task_id,
                fields::TRIGGER: wire_value(run.trigger),
                fields::STARTED_AT: run.started_at,
            })
        })
        .collect();
    Value::Array(rows)
}

/// 宿主任务引擎在本进程里正在跑的运行；给了 `task_id` 只留这个任务的。
fn active_of(task_id: Option<&str>) -> Value {
    let mut runs = crate::task_engine::active_runs();
    if let Some(task_id) = task_id {
        runs.retain(|run| run.task_id == task_id);
    }
    active_json(&runs)
}

fn list() -> BridgeResult {
    let tasks = list_items(host_ctx()?)?;
    Ok(json!({ fields::TASKS: tasks, fields::ACTIVE: active_of(None) }))
}

async fn get(params: &Value) -> BridgeResult {
    let task_id = required_str(params, fields::TASK_ID)?;
    let task = load_definition(host_ctx()?, task_id).await?;
    Ok(json!({ fields::TASK: task }))
}

/// 可选布尔参数：没给为 `false`，给了别的类型报参数错。
fn optional_bool(params: &Value, name: &str) -> Result<bool, BridgeError> {
    match params.get(name) {
        None | Some(Value::Null) => Ok(false),
        Some(value) => value.as_bool().ok_or_else(|| bad_param(name)),
    }
}

/// `start_inputs`：没给为空表，给了必须是对象。
fn start_inputs(params: &Value) -> Result<Map<String, Value>, BridgeError> {
    match params.get(fields::START_INPUTS) {
        None | Some(Value::Null) => Ok(Map::new()),
        Some(Value::Object(inputs)) => Ok(inputs.clone()),
        Some(_) => Err(bad_param(fields::START_INPUTS)),
    }
}

/// 图形版开着窗口：任务归窗口跑（同调度口径）。
fn window_open() -> BridgeError {
    text::localized(TASK_ENGINE_BUSY, keys::WINDOW_OPEN, &[])
        .with_field(fields::REASON, reasons::WINDOW_OPEN)
}

/// 图形版开着窗口：转交窗口跑（`wait` 不生效，结果看 `task.run_changed` / `task.runs`）。
async fn hand_to_window(task_id: &str, inputs: Map<String, Value>) -> BridgeResult {
    match crate::task_sched::headless_due::hand_manual(task_id, inputs).await {
        Some(run_id) => Ok(json!({
            fields::TASK_ID: task_id,
            fields::RUN_ID: run_id,
            fields::DELEGATED: delegated::WINDOW,
        })),
        None => Err(window_open()),
    }
}

async fn run_task(params: &Value) -> BridgeResult {
    let task_id = required_str(params, fields::TASK_ID)?;
    let wait = optional_bool(params, fields::WAIT)?;
    let inputs = start_inputs(params)?;
    let ctx = host_ctx()?;
    let definition = load_definition(ctx, task_id).await?;
    if crate::task_sched::headless_due::frontend_has_window() {
        return hand_to_window(task_id, inputs).await;
    }
    // run_id 先定下来，节点回调才能带上它。
    let run_id = run::make_host_run_id(Utc::now());
    let mut opts = RunOpts::manual();
    opts.run_id = Some(run_id.clone());
    opts.start_inputs = inputs;
    opts.on_node = Some(progress_hook(task_id, &run_id));
    if wait {
        let record = crate::task_engine::run_now(ctx, &definition, opts).await?;
        return Ok(json!({ fields::RUN: record }));
    }
    let run_id = crate::task_engine::spawn_run(ctx, definition, opts)?;
    Ok(json!({ fields::TASK_ID: task_id, fields::RUN_ID: run_id }))
}

fn cancel(params: &Value) -> BridgeResult {
    let run_id = required_str(params, fields::RUN_ID)?;
    crate::task_engine::cancel(run_id)?;
    Ok(json!({ fields::CANCELLED: true }))
}

/// `limit`：没给用上限；给了必须是正整数，超过上限按上限。
fn limit_of(params: &Value) -> Result<usize, BridgeError> {
    match params.get(fields::LIMIT) {
        None | Some(Value::Null) => Ok(MAX_RUNS),
        Some(value) => value
            .as_u64()
            .filter(|limit| *limit > 0)
            .map(|limit| usize::try_from(limit).unwrap_or(MAX_RUNS).min(MAX_RUNS))
            .ok_or_else(|| bad_param(fields::LIMIT)),
    }
}

fn runs(params: &Value) -> BridgeResult {
    let task_id = required_str(params, fields::TASK_ID)?;
    let limit = limit_of(params)?;
    let runs = list_runs(host_ctx()?, task_id, limit)?;
    Ok(json!({ fields::RUNS: runs, fields::ACTIVE: active_of(Some(task_id)) }))
}

fn run_detail(params: &Value) -> BridgeResult {
    let task_id = required_str(params, fields::TASK_ID)?;
    let run_id = required_str(params, fields::RUN_ID)?;
    let record = read_run(host_ctx()?, task_id, run_id)?.ok_or_else(|| run_not_found(run_id))?;
    Ok(json!({ fields::RUN: record }))
}

#[cfg(test)]
#[path = "task_methods_tests.rs"]
mod tests;
