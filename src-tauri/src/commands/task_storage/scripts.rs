//! `task_script_*` 命令：script 节点源码文件的读写（图形版薄包装，主体在 [`super::core`]）。
//!
//! 源码不内嵌在 `definition.json`（设计 §5.1：脚本源落
//! `{task_id}/scripts/{node_id}.{py,js}`），由本模块单独持久化：
//!
//! - [`task_script_save`]：写（覆盖）脚本源文件，返回规范文件名
//!   （`ScriptNodeConfig.script_file` 应存该返回值，禁止前端自拼）；
//! - [`task_script_get`]：读脚本源（不存在 → 空串，编辑器新建场景）。
//!
//! 文件名由 `fs_layout::script_file_name` 单点生成（node_id 过 `validate_segment`），杜绝路径注入；
//! 写路径持 `AppState::task_index_lock` 与定义写序列化。

use crate::commands::error::CommandResult;
use crate::state::AccountScopeToken;

use super::core::{self, host_ctx};
use super::types::ScriptRuntime;

#[tauri::command]
#[specta::specta]
pub async fn task_script_save(
    task_id: String,
    node_id: String,
    runtime: ScriptRuntime,
    content: String,
    scope_token: AccountScopeToken,
) -> CommandResult<String> {
    core::save_script(
        host_ctx()?,
        &task_id,
        &node_id,
        runtime,
        &content,
        &scope_token,
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub fn task_script_get(task_id: String, file_name: String) -> CommandResult<String> {
    core::read_script(host_ctx()?, &task_id, &file_name)
}
