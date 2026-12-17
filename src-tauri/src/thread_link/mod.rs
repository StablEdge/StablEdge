//! 主从对话归属（P1）：用户把一条对话挂到另一条对话下面，左栏按组展示。
//!
//! 分层：
//! * `crate::storage::db::thread_link`：`thread_link` 表（v61）的行读写，不含业务判断；
//! * [`service`]：建立 / 改挂 / 解除 / 升主 / 排序的规则与列表组装，对话删除和改归属项目的级联；
//! * [`turn_context`]：每轮随请求下发的主从关系（head `co_conversations` / `lead_conversation`）；
//! * [`types`]：命令返回值、事件 payload、业务错误；
//! * [`codes`]：`THREAD_LINK_*` 错误码（`docs/error-codes.md` §15）。
//!
//! 命令入口在 `commands/thread_link.rs`，变化广播 `thread_link_changed`（`docs/events.md` §2.33）。

pub mod codes;
pub mod constants;
pub mod service;
pub mod turn_context;
pub mod types;
