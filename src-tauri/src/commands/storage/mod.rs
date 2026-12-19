//! 本地存储与线程持久化命令聚合（P1-1b 第 10 步 → P7-4 物理拆分）。
//!
//! 历史 `commands/storage.rs` 单文件 1300+ 行，承载两个 IPC 域 + 索引 I/O +
//! 路径校验 + 阻塞 walk/copy helper。P7-4 把它拆成专域子模块；公共路径
//! `commands::storage::<command>` / `commands::storage::<Type>` 保持不变。
//!
//! 子域：
//!
//! - [`types`]：错误码 / DTO（`UserConfigResponse` / `SaveConfigRequest` /
//!   `DirectorySizeInfo` / `StorageOverview` / `MigrateResult` / `ThreadInfo` /
//!   `ThreadInfoStored`）以及 `storage_err` / `thread_err` 错误构造。
//! - [`io`]：阻塞 FS 操作（`walk_dir_size` / `copy_dir_recursive`）与
//!   路径规整（`norm_for_prefix_check` / `is_nested_migration` /
//!   `strip_unc_prefix`）。
//! - [`index`]：旧 `conversations/index.json` 导入 helper（DB 为空时一次性读取）。
//! - [`admin`]：`storage_*`（user_config / directory_size / overview / migrate）
//!   命令实现。
//! - [`conversations`]：`thread_*` 域命令（list / create / update / delete /
//!   messages_load / messages_save / messages_backup）。
//! - [`channel_threads`]：渠道（远端控制）对话的落库门面，供 `channel` 域调用；
//!   落库前的 segment 形状与轮次合并在 [`channel_segments`]（纯函数，不碰库），
//!   轮中送达段的形状 / 回合编号 / 历史回放在 [`channel_midround`]，
//!   入站与整轮重写的按段落库（增量保存 + 撞锁重试）在 [`channel_turn_write`]。
//!
//! `thread` / `segment` / `thread_backup` 已迁入 `user.db`。旧 JSON 会话文件仅
//! 作为一次性导入来源；`conversations_index_lock` 继续串行化 thread 域写事务。

#[cfg(feature = "gui")]
pub(crate) mod admin;
/// 存储概览、数据位置与目录迁移的宿主主体（不门控，图形版 `admin` 与终端桥共用）。
pub(crate) mod admin_core;
mod channel_history;
pub(crate) mod channel_inbound_meta;
pub(crate) mod channel_midround;
mod channel_segments;
pub(crate) mod channel_thread_plugins;
pub(crate) mod channel_threads;
mod channel_turn_write;
mod codes;
#[cfg(feature = "gui")]
pub(crate) mod conversations;
mod conversations_support;
mod index;
mod io;
pub(crate) mod plan_segments;
pub(crate) mod task_draft_segments;
#[cfg(not(feature = "me"))]
pub(crate) mod team_storage;
mod thread_agent_create;
#[cfg(feature = "gui")]
pub(crate) mod thread_archive;
pub(crate) mod thread_archive_core;
pub(crate) mod thread_branch_host;
#[cfg(feature = "gui")]
pub(crate) mod thread_chunks;
mod thread_db;
mod thread_db_locked;
pub(crate) mod thread_delete_core;
#[cfg(feature = "gui")]
pub(crate) mod thread_find;
pub(crate) use thread_agent_create::{
    create_thread_row, discard_thread_row, set_thread_model_key, set_thread_reasoning_effort,
    thread_model_key, thread_reasoning_effort,
};
pub(crate) mod task_threads;
pub(crate) mod thread_export;
pub(crate) mod thread_fork;
pub(crate) mod thread_fork_host;
mod thread_legacy;
pub(crate) mod thread_manage;
mod thread_paging;
mod thread_projection;
#[cfg(feature = "gui")]
pub(crate) mod thread_promote;
pub(crate) mod thread_running;
#[cfg(feature = "gui")]
pub(crate) mod thread_search;
pub(crate) mod thread_search_core;
pub(crate) mod thread_user_source;
#[cfg(feature = "gui")]
pub(crate) mod thread_workspace;
pub(crate) mod thread_worktree;
pub(crate) mod tui_threads;
pub(crate) mod tui_threads_page;
pub(crate) mod turn_pages_read;
mod types;

/// 本轮最新形态并回整条对话（手机随行业务层把在跑的一轮叠到落盘段上）。
pub(crate) use channel_segments::merge_turn;
pub(crate) use thread_db::get_thread;
pub(crate) use types::codes::THREAD_OP_FAILED;
pub use types::ThreadInfo;
/// 只给 codegen 登记类型用。
#[cfg(feature = "codegen")]
pub use types::{
    DirectorySizeInfo, MigrateResult, SaveConfigRequest, StorageOverview, UserConfigResponse,
};
