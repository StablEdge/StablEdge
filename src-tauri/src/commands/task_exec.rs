//! `task_node_exec_script`：任务图 script 节点的图形版执行入口（薄 command，
//! 设计 `docs/task/自动化任务中心设计.md` §8）。这里只按 `definition.json` + 节点 id 找到配置；
//! 执行本体在 [`super::task_exec_core`]，与宿主任务引擎的 script 节点共用。

use crate::commands::error::CommandResult;
use crate::commands::task_storage;
use crate::state::AppState;
use tauri::State;

use super::task_exec_core::{task_exec_err, TaskNodeExecResult};

#[tauri::command]
#[specta::specta]
pub async fn task_node_exec_script(
    state: State<'_, AppState>,
    task_id: String,
    run_id: String,
    node_id: String,
) -> CommandResult<TaskNodeExecResult> {
    let task_dir = task_storage::layout::task_dir(&state, &task_id)?;
    let definition_path = task_dir.join(task_storage::layout::fs_layout::TASK_DEFINITION);
    let definition: task_storage::TaskDefinition =
        task_storage::io::read_json_file(&definition_path)
            .map_err(|e| task_exec_err("task_node_exec_script.read_definition", e))?
            .ok_or_else(|| {
                task_exec_err(
                    "task_node_exec_script.not_found",
                    format!("任务不存在: {}", task_id),
                )
            })?;

    let config = definition
        .graph
        .nodes
        .iter()
        .find_map(|n| match n {
            task_storage::TaskNode::Script { id, config } if *id == node_id => Some(config),
            _ => None,
        })
        .ok_or_else(|| {
            task_exec_err(
                "task_node_exec_script.node",
                format!("script 节点不存在: {}", node_id),
            )
        })?;
    super::task_exec_core::exec_script(&state, &task_id, &run_id, &node_id, config).await
}
