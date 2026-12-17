//! `workspace_replace_preview` / `workspace_replace_apply` 领域实现。
//!
//! - [`token`]：短期、不可伪造的预览 token 存储（内容 hash / mtime 快照）；
//! - [`engine`]：受限正则替换引擎（命中数上限、字面量替换不展开 `$` 分组）；
//! - [`diff`]：预览 diff 行生成；
//! - [`preview`] / [`apply`]：两阶段编排（预览只读，apply 重新校验后写入）。

pub mod apply;
pub mod diff;
pub mod engine;
pub mod preview;
pub mod token;

pub use apply::apply as run_apply;
pub use preview::preview as run_preview;
