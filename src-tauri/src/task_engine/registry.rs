//! 节点执行器注册表：节点类型 → 执行函数。
//!
//! - [`super::nodes::NATIVE`]：宿主原生实现的节点（1a）。
//! - [`HOOKS`]：留给 1b 的挂接点。每种节点一个槽位，1b 接上时把 `None` 换成自己的执行函数即可，
//!   预检（[`super::preflight`]）与执行循环不用改。槽位为 `None` 的节点在预检阶段报
//!   `TASK_ENGINE_NODE_UNSUPPORTED`（调度记 `NEEDS_GUI`）。
//!
//! 执行函数拿到 [`NodeCall`]：节点、已解析的输入、本层已跑完节点的输出、起始输入，以及记日志 /
//! 跑子图 / 等取消的能力。返回该节点的输出对象；条件类节点可在输出里带 `__activePorts`。

use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;

use serde_json::{Map, Value};

use super::executor::{FlowResult, RunEnv};
use super::text::RunText;
use crate::commands::task_storage::types::{TaskGraph, TaskNode};

/// 一个节点的输出（端口名 → 值）。
pub(crate) type Outputs = Map<String, Value>;
/// 本层图里已跑完节点的输出（节点 id → 输出）。
pub(crate) type FlowOutputs = HashMap<String, Outputs>;
/// 节点执行的 future（要能跨线程，后台运行用）。
pub(crate) type NodeFuture<'a> =
    Pin<Box<dyn Future<Output = Result<Outputs, NodeError>> + Send + 'a>>;
/// 执行函数。
pub(crate) type ExecFn = for<'a> fn(NodeCall<'a>) -> NodeFuture<'a>;

/// 节点失败的三种结果。
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum NodeError {
    /// 节点自己失败：带写进记录的文案（可带节点自己的错误码）。
    Failed(RunText),
    /// 超过本次尝试的超时上限。
    Timeout { limit_ms: u64 },
    /// 运行被取消。
    Cancelled,
}

/// 一次节点调用。
pub(crate) struct NodeCall<'a> {
    pub node: &'a TaskNode,
    /// 带子图作用域的完整 id（`{容器}/{第几轮}/{节点}`），日志与记录都用它。
    pub node_id: &'a str,
    pub inputs: &'a Outputs,
    pub outputs: &'a FlowOutputs,
    pub start_inputs: &'a Outputs,
    pub env: &'a RunEnv,
}

impl<'a> NodeCall<'a> {
    /// 记一条日志（挂在本节点名下）。
    pub fn log(&self, level: &'static str, text: &RunText) {
        self.env.log(self.node_id, level, text);
    }

    /// 跑一轮子图（iteration / loop）：子节点 id 是 `{本节点}/{pass}/{子节点}`。
    pub fn run_subflow(
        &self,
        graph: &'a TaskGraph,
        pass: usize,
        start_inputs: Outputs,
    ) -> Pin<Box<dyn Future<Output = FlowResult> + Send + 'a>> {
        let sep = super::constants::SCOPE_SEPARATOR;
        let prefix = format!("{}{sep}{pass}{sep}", self.node_id);
        super::executor::run_flow(self.env, graph, prefix, start_inputs)
    }

    /// 给本节点补记录细节（见 [`super::trace::StepDetail`]）。
    pub fn attach(&self, detail: super::trace::StepDetail) {
        self.env.attach(self.node_id, detail);
    }

    /// 运行是否已被取消。
    pub fn cancelled(&self) -> bool {
        self.env.cancel.is_cancelled()
    }
}

/// 1b 挂接点：节点类型 → 执行函数（`None` = 还没接上）。
const HOOKS: &[(&str, Option<ExecFn>)] = &[
    ("code", Some(super::nodes::code::run)),
    ("script", Some(super::nodes::script::run)),
    ("http_request", Some(super::nodes::http::run)),
    ("remote", Some(super::nodes::remote::run)),
    ("notify", Some(super::nodes::notify::run)),
    ("agent", Some(super::nodes::agent::run)),
    ("llm", Some(super::nodes::llm::run)),
];

/// 查执行函数：先查原生，再查挂接点。
pub(crate) fn executor_for(node_type: &str) -> Option<ExecFn> {
    super::nodes::NATIVE
        .iter()
        .find(|(name, _)| *name == node_type)
        .map(|(_, exec)| *exec)
        .or_else(|| {
            HOOKS
                .iter()
                .find(|(name, _)| *name == node_type)
                .and_then(|(_, exec)| *exec)
        })
}
