//! 主对话问题表（P3a）：用户在主对话里「记一个」问题，回答后宿主把回答回传到来源对话。
//!
//! 分层：
//! * `crate::storage::db::thread_question`：`thread_question` 表（v62）的行读写，不含业务判断；
//! * [`rules`]：正文、选项、回答、作废原因的校验与中和；
//! * [`service`]：记录 / 列出 / 回答 / 作废 / 认领 / 结算的规则，对话删除的级联与事件广播；
//! * [`pending`]：跨主对话的待答汇总（只读，Q175 待办页「等你回答」）；
//! * [`types`]：命令返回值、事件 payload、送达引用、业务错误；
//! * [`codes`]：`QUESTION_*` 错误码（`docs/error-codes.md` §15）。
//!
//! * [`scope`]：Agent 提问的适用条件 `question_scope` 与归属（唯一判定 `is_linked`：只认主从关联）；
//! * [`agent`]：Agent 提问 / 列出本组 / 关闭自己的问题（限流、身份、组范围）；
//! * [`routes`]：Security Gateway 路由 `/secure/question/*`（接线只在这里）；
//! * [`mirror`] / [`mirror_apply`]：对话卡片只读镜像的路由、后台写入器与库操作
//!   （`docs/mode/待决面板全卡片入表方案.md`）。
//!
//! 命令入口在 `commands/thread_question.rs`；事件 `thread_question_changed` /
//! `thread_question_inbox_changed`（`docs/events.md` §2.35、§2.36）。

pub mod agent;
pub mod codes;
pub mod constants;
pub mod mirror;
pub mod mirror_apply;
pub mod pending;
pub mod routes;
pub mod rules;
pub mod scope;
pub mod service;
pub mod types;
