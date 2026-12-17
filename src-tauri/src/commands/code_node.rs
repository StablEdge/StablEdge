//! `code_node_run`：工作流代码节点（Python 与 JavaScript）的宿主执行入口（Q315 方案 A；
//! JavaScript 见 Q-265 甲，随包 node 执行）。薄命令，执行在 [`crate::security::code_run`]，
//! 语言白名单 [`code_run::LANGUAGES_CODE_NODE`]。
//!
//! 前端用户自己点运行，属本人来源，不受外部任务执行封顶约束（[`crate::issues::exec_cap::ExecOrigin::User`]）；
//! Agent 侧的代码执行走 `/secure/code/run`，在那里判封顶。

use crate::commands::error::{CommandResult, SerializableError};
use crate::security::code_run;

#[tauri::command]
#[specta::specta]
pub async fn code_node_run(
    language: String,
    code: String,
    input: Option<serde_json::Value>,
) -> CommandResult<serde_json::Value> {
    let input = input.unwrap_or(serde_json::Value::Null);
    code_run::run(&language, &code, input, code_run::LANGUAGES_CODE_NODE)
        .await
        .map_err(|error| SerializableError::new(error.code, error.message))
}
