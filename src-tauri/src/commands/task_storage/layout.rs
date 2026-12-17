//! task 域**磁盘布局协议** + 裁剪阈值 + 入参 segment 校验。
//!
//! 目录布局（设计真源 `docs/task/自动化任务中心设计.md` §5.1）：
//!
//! ```text
//! {user_root}/tasks/
//! ├── index.json                        # 任务索引
//! └── {task_id}/
//!     ├── definition.json               # TaskDefinition（内嵌 graph）
//!     ├── scripts/{node_id}.{py,js}     # script 节点源码（P3 落地）
//!     └── runs/
//!         ├── runs_index.json           # 运行索引（MAX_RUNS 截尾）
//!         └── {run_id}.json             # TaskRunRecord（含节点级记录）
//! ```
//!
//! 一级段名 `tasks` 由 [`crate::state::paths::TASKS`] 登记（跨模块共享）；
//! 本模块只管 task 容器**内部**的布局，除本模块外，本域任何位置都不得
//! 出现与磁盘布局相关的字符串字面量（落地标准 §2.5）。

use crate::commands::error::{CommandResult, SerializableError};
use crate::state::AppState;
use std::path::{Component, Path, PathBuf};

/// task 域磁盘布局协议的唯一定义点。
pub(crate) mod fs_layout {
    use crate::commands::task_storage::types::ScriptRuntime;

    // —— task_dir 下的子目录段 ——
    /// script 节点源码目录段。
    pub const SCRIPTS: &str = "scripts";
    /// 运行记录目录段。
    pub const RUNS: &str = "runs";

    // —— 索引 / 实体文件名 ——
    /// tasks_root 下的任务索引文件名。
    pub const TASK_INDEX: &str = "index.json";
    /// `task_dir/` 下的任务定义文件名。
    pub const TASK_DEFINITION: &str = "definition.json";
    /// `task_dir/runs/` 下的运行索引文件名。
    pub const RUNS_INDEX: &str = "runs_index.json";

    /// script 节点源码扩展名（runtime → ext 的单点映射）。
    pub const SCRIPT_EXT_PYTHON: &str = "py";
    pub const SCRIPT_EXT_NODE: &str = "js";

    /// 构造 run 记录文件名：`{run_id}.json`。
    pub fn run_record_file_name(run_id: &str) -> String {
        format!("{}.json", run_id)
    }

    /// 构造 script 节点源码文件名：`{node_id}.{py|js}`（设计 §5.1，
    /// `ScriptNodeConfig.script_file` 的唯一生成点）。
    pub fn script_file_name(node_id: &str, runtime: ScriptRuntime) -> String {
        let ext = match runtime {
            ScriptRuntime::Python => SCRIPT_EXT_PYTHON,
            ScriptRuntime::Node => SCRIPT_EXT_NODE,
        };
        format!("{}.{}", node_id, ext)
    }
}

/// 索引裁剪阈值的唯一定义点（终端桥 `task.runs` 的条数上限也用它）。
pub(crate) mod limits {
    /// 每个任务保留的运行记录数上限，超过时按时间倒序砍掉尾部。
    pub const MAX_RUNS: usize = 100;
}

/// `{user_root}/tasks/{task_id}` 目录构造（统一走 [`validate_segment`]）。
pub(crate) fn task_dir(state: &AppState, task_id: &str) -> CommandResult<PathBuf> {
    validate_segment("task_id", task_id)?;
    Ok(state.tasks_dir().join(task_id))
}

/// `{user_root}/tasks/{task_id}/runs` 目录构造。
pub(crate) fn runs_dir(state: &AppState, task_id: &str) -> CommandResult<PathBuf> {
    Ok(task_dir(state, task_id)?.join(fs_layout::RUNS))
}

/// `{user_root}/tasks/{task_id}/scripts` 目录构造。
pub(crate) fn scripts_dir(state: &AppState, task_id: &str) -> CommandResult<PathBuf> {
    Ok(task_dir(state, task_id)?.join(fs_layout::SCRIPTS))
}

/// 把 `task_id` / `run_id` / 脚本文件名限制为单段相对名，杜绝 `..` /
/// 绝对路径 / 多段（既防注入也防越界）。
pub(crate) fn validate_segment(field: &str, value: &str) -> CommandResult<()> {
    let mut comps = Path::new(value).components();
    match (comps.next(), comps.next()) {
        (Some(Component::Normal(_)), None) if value != "." && value != ".." => Ok(()),
        _ => Err(SerializableError::validation(format!(
            "{} 含非法路径片段: {}",
            field, value
        ))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// task 域布局常量锁值：持久化协议不允许被无意改动；修改时应同步登记迁移方案。
    #[test]
    fn task_fs_layout_lock_values() {
        assert_eq!(fs_layout::SCRIPTS, "scripts");
        assert_eq!(fs_layout::RUNS, "runs");
        assert_eq!(fs_layout::TASK_INDEX, "index.json");
        assert_eq!(fs_layout::TASK_DEFINITION, "definition.json");
        assert_eq!(fs_layout::RUNS_INDEX, "runs_index.json");
        assert_eq!(fs_layout::run_record_file_name("run-1"), "run-1.json");
        assert_eq!(
            fs_layout::script_file_name(
                "node-1",
                crate::commands::task_storage::types::ScriptRuntime::Python
            ),
            "node-1.py"
        );
        assert_eq!(
            fs_layout::script_file_name(
                "node-1",
                crate::commands::task_storage::types::ScriptRuntime::Node
            ),
            "node-1.js"
        );
        assert_eq!(limits::MAX_RUNS, 100);
    }

    #[test]
    fn validate_segment_rejects_traversal() {
        assert!(validate_segment("task_id", "task-abc").is_ok());
        assert!(validate_segment("task_id", "..").is_err());
        assert!(validate_segment("task_id", "a/b").is_err());
        assert!(validate_segment("task_id", "/abs").is_err());
        assert!(validate_segment("task_id", "").is_err());
        assert!(validate_segment("task_id", ".").is_err());
    }
}
