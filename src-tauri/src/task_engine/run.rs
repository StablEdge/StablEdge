//! 一次完整运行（移植 `runTask.ts::runTaskNow`）：跑图 → 汇总成 [`TaskRunRecord`] → 落盘。
//!
//! - [`execute`]：纯执行，不碰磁盘；测试与预检后的各入口共用。
//! - [`run_registered`]：先落一条 `running` 记录（终端与任务中心立即看到），跑完覆盖成终态记录；
//!   两次落盘都经 `core_runs::save_run`，同时广播 `TASK_RUN_CHANGED`。
//!
//! 状态口径同图形版：有节点超时 → `timeout`；否则被取消或有节点取消 → `cancelled`；否则有节点失败
//! → `failed`；否则 `succeeded`。`summary` 取第一个失败节点的 summary，没有失败时取最后一个 agent
//! 节点的摘要（同 `runTask.ts`）。

use std::sync::Arc;

use chrono::{DateTime, Utc};

use super::active::CancelToken;
use super::codes::MEDIA_BACKEND_NOT_CONFIGURED;
use super::constants::{RUN_ID_PREFIX_HOST_MANUAL, RUN_ID_RAND_LEN};
use super::executor::{run_flow, NodeHook, RunEnv};
use super::preflight::graph_has_media;
use super::registry::Outputs;
use super::text::{keys, RunText};
use super::trace::iso_now;
use crate::commands::error::SerializableError;
use crate::commands::task_storage::codes::TASK_STORAGE_OP_FAILED;
use crate::commands::task_storage::core_runs;
use crate::commands::task_storage::types::{
    TaskDefinition, TaskNodeRun, TaskRunRecord, TaskRunStatus, TaskTrigger, TASK_SCHEMA_VERSION,
};
use crate::host::context::HostContext;

/// 运行参数。
pub(crate) struct RunOpts {
    pub trigger: TaskTrigger,
    /// 调度已落 `queued` 记录时沿用它的 run_id；`None` = 新起一个 `run-host-` id。
    pub run_id: Option<String>,
    /// 交给 start 节点的起始输入（覆盖 start 字段缺省值）。
    pub start_inputs: Outputs,
    /// 节点状态回调（终端桥推节点进度）。
    pub on_node: Option<NodeHook>,
}

impl RunOpts {
    /// 手动运行、无起始输入、无回调。
    pub fn manual() -> Self {
        Self {
            trigger: TaskTrigger::Manual,
            run_id: None,
            start_inputs: Outputs::new(),
            on_node: None,
        }
    }
}

/// 宿主手动运行的 run_id：`run-host-{ms}-{rand8}`（segment-safe）。
pub(crate) fn make_host_run_id(now: DateTime<Utc>) -> String {
    let rand = uuid::Uuid::new_v4().simple().to_string();
    format!(
        "{RUN_ID_PREFIX_HOST_MANUAL}{}-{}",
        now.timestamp_millis(),
        &rand[..RUN_ID_RAND_LEN]
    )
}

fn record(
    def: &TaskDefinition,
    run_id: &str,
    trigger: TaskTrigger,
    started_at: &str,
    status: TaskRunStatus,
) -> TaskRunRecord {
    TaskRunRecord {
        schema_version: TASK_SCHEMA_VERSION,
        run_id: run_id.to_string(),
        task_id: def.id.clone(),
        trigger,
        status,
        started_at: started_at.to_string(),
        finished_at: None,
        summary: String::new(),
        node_runs: Vec::new(),
        logs: None,
    }
}

/// 节点记录 → 整次状态。
fn overall_status(steps: &[TaskNodeRun], cancelled: bool) -> TaskRunStatus {
    let any = |status: TaskRunStatus| steps.iter().any(|step| step.status == status);
    if any(TaskRunStatus::Timeout) {
        TaskRunStatus::Timeout
    } else if cancelled || any(TaskRunStatus::Cancelled) {
        TaskRunStatus::Cancelled
    } else if any(TaskRunStatus::Failed) {
        TaskRunStatus::Failed
    } else {
        TaskRunStatus::Succeeded
    }
}

/// 第一个失败节点的 summary（没有就空）。
fn first_failure(steps: &[TaskNodeRun]) -> String {
    steps
        .iter()
        .find(|step| step.status == TaskRunStatus::Failed && !step.summary.is_empty())
        .map(|step| step.summary.clone())
        .unwrap_or_default()
}

