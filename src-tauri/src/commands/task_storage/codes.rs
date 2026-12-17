//! task 域错误码常量 + 域级错误构造器（落地标准 E1）。
//!
//! 与 `src/platform/errorCodes.ts` 同名常量一一对齐；`message` 前缀形如
//! `"<op>.<step>: <e>"`，便于日志定位失败环节。

use crate::commands::error::SerializableError;

/// 所有 `task_*` 定义 / 运行记录命令的统一 operational 失败 code。
pub const TASK_STORAGE_OP_FAILED: &str = "TASK_STORAGE_OP_FAILED";
/// 无人值守图校验失败（保存启用定时任务时图不满足 §4.6 约束）。
pub const TASK_GRAPH_INVALID: &str = "TASK_GRAPH_INVALID";
/// 宿主上下文已注册、`AppState` 还没 manage（启动失败页、存储升级中）时的 `op.step` 与说明。
const STATE_NOT_READY_STEP: &str = "host.state";
const STATE_NOT_READY: &str = "host state is not ready";

pub(super) fn task_storage_err(op_step: &str, e: impl std::fmt::Display) -> SerializableError {
    SerializableError::new(TASK_STORAGE_OP_FAILED, format!("{}: {}", op_step, e))
}

/// `AppState` 未就绪：回 operational 错误，不 panic（sync 命令在主线程跑，panic 会让进程 abort）。
pub(super) fn state_not_ready() -> SerializableError {
    task_storage_err(STATE_NOT_READY_STEP, STATE_NOT_READY)
}

pub(super) fn task_graph_invalid(reason: impl std::fmt::Display) -> SerializableError {
    SerializableError::new(TASK_GRAPH_INVALID, reason.to_string())
}
