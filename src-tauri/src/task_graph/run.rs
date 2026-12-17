//! 试运行（`graph_run_task` / `graph_run_result`）：存盘后交 1a 的宿主任务引擎跑，结果按
//! 图形版 `builder/testRunBridge.ts` 的形状回给模型。
//!
//! 引擎自己落运行记录；这里只记「这条对话的这个任务最近一次试运行」的 run id（进程内，同图形版
//! `lastRunByTask`），读结果时从任务存储回读。summary 是带键文案，回给模型前先翻译。

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use serde_json::{json, Value};

use super::codes::{OpResult, TASK_GRAPH_OP_NODE_NOT_FOUND};
use super::constants::{text_keys, RESULT_MAX_CHARS, TRUNCATION_MARK};
use super::messages;
use super::run_text;
use crate::commands::task_storage::core_runs;
use crate::commands::task_storage::types::{
    TaskDefinition, TaskNodeRun, TaskRunRecord, TaskRunStatus,
};
use crate::host::context::HostContext;

type LastRuns = Mutex<HashMap<String, String>>;

fn last_runs() -> &'static LastRuns {
    static RUNS: OnceLock<LastRuns> = OnceLock::new();
    RUNS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn run_key(thread_id: &str, task_id: &str) -> String {
    format!("{thread_id}:{task_id}")
}

/// 超过上限截到 `上限 - 1` 个字符再加省略号（图形版按 UTF-16 单元数，这里按字符数）。
pub(crate) fn truncate(value: &str) -> String {
    if value.chars().count() <= RESULT_MAX_CHARS {
        return value.to_owned();
    }
    let mut cut: String = value.chars().take(RESULT_MAX_CHARS - 1).collect();
    cut.push(TRUNCATION_MARK);
    cut
}

fn summary_text(raw: &str) -> Value {
    if raw.is_empty() {
        return Value::from(raw);
    }
    Value::from(truncate(&run_text::translate(raw)))
}

fn optional_text(raw: Option<&str>) -> Value {
    match raw {
        None => Value::Null,
        Some("") => Value::from(""),
        Some(text) => Value::from(truncate(text)),
    }
}

fn summarize_node(node: &TaskNodeRun) -> Value {
    let summary = summary_text(&node.summary);
    let error = if node.status == TaskRunStatus::Failed {
        summary.clone()
    } else {
        Value::Null
    };
    json!({
        "nodeId": node.node_id,
        "type": node.node_type,
        "status": node.status,
        "summary": summary,
        "exitCode": node.exit_code,
        "error": error,
    })
}

/// 一次运行的概要（`summarizeBuilderRun`）。
pub(crate) fn summarize(record: &TaskRunRecord) -> Value {
    let nodes: Vec<Value> = record.node_runs.iter().map(summarize_node).collect();
    json!({
        "runId": record.run_id,
        "taskId": record.task_id,
        "status": record.status,
        "summary": summary_text(&record.summary),
        "startedAt": record.started_at,
        "finishedAt": record.finished_at,
        "nodes": nodes,
    })
}

/// 运行详情（`builderRunDetail`）：可只看一个节点。
pub(crate) fn detail(record: &TaskRunRecord, node_id: Option<&str>) -> Value {
    let nodes: Vec<Value> = record
        .node_runs
        .iter()
        .filter(|node| node_id.is_none_or(|id| node.node_id == id))
        .map(|node| {
            let mut value = summarize_node(node);
            if let Some(object) = value.as_object_mut() {
                object.insert("stdout".into(), optional_text(node.stdout.as_deref()));
                object.insert("stderr".into(), optional_text(node.stderr.as_deref()));
                object.insert("artifacts".into(), json!(node.artifacts));
                object.insert("truncated".into(), json!(node.truncated));
            }
            value
        })
        .collect();
    json!({"runId": record.run_id, "status": record.status, "nodes": nodes})
}

/// 跑一次已落盘的任务（手动触发）并记下 run id。
pub(crate) async fn run_saved(
    ctx: &HostContext,
    thread_id: &str,
    definition: &TaskDefinition,
) -> OpResult<TaskRunRecord> {
    let record =
        crate::task_engine::run_now(ctx, definition, crate::task_engine::RunOpts::manual()).await?;
    let mut runs = last_runs().lock().unwrap_or_else(|e| e.into_inner());
    runs.insert(run_key(thread_id, &definition.id), record.run_id.clone());
    Ok(record)
}

/// 这条对话这个任务最近一次试运行；没有（或记录已删）报 `noRunResult`。
pub(crate) fn last_run(
    ctx: &HostContext,
    thread_id: &str,
    task_id: &str,
) -> OpResult<TaskRunRecord> {
    let run_id = {
        let runs = last_runs().lock().unwrap_or_else(|e| e.into_inner());
        runs.get(&run_key(thread_id, task_id)).cloned()
    };
    let missing = || messages::localized(TASK_GRAPH_OP_NODE_NOT_FOUND, text_keys::NO_RUN_RESULT);
    let Some(run_id) = run_id else {
        return Err(missing());
    };
    core_runs::read_run(ctx, task_id, &run_id)?.ok_or_else(missing)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn truncation_keeps_the_limit_including_the_mark() {
        let short = "a".repeat(RESULT_MAX_CHARS);
        assert_eq!(truncate(&short), short);
        let long = "字".repeat(RESULT_MAX_CHARS + 5);
        let cut = truncate(&long);
        assert_eq!(cut.chars().count(), RESULT_MAX_CHARS);
        assert!(cut.ends_with(TRUNCATION_MARK));
    }

    #[test]
    fn empty_optional_text_stays_as_is() {
        assert_eq!(optional_text(None), Value::Null);
        assert_eq!(optional_text(Some("")), Value::from(""));
    }
}
