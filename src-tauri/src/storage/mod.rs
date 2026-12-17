//! 宿主侧持久化（SQLite + 重置编排）。

pub mod data_root;
pub mod db;
pub mod domains;
// 唯一调用点只在 debug 编译（见 commands/workspace.rs 的 preset_e2e_projects_home），release 下整个模块无人使用。
#[cfg(debug_assertions)]
pub mod e2e_projects_home;
pub mod format_version;
pub mod json_store;
pub mod launch_integrity;
pub mod legacy_debug_log;
pub mod legacy_once;
pub mod paths_ext;
pub mod projects_home;
pub mod reset;
pub mod window_threads;
pub mod window_workspaces;
pub mod workspace_composite;
pub mod workspace_convert;
mod workspace_delete_plan;
pub mod workspace_marker;
pub mod workspace_ops;
pub mod workspace_reconcile;
pub mod workspace_runtime;
mod workspace_thread_purge;
