//! 运行轨迹：按执行顺序的节点记录 + 日志流（移植 `runTrace.ts` + `runTraceFormat.ts`）。
//!
//! `seq` 在节点第一次进入 running（或直接判定跳过 / 未执行）时分配，就是真实执行顺序。落盘形状与
//! 图形版记录相同：节点输出预览截到 8KB，整次日志 JSON 截到 64KB，最多留 2000 条日志。

use std::collections::{HashMap, VecDeque};
use std::time::Instant;

use chrono::{SecondsFormat, Utc};
use serde::Serialize;

use super::constants::{
    NODE_OUTPUTS_PREVIEW_MAX_CHARS, RUN_LOGS_MAX_CHARS, RUN_TRACE_MAX_LOGS, TRUNCATION_MARK,
};
use super::registry::Outputs;
use crate::commands::task_storage::types::{TaskNodeRun, TaskRunArtifact, TaskRunStatus};

/// 一条日志（同 `ExecutionLogEntry`：`{timestamp, level, nodeId, message}`，时间是毫秒）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LogEntry {
    pub timestamp: i64,
    pub level: &'static str,
    pub node_id: String,
    pub message: String,
}

/// 图形版记录的时间格式（`Date.toISOString()`：毫秒 + `Z`）。
pub(crate) fn iso_now() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

/// 超长截断并打 `…`（按字符计，同 `clipPersistedText`）。
pub(crate) fn clip(text: String, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        return text;
    }
    let mut clipped: String = text.chars().take(max_chars.saturating_sub(1)).collect();
    clipped.push(TRUNCATION_MARK);
    clipped
}

/// 节点输出预览：空输出不写，其余 2 空格缩进的 JSON。
fn outputs_preview(outputs: &Outputs) -> Option<String> {
    if outputs.is_empty() {
        return None;
    }
    let text = serde_json::to_string_pretty(outputs).ok()?;
    Some(clip(text, NODE_OUTPUTS_PREVIEW_MAX_CHARS))
}

/// 执行节点自己写进记录的细节（同图形版 `recordNodeExecResult` / agent 节点的线程与产物）。
/// 只覆盖给了值的字段；重试时后一次覆盖前一次。
#[derive(Default)]
pub(crate) struct StepDetail {
    pub exit_code: Option<i32>,
    pub stdout: Option<String>,
    pub stderr: Option<String>,
    pub truncated: Option<bool>,
    pub thread_ref: Option<String>,
    pub artifacts: Vec<TaskRunArtifact>,
    /// agent 摘要：写进节点 summary（节点失败时被失败原因覆盖），并记作整次运行的兜底 summary。
    pub agent_summary: Option<String>,
}

#[derive(Default)]
pub(crate) struct Trace {
    steps: Vec<TaskNodeRun>,
    /// 未收尾步骤：完整节点 id → (下标, 开始时刻)。
    open: HashMap<String, (usize, Instant)>,
    logs: VecDeque<LogEntry>,
    /// 最后一个 agent 节点的摘要（同 `runTask.ts`：没有失败时整次 summary 取它）。
    last_agent_summary: Option<String>,
}

impl Trace {
    fn next_seq(&self) -> Option<u32> {
        u32::try_from(self.steps.len() + 1).ok()
    }

    /// 节点开始执行；返回新步骤。
    pub fn start(&mut self, node_id: &str, node_type: &str) -> TaskNodeRun {
        let step = TaskNodeRun {
            node_id: node_id.to_string(),
            node_type: node_type.to_string(),
            status: TaskRunStatus::Running,
            started_at: iso_now(),
            finished_at: None,
            thread_ref: None,
            summary: String::new(),
            artifacts: Vec::new(),
            exit_code: None,
            stdout: None,
            stderr: None,
            truncated: None,
            seq: self.next_seq(),
            duration_ms: None,
            outputs_preview: None,
        };
        self.open
            .insert(node_id.to_string(), (self.steps.len(), Instant::now()));
        self.steps.push(step.clone());
        step
    }

    /// 节点到终态。没有 running 前置（直接跳过 / 未执行）时补一条已收尾步骤。返回该步骤。
    pub fn settle(
        &mut self,
        node_id: &str,
        node_type: &str,
        status: TaskRunStatus,
        summary: Option<String>,
        outputs: Option<&Outputs>,
    ) -> TaskNodeRun {
        let (index, duration_ms) = match self.open.remove(node_id) {
            Some((index, started)) => (
                index,
                u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX),
            ),
            None => {
                self.start(node_id, node_type);
                self.open.remove(node_id);
                (self.steps.len() - 1, 0)
            }
        };
        let step = &mut self.steps[index];
        step.status = status;
        step.finished_at = Some(iso_now());
        step.duration_ms = Some(duration_ms);
        if let Some(summary) = summary {
            step.summary = summary;
        }
        if let Some(outputs) = outputs {
            step.outputs_preview = outputs_preview(outputs);
        }
        step.clone()
    }

    /// 收尾仍停在 running 的步骤（例如被中止的子图节点）；已有 summary 的不覆盖。
    pub fn finalize(&mut self, status: TaskRunStatus, summary: Option<&str>) {
        let open: Vec<(String, usize)> = self
            .open
            .iter()
            .map(|(id, (index, _))| (id.clone(), *index))
            .collect();
        for (node_id, index) in open {
            let node_type = self.steps[index].node_type.clone();
            let text = summary
                .filter(|_| self.steps[index].summary.is_empty())
                .map(str::to_string);
            self.settle(&node_id, &node_type, status, text, None);
        }
    }

    /// 给还在跑的步骤补细节；步骤不在（已收尾或没开始）时忽略。返回更新后的步骤。
    pub fn attach(&mut self, node_id: &str, detail: StepDetail) -> Option<TaskNodeRun> {
        let &(index, _) = self.open.get(node_id)?;
        let step = &mut self.steps[index];
        if detail.exit_code.is_some() {
            step.exit_code = detail.exit_code;
        }
        if detail.stdout.is_some() {
            step.stdout = detail.stdout;
        }
        if detail.stderr.is_some() {
            step.stderr = detail.stderr;
        }
        if detail.truncated.is_some() {
            step.truncated = detail.truncated;
        }
        if detail.thread_ref.is_some() {
            step.thread_ref = detail.thread_ref;
        }
        if !detail.artifacts.is_empty() {
            step.artifacts = detail.artifacts;
        }
        if let Some(summary) = detail.agent_summary {
            step.summary = summary.clone();
            self.last_agent_summary = Some(summary);
        }
        Some(step.clone())
    }

    /// 最后一个 agent 节点的摘要。
    pub fn last_agent_summary(&self) -> Option<&str> {
        self.last_agent_summary.as_deref()
    }

    pub fn log(&mut self, node_id: &str, level: &'static str, message: String) {
        if self.logs.len() >= RUN_TRACE_MAX_LOGS {
            self.logs.pop_front();
        }
        self.logs.push_back(LogEntry {
            timestamp: Utc::now().timestamp_millis(),
            level,
            node_id: node_id.to_string(),
            message,
        });
    }

    pub fn steps(&self) -> &[TaskNodeRun] {
        &self.steps
    }

    /// 整次日志 JSON（没有日志时不写）。
    pub fn logs_json(&self) -> Option<String> {
        if self.logs.is_empty() {
            return None;
        }
        let text = serde_json::to_string(&self.logs).ok()?;
        Some(clip(text, RUN_LOGS_MAX_CHARS))
    }
}

#[cfg(test)]
#[path = "trace_tests.rs"]
mod tests;
