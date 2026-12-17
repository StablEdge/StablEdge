//! `git_ops` 域：git **写**操作（init + 首提），与只读 [`crate::git_status`]
//! 分离（§二 B1 / §五 R4）。
//!
//! 分层：
//! - [`constants`] / [`codes`]：字面量与错误码单一来源；
//! - [`exec`]：在共享中性运行器之上叠加写链语义（错误码映射、锁重试）；
//! - [`repo`]：`ensure_repo`（用户点「启用版本管理」时 init + 首提建立 HEAD；身份用用户
//!   已有的，没有时返回 `GIT_OPS_IDENTITY_MISSING` 交给 §4.6 引导，不写占位身份）；
//! - [`workflow`]：状态栏分支与同步入口（列分支 / 切换 / 恢复暂存 / fetch / pull），
//!   底层为 [`branch`] / [`switch`] / [`stash`] / [`sync`]，非交互环境与失败分类在
//!   [`auth_env`]，同仓库互斥在 [`repo_lock`]；
//! - [`activity`]：运行占用判断与二次确认门禁；[`branch_worktree`]：分支工作树（多分支并行）；
//! - [`actions`]：提交 / 推送 / 合并 / 远端配置入口（P2 / P3），底层为 [`commit`]（路径规划
//!   `commit_paths`、失败分类 `hook_output`、钩子 PATH `hook_env`）、[`identity`]、[`push`]
//!   （逐地址结果 [`push_report`]）、[`push_urls`]、[`merge`]、[`assist`]、AI 起草材料 [`suggest`]；进行中状态守卫在 `op_state`。
//!
//! 路径安全复用 [`crate::git_status::security::resolve_allowed_path`]（同一越权
//! 语义，不重复定义）：写操作根必须落在宿主下发的允许边界内（SEC1）；`git init`
//! 通过把根本身纳入允许边界来放行"在允许根下创建 `.git`"。
//!
//! 整层不依赖 tauri，图形版与纯终端宿主（`stabledge-host`，经终端桥 `git.*`）都编、行为一致
//! （方案 C 支10a）；入口在 `commands::git_core` / `commands::git_parallel_core`。

pub mod actions;
pub mod activity;
pub mod activity_registry;
pub mod assist;
mod auth_env;
pub mod branch;
pub mod branch_worktree;
pub mod codes;
pub mod commit;
mod commit_constants;
mod commit_paths;
mod constants;
mod exec;
mod hook_env;
mod hook_output;
pub mod identity;
pub mod merge;
mod op_state;
pub mod push;
mod push_constants;
pub mod push_report;
mod push_url_validate;
pub mod push_urls;
mod repo;
mod repo_lock;
pub mod stash;
pub mod suggest;
mod suggest_constants;
mod suggest_style;
pub mod switch;
pub mod sync;
mod sync_constants;
#[cfg(test)]
mod test_support;
pub mod workflow;

pub use push_constants::{
    REASON_COMMIT, REASON_FETCH, REASON_IDENTITY, REASON_INIT, REASON_MERGE, REASON_PULL,
    REASON_PUSH, REASON_REMOTE, REASON_RESOLVE, REASON_STASH, REASON_SWITCH, REASON_WORKTREE,
};
pub use repo::{ensure_repo, EnsureRepoResponse, GitIdentityInput, GitIdentityScope};

// 写链各入口共用的根解析（定义在 `repo`），子模块经 `super::resolve_git_root` 使用。
use repo::resolve_git_root;

#[cfg(test)]
#[path = "mod_tests.rs"]
mod tests;
