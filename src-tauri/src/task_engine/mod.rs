//! 宿主任务引擎：在 Rust 侧按图形版前端引擎的口径跑任务中心的图（两种构建都编）。
//!
//! 入口：
//!
//! - [`preflight`]：图里每个节点在本宿主能不能跑（调度据此决定自己跑还是记 `NEEDS_GUI`）。
//! - [`run_now`]：等跑完再返回终态记录（终端 `task.run --wait`、任务模式试跑）。
//! - [`spawn_run`]：后台跑，立即返回 run_id（调度、终端 `task.run`）。
//! - [`cancel`] / [`active_runs`]：取消与查看本进程里在跑的运行。
//!
//! 节点执行器在 [`registry`]：原生节点（1a）与挂接点上的执行节点（1b：code / script / http_request /
//! remote / notify / agent / llm）。
//!
//! 模块：
//!
//! - `active`：活动运行表 + 取消令牌；`policy`：超时 / 重试 / 取消；`graph`：拓扑序与输入解析；
//! - `executor`：图执行主循环；`trace`：节点记录与日志；`run`：汇总成运行记录并落盘；
//! - `nodes`：原生节点执行器；`template` / `condition`：变量引用与条件判断（JS 口径）；
//! - `text`：写进记录的「文案键 + 参数」；`codes` / `constants` / `node_constants` / `llm_constants`：错误码与常量；
//! - `llm_stream`：llm 节点的 DAB 流式对话请求；
//! - `review`：人工审核的待审表（终端 `task.review.*` 作答）。

pub(crate) mod active;
pub(crate) mod codes;
pub(crate) mod condition;
pub(crate) mod constants;
pub(crate) mod executor;
pub(crate) mod graph;
pub(crate) mod llm_constants;
mod llm_local;
pub(crate) mod llm_stream;
pub(crate) mod node_constants;
mod nodes;
pub(crate) mod policy;
pub(crate) mod preflight;
pub(crate) mod registry;
pub(crate) mod review;
pub(crate) mod run;
mod run_env;
pub(crate) mod template;
pub(crate) mod text;
pub(crate) mod trace;

use std::sync::Arc;

use chrono::Utc;

pub(crate) use active::ActiveRun;
pub(crate) use preflight::preflight;
pub(crate) use run::RunOpts;

use crate::commands::error::SerializableError;
use crate::commands::task_storage::types::{TaskDefinition, TaskRunRecord, TaskTrigger};
use crate::host::context::HostContext;

/// 运行结束（含 future 被丢弃）时把它从活动表摘掉。
struct Finish(String);

impl Drop for Finish {
    fn drop(&mut self) {
        active::finish(&self.0);
    }
}

fn register(
    def: &TaskDefinition,
    run_id: &str,
    trigger: TaskTrigger,
) -> Result<Arc<active::CancelToken>, SerializableError> {
    active::register(ActiveRun {
        run_id: run_id.to_string(),
        task_id: def.id.clone(),
        trigger,
        started_at: trace::iso_now(),
    })
    .ok_or_else(|| codes::busy(&def.id))
}

/// 预检 + 登记：返回本次 run_id 与取消令牌。
fn prepare(
    def: &TaskDefinition,
    opts: &RunOpts,
) -> Result<(String, Arc<active::CancelToken>), SerializableError> {
    preflight(def).map_err(|node| node.to_error())?;
    let run_id = opts
        .run_id
        .clone()
        .unwrap_or_else(|| run::make_host_run_id(Utc::now()));
    let cancel = register(def, &run_id, opts.trigger)?;
    Ok((run_id, cancel))
}

/// 跑完再返回终态记录。预检不过回 `TASK_ENGINE_NODE_UNSUPPORTED` / `TASK_ENGINE_MODEL_REQUIRED`，
/// 同一任务已在跑回 `TASK_ENGINE_BUSY`。
pub(crate) async fn run_now(
    ctx: &HostContext,
    def: &TaskDefinition,
    opts: RunOpts,
) -> Result<TaskRunRecord, SerializableError> {
    let (run_id, cancel) = prepare(def, &opts)?;
    let _finish = Finish(run_id.clone());
    run::run_registered(ctx, def, &run_id, opts, cancel).await
}

/// 后台跑，立即返回 run_id；进度与终态经 `TASK_RUN_CHANGED` 广播。
pub(crate) fn spawn_run(
    ctx: &'static HostContext,
    def: TaskDefinition,
    opts: RunOpts,
) -> Result<String, SerializableError> {
    let (run_id, cancel) = prepare(&def, &opts)?;
    let finish = Finish(run_id.clone());
    let id = run_id.clone();
    crate::runtime::spawn_background(async move {
        let _finish = finish;
        if let Err(e) = run::run_registered(ctx, &def, &id, opts, cancel).await {
            tracing::warn!(
                "task_engine.run_failed: task={} run={} code={} err={}",
                def.id,
                id,
                e.code,
                e.message
            );
        }
    });
    Ok(run_id)
}

/// 取消一条本进程里在跑的运行；不在跑回 `TASK_ENGINE_RUN_NOT_FOUND`。
pub(crate) fn cancel(run_id: &str) -> Result<(), SerializableError> {
    if active::cancel(run_id) {
        Ok(())
    } else {
        Err(codes::run_not_found(run_id))
    }
}

/// 本进程里在跑的运行（按开始时间）。
pub(crate) fn active_runs() -> Vec<ActiveRun> {
    active::snapshot()
}

#[cfg(test)]
#[path = "engine_cases_tests.rs"]
mod engine_cases_tests;