/// 整次 summary：第一个失败 ?? 最后一个 agent 摘要。
fn run_summary(steps: &[TaskNodeRun], last_agent_summary: Option<&str>) -> String {
    let failure = first_failure(steps);
    if failure.is_empty() {
        last_agent_summary.unwrap_or_default().to_string()
    } else {
        failure
    }
}

/// 纯执行：跑完整张图，返回终态记录（不落盘）。
pub(crate) async fn execute(
    def: &TaskDefinition,
    run_id: &str,
    started_at: &str,
    opts: RunOpts,
    cancel: Arc<CancelToken>,
) -> TaskRunRecord {
    if graph_has_media(&def.graph) {
        // 同图形版：媒体生成后端没接入，整次运行直接失败，不留节点记录。
        let mut blocked = record(def, run_id, opts.trigger, started_at, TaskRunStatus::Failed);
        blocked.finished_at = Some(iso_now());
        blocked.summary = RunText::new(keys::MEDIA_BLOCKED)
            .code(MEDIA_BACKEND_NOT_CONFIGURED)
            .render();
        return blocked;
    }
    let env = RunEnv::new(cancel, opts.on_node).with_ids(&def.id, run_id);
    let flow = run_flow(&env, &def.graph, String::new(), opts.start_inputs).await;
    let mut trace = env.into_trace();
    if flow.cancelled {
        trace.finalize(TaskRunStatus::Cancelled, None);
    } else {
        let unfinished = RunText::new(keys::STEP_UNFINISHED).render();
        trace.finalize(TaskRunStatus::Failed, Some(&unfinished));
    }
    let steps = trace.steps();
    let status = overall_status(steps, flow.cancelled);
    let mut done = record(def, run_id, opts.trigger, started_at, status);
    done.finished_at = Some(iso_now());
    done.summary = run_summary(steps, trace.last_agent_summary());
    done.node_runs = steps.to_vec();
    done.logs = trace.logs_json();
    done
}

/// 落盘版运行：先写 `running`，跑完写终态。返回终态记录。
pub(crate) async fn run_registered(
    ctx: &HostContext,
    def: &TaskDefinition,
    run_id: &str,
    opts: RunOpts,
    cancel: Arc<CancelToken>,
) -> Result<TaskRunRecord, SerializableError> {
    let scope_token = ctx
        .try_state()
        .and_then(|state| state.issue_account_scope_token())
        .ok_or_else(|| {
            SerializableError::new(TASK_STORAGE_OP_FAILED, "task_engine.run.scope_token")
        })?;
    let started_at = iso_now();
    let running = record(
        def,
        run_id,
        opts.trigger,
        &started_at,
        TaskRunStatus::Running,
    );
    core_runs::save_run(ctx, &running, &scope_token).await?;
    let done = execute(def, run_id, &started_at, opts, cancel).await;
    core_runs::save_run(ctx, &done, &scope_token).await?;
    Ok(done)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn host_run_id_is_segment_safe() {
        let id = make_host_run_id(Utc::now());
        assert!(id.starts_with(RUN_ID_PREFIX_HOST_MANUAL));
        assert!(!id.contains('/') && !id.contains('\\') && !id.contains(".."));
        let rand = id.rsplit('-').next().unwrap_or_default();
        assert_eq!(rand.len(), RUN_ID_RAND_LEN);
    }

    #[test]
    fn timeout_beats_cancel_and_failure() {
        let step = |status| TaskNodeRun {
            node_id: "n".into(),
            node_type: "delay".into(),
            status,
            started_at: String::new(),
            finished_at: None,
            thread_ref: None,
            summary: "s".into(),
            artifacts: Vec::new(),
            exit_code: None,
            stdout: None,
            stderr: None,
            truncated: None,
            seq: None,
            duration_ms: None,
            outputs_preview: None,
        };
        let failed = step(TaskRunStatus::Failed);
        let timeout = step(TaskRunStatus::Timeout);
        assert!(overall_status(&[failed.clone(), timeout], true) == TaskRunStatus::Timeout);
        assert!(overall_status(std::slice::from_ref(&failed), true) == TaskRunStatus::Cancelled);
        assert!(overall_status(std::slice::from_ref(&failed), false) == TaskRunStatus::Failed);
        assert!(overall_status(&[], false) == TaskRunStatus::Succeeded);
        assert_eq!(first_failure(&[failed]), "s");
        assert_eq!(
            run_summary(&[step(TaskRunStatus::Failed)], Some("agent")),
            "s"
        );
        assert_eq!(run_summary(&[], Some("agent")), "agent");
        assert_eq!(run_summary(&[], None), "");
    }
}
