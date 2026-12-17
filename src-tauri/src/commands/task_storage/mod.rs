//! 自动化任务中心持久化命令（P3-任务中心 P1）。
//!
//! 薄入口：只做子模块声明 + 类型 re-export，不写业务（落地标准 R4）。
//! 设计真源：`docs/task/自动化任务中心设计.md` §5 / §6.1。
//!
//! 子域：
//!
//! - [`types`]：`TaskDefinition` / 节点 discriminated union /
//!   索引类型；[`run_types`] 提供运行记录与状态枚举（typed wire shape）。
//! - [`codes`]：错误码常量（`TASK_STORAGE_OP_FAILED` /
//!   `TASK_GRAPH_INVALID`）+ 域级错误构造器。
//! - [`layout`]：`tasks/` 磁盘布局协议、`MAX_RUNS` 裁剪阈值、目录构造、
//!   入参 segment 校验。
//! - [`io`]：JSON 基元（委托 [`crate::storage::json_store`]）+ 单对象
//!   reader。
//! - [`validate`]：图结构校验 + 无人值守校验（§4.6 单一实现点）。
//! - [`definitions`]：`task_list` / `task_get` / `task_save` /
//!   `task_delete`；[`list_item`] 是 `task_list` 的返回行（附下一次定时触发）。
//! - [`runs`]：`task_run_list` / `task_run_get` / `task_run_save`。
//! - [`core`] / [`core_runs`]：两种构建共用的存储 core（经 `HostContext` 取 `AppState`、发事件），
//!   图形版命令是它的薄包装，任务引擎与调度直接调。
//!
//! 持久化形状：`tasks/index.json`（任务索引）、`{task_id}/definition.json`、
//! `{task_id}/runs/runs_index.json` + `{run_id}.json`；原子写 / quarantine /
//! 索引写入由 `task_index_lock` 串行化。

pub(crate) mod codes;
pub(crate) mod core;
pub(crate) mod core_runs;
pub(crate) mod definitions;
pub(crate) mod index_tolerant;
pub(crate) mod io;
pub(crate) mod layout;
pub(crate) mod list_item;
pub(crate) mod node_types;
pub(crate) mod run_types;
pub(crate) mod runs;
#[cfg(feature = "gui")]
pub(crate) mod scripts;
pub(crate) mod types;
pub(crate) mod validate;
mod var_refs;

#[cfg(test)]
mod core_state_tests;
#[cfg(test)]
mod templates_validate_tests;
#[cfg(test)]
mod validate_tests;

#[allow(unused_imports)]
pub use types::{
    TaskDefinition, TaskGraph, TaskIndexEntry, TaskNode, TaskRunIndexEntry, TaskRunRecord,
    TASK_SCHEMA_VERSION,
};
