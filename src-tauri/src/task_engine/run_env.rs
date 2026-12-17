//! 一次运行共享的环境 [`RunEnv`]（从 `executor.rs` 拆出）：取消令牌、轨迹、节点回调、额度请求 id。

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard};

use super::active::CancelToken;
use super::registry::Outputs;
use super::text::RunText;
use super::trace::{StepDetail, Trace};
use crate::commands::task_storage::types::{TaskNodeRun, TaskRunStatus};

/// 每次节点状态变化的回调（终端桥推节点进度用）。
pub(crate) type NodeHook = Box<dyn Fn(&TaskNodeRun) + Send + Sync>;

/// 一次运行共享的东西：取消令牌、轨迹、节点回调，以及这次运行是哪个任务的哪一次。
pub(crate) struct RunEnv {
    pub cancel: Arc<CancelToken>,
    /// 任务 id 与 run_id（人工审核登记待审项用；纯执行的单测里可以是空串）。
    pub task_id: String,
    pub run_id: String,
    trace: Mutex<Trace>,
    on_node: Option<NodeHook>,
    /// 节点 id → 额度请求 id（llm 节点用，见 [`RunEnv::quota_request_id`]）。
    quota_ids: Mutex<HashMap<String, String>>,
}

impl RunEnv {
    pub fn new(cancel: Arc<CancelToken>, on_node: Option<NodeHook>) -> Self {
        Self {
            cancel,
            task_id: String::new(),
            run_id: String::new(),
            trace: Mutex::new(Trace::default()),
            on_node,
            quota_ids: Mutex::new(HashMap::new()),
        }
    }

    /// 带上任务 id 与 run_id。
    pub fn with_ids(mut self, task_id: &str, run_id: &str) -> Self {
        self.task_id = task_id.to_string();
        self.run_id = run_id.to_string();
        self
    }

    fn trace(&self) -> MutexGuard<'_, Trace> {
        self.trace.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn log(&self, node_id: &str, level: &'static str, text: &RunText) {
        self.trace().log(node_id, level, text.render());
    }

    /// 给还在跑的节点补记录细节（退出码、输出、线程、产物、agent 摘要）。
    pub fn attach(&self, node_id: &str, detail: StepDetail) {
        let step = self.trace().attach(node_id, detail);
        if let Some(step) = step {
            self.notify(&step);
        }
    }

    /// 节点的额度请求 id（UUID）：同一节点的重试沿用同一个（DAB 按它把重试算作同一次用户意图）。
    pub fn quota_request_id(&self, node_id: &str) -> String {
        let mut ids = self.quota_ids.lock().unwrap_or_else(|e| e.into_inner());
        ids.entry(node_id.to_string())
            .or_insert_with(|| uuid::Uuid::new_v4().to_string())
            .clone()
    }

    fn notify(&self, step: &TaskNodeRun) {
        if let Some(hook) = &self.on_node {
            hook(step);
        }
    }

    pub(super) fn start(&self, node_id: &str, node_type: &str) {
        let step = self.trace().start(node_id, node_type);
        self.notify(&step);
    }

    pub(super) fn settle(
        &self,
        node_id: &str,
        node_type: &str,
        status: TaskRunStatus,
        summary: Option<String>,
        outputs: Option<&Outputs>,
    ) {
        let step = self
            .trace()
            .settle(node_id, node_type, status, summary, outputs);
        self.notify(&step);
    }

    /// 运行结束：收尾轨迹并交出。
    pub fn into_trace(self) -> Trace {
        self.trace.into_inner().unwrap_or_else(|e| e.into_inner())
    }
}
