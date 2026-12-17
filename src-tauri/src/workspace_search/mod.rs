//! 工作区搜索 / 替换领域引擎（P-workspace-search）。
//!
//! 分层（每个运行时文件 ≤ 350 行，强制性要求 §三）：
//! - [`constants`] / [`codes`] / [`types`]：零魔法值常量、`WORKSPACE_SEARCH_*` /
//!   `WORKSPACE_REPLACE_*` 错误码、wire DTO；
//! - [`resolve`]：从激活工作区解析检索根 + `FileSecurityGuard` 校验（前端不能
//!   传任意路径）；
//! - [`registry`]：检索取消/并发注册表（同工作区新检索取消旧检索）；
//! - [`rg_process`]：ripgrep 子进程执行的共享基础设施——一次性捕获（给
//!   Security Gateway `/secure/search` 复用）与流式执行（给本域引擎用，支持
//!   中途取消 + 超时截断）；
//! - [`rg_args`]：结构化检索的 rg 参数构建单一来源；
//! - [`json_parse`]：`rg --json` 输出解析；
//! - [`name_match`]：文件名 / 纯文本匹配器（filename 模式 + SFTP 兜底用）；
//! - [`accumulate`]：按文件聚合命中 + 上限判定的共享累加器；
//! - [`engine_local`] / [`engine_remote`] / [`sftp_walk`]：本地 rg、远端 rg、
//!   远端 SFTP 兜底三条执行路径；
//! - [`search`]：`workspace_search_start` / `_cancel` 领域编排；
//! - [`replace`]：workspace_replace_preview / _apply 领域编排（预览 token、
//!   受限正则替换、本地原子重命名 / SSH 能力边界）。
//!
//! 命令层（`commands::workspace_search`）只做参数解包 + 错误映射，业务规则
//! 全部收口在本模块，Security Gateway 与 Tauri 命令共享同一套引擎实现
//! （需求 §1：不允许 arg 规则两处各写一份）。
//!
//! 纯终端宿主（不带 `gui`）只用 Security Gateway 那一侧：`rg_process` 的一次性捕获、
//! `sftp_walk` 及其依赖；工作区搜索 / 替换命令的编排与本地 / 远端 rg 引擎只在 `gui` 下编。

pub mod accumulate;
pub mod codes;
pub mod constants;
pub mod engine_local;
#[cfg(feature = "gui")]
pub mod engine_remote;
pub mod json_parse;
pub mod name_match;
#[cfg(feature = "gui")]
pub mod registry;
#[cfg(feature = "gui")]
pub mod replace;
#[cfg(feature = "gui")]
pub mod resolve;
#[cfg(feature = "gui")]
pub mod rg_args;
pub mod rg_process;
#[cfg(feature = "gui")]
pub mod search;
pub mod sftp_walk;
pub mod types;
