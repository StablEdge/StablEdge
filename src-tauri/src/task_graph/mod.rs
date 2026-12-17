//! 宿主改图：终端任务档的 `task_graph_op` 在宿主执行（对话页任务档
//! `src/features/task/chat/chatTaskGraphOps.ts` 的 Rust 版）。
//!
//! 图形版在前端改画布草稿，终端没有画布，改图、存盘、试运行都落在这里：
//! - [`applier`]：改图纯函数（节点 / 连线 / 元信息），对照用例与前端共用；
//! - [`draft`] / [`draft_types`]：会话里的 `task_draft` 段与多任务草稿簿；
//! - [`persist`]：草稿 ⇄ 任务中心（走 1a 的 `task_storage::core`）；
//! - [`run`]：试运行（走 1a 的 `task_engine::run_now`），结果按文案键翻译后回给模型；
//! - [`ops`]：一次操作的分派；[`context`]：任务档请求的 `task_builder_context`。
//!
//! 错误码见 `docs/error-codes.md` §84。

pub(crate) mod applier;
mod applier_edges;
pub(crate) mod codes;
pub(crate) mod constants;
pub(crate) mod context;
mod convert;
pub(crate) mod draft;
pub(crate) mod draft_types;
mod messages;
pub(crate) mod ops;
pub(crate) mod persist;
mod ports;
mod run;
mod run_text;
mod schema;
mod validate;
