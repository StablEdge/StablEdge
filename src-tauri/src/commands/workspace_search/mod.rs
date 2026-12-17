//! `workspace_search_*` / `workspace_replace_*` 命令（薄入口）。
//!
//! 全部业务规则收口在 `crate::workspace_search`；本模块只做参数透传与
//! `SerializableError` 映射，Security Gateway 与这里共享同一套领域引擎
//! （见 `crate::workspace_search` 模块文档）。

pub mod replace;
pub mod search;
