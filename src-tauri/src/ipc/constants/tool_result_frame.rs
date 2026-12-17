//! sidecar `tool_result` SSE 帧（及子代理 `worker_tool_result`）上结构化附带字段的字段名。
//!
//! 真源在这里，经 `codegen_ipc` 生成 `TOOL_RESULT_FRAME.*`（TS）与 `TOOL_RESULT_FRAME_*`（Python），
//! sidecar 写帧、前端读帧共用这一份。结构化结束原因的字段名属于 ShellOutcome 一组，
//! 见 `shell_outcome::line::FRAME_FIELD`。

/// 是否真正执行。只有没真正执行的结果（网关 / 门禁 / 无人值守拦截、用户拒绝等）带它，
/// 值恒为 `false`；执行过的结果不带，帧与以前逐字节一致。前端据此把卡片显示为「未执行」。
pub const EXECUTED_FIELD: &str = "executed";

pub const ALL: &[(&str, &str)] = &[("EXECUTED_FIELD", EXECUTED_FIELD)];
